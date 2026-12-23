import os from 'node:os'
import { createHash } from 'node:crypto'
import { Config, resolveConfig } from './lib/config.js'
import { createEngramClient } from './lib/engram-http.js'
import { createRemoteStore } from './lib/remote.js'
import { runSync } from './lib/sync.js'
import { createSyncTool } from './lib/tool.js'
import { createMessages, resolveLanguage } from './lib/messages.js'
import { createPasswordResolver } from './lib/passwords.js'
import { buildSettingsCandidate, panelConfig } from './lib/settings.js'
import { createLocalAuth } from './lib/local-auth.js'
import { SyncError, redactSecrets, toSyncError } from './lib/errors.js'

export const name = 'dsh-engram-sync'

/** The plugin registers one agent tool; everything else is optional Host services. */
export const inject = ['tools']

export { Config }

/**
 * The Loader may hand `apply` a live config reference (`.get()`) or a plain
 * object on older hosts; both are accepted.
 * @param {unknown} entry
 * @returns {Record<string, unknown>}
 */
export function readEntryConfig(entry) {
  if (entry === null || entry === undefined) return {}
  if (typeof entry.get === 'function') {
    try {
      return entry.get() ?? {}
    } catch {
      return {}
    }
  }
  return typeof entry === 'object' ? entry : {}
}

/**
 * Stable per-device id derived from the host, the OS user and the DSH profile.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function deriveDeviceId(env = process.env) {
  let user = ''
  try {
    user = os.userInfo().username
  } catch {
    user = ''
  }
  const seed = [os.hostname(), user, env.DSH_PROFILE_DIR ?? '', env.DSH_PROFILE ?? ''].join('\u0000')
  return `dev-${createHash('sha256').update(seed).digest('hex').slice(0, 16)}`
}

function nowResult({ dryRun, deviceId, busy = false, error = null }) {
  const at = Date.now()
  return {
    ok: false,
    dryRun,
    busy,
    startedAt: at,
    finishedAt: at,
    durationMs: 0,
    deviceId,
    workspaces: [],
    error,
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawEntry
 */
export function apply(ctx, rawEntry) {
  const raw = readEntryConfig(rawEntry)
  let resolved
  let configError = null
  try {
    resolved = resolveConfig(raw)
  } catch (error) {
    configError = toSyncError(error, 'config')
    resolved = resolveConfig({})
  }
  const t = createMessages(resolveLanguage(resolved.language))
  const logger = {
    log: (...args) => console.log('[dsh-engram-sync]', ...args),
    warn: (...args) => console.warn('[dsh-engram-sync]', ...args),
  }
  const deviceId = resolved.device_id === '' ? deriveDeviceId() : resolved.device_id
  let running = null
  /**
   * DSH 0.3 made plugin HTTP routes require a live Peer by default. When the
   * Connection authentication seam exists, register a verifier that admits
   * only this plugin's own HTTP calls to the loopback engram API. On 0.2.x
   * there is nothing to register and the headers stay empty.
   */
  let localAuthHeaders
  ctx.inject(['connection', 'connection.authentication'], (connCtx) => {
    try {
      const auth = createLocalAuth(connCtx.connection, { logger })
      if (auth !== undefined) localAuthHeaders = auth.headers
    } catch (error) {
      logger.warn(`local auth is unavailable: ${redactSecrets(error?.message ?? error)}`)
    }
  })

  const webServer = () => {
    try {
      return ctx.get('webServer')
    } catch {
      return undefined
    }
  }

  /**
   * Password resolution: password_file, then DSH credentials (the vault when it
   * is the provider), then the process environment. Resolved per run, never cached.
   * @param {string} name
   * @returns {Promise<string | undefined>}
   */
  const resolvePassword = createPasswordResolver({
    getCredentials: () => {
      try {
        return ctx.get('credentials')
      } catch {
        return undefined
      }
    },
    env: process.env,
    logger,
  })

  /**
   * Serialized full sync run.
   * @param {{dryRun?: boolean, scopes?: string[]}} [input]
   * @returns {Promise<object>}
   */
  async function run({ dryRun = false, scopes } = {}) {
    if (running !== null) return nowResult({ dryRun, deviceId, busy: true, error: { code: 'busy', message: t('busy') } })
    if (configError !== null) {
      return nowResult({
        dryRun,
        deviceId,
        error: { code: configError.code, message: configError.message },
      })
    }
    running = (async () => {
      let remote
      const startedAt = Date.now()
      try {
        const engram = createEngramClient({
          getOrigin: () => webServer()?.getOrigin(),
          timeoutMs: Math.min(resolved.import_timeout_ms, 30000),
          importTimeoutMs: resolved.import_timeout_ms,
          authHeaders: () => (localAuthHeaders === undefined ? {} : localAuthHeaders()),
        })
        remote = await createRemoteStore({
          config: resolved,
          deviceId,
          resolvePassword: (name) => resolvePassword({ passwordEnv: name, passwordFile: resolved.password_file }),
          logger,
        })
        return await runSync({ config: resolved, deviceId, engram, remote, logger, t, dryRun, scopes })
      } catch (error) {
        const syncError = error instanceof SyncError ? error : toSyncError(error, 'partial')
        const at = Date.now()
        return {
          ok: false,
          dryRun,
          busy: false,
          startedAt,
          finishedAt: at,
          durationMs: at - startedAt,
          deviceId,
          workspaces: [],
          error: {
            code: syncError.code,
            message: syncError.detail ? `${syncError.message}: ${syncError.detail}` : syncError.message,
          },
        }
      } finally {
        try {
          await remote?.close()
        } catch {
          // Closing a dead pool must not change the reported result.
        }
        running = null
      }
    })()
    return running
  }

  ctx.tools.register(createSyncTool({ run, t }))

  // Settings form on the plugin's own page in the Web GUI. The page talks to
  // this loopback route; saving writes the row config through the config editor
  // and restarts the plugin, so no configuration file has to be edited by hand.
  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer
    const selfHost = () => {
      try {
        return new URL(server.getOrigin()).host
      } catch {
        return ''
      }
    }
    function authorized(req) {
      const site = req.headers['sec-fetch-site']
      if (site === 'cross-site' || site === 'same-site') return false
      const origin = req.headers.origin
      if (origin === undefined) return true
      if (origin === 'dsh-app://app') return true
      try {
        const url = new URL(origin)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
        if (url.host !== selfHost()) return false
        return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
      } catch {
        return false
      }
    }
    function sendJson(res, status, body) {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    function readBody(req, limit = 64 * 1024) {
      return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (chunk) => {
          size += chunk.length
          if (size > limit) {
            reject(new Error('request body is too large'))
            req.destroy()
            return
          }
          chunks.push(chunk)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
      })
    }
    const configEditorReady = () => {
      const editor = ctx.get('configEditor')
      return editor !== undefined && typeof editor.edit === 'function' && ctx.fiber?.entry !== undefined
    }
    const handler = async (req, res) => {
      if (!authorized(req)) {
        sendJson(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      if (req.method === 'GET') {
        sendJson(res, 200, { ok: true, config: panelConfig(resolved), editable: configEditorReady() })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'method not allowed' })
        return
      }
      try {
        if (!configEditorReady()) {
          throw new Error('this profile has no config editor; set the values in cordis.patch.yml instead')
        }
        const body = JSON.parse(await readBody(req))
        const editor = ctx.get('configEditor')
        let merged
        await editor.edit(ctx.fiber.entry, (current) => {
          const { candidate } = buildSettingsCandidate(current, body)
          merged = candidate
          return candidate
        })
        sendJson(res, 200, { ok: true, config: panelConfig(resolveConfig(merged)), restart: true })
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String(error?.message ?? error) })
      }
    }
    const route = { kind: 'exact', path: '/dsh-engram-sync/config', handler }
    // DSH 0.3 defaults routes to authenticated; this route has its own
    // same-origin guard, so it can stay reachable without a browser cookie.
    if (typeof server.authPolicy === 'function') route.auth = 'anonymous'
    webCtx.effect(() => server.register(route), 'dsh-engram-sync: settings route')
  })

  if (configError !== null) {
    logger.warn(`config: ${configError.message}; sync stays idle until it is fixed`)
  } else if (resolved.remote_db_url === '') {
    logger.log('remote_db_url is not configured; sync is idle until it is set')
  }

  if (configError === null && resolved.sync_interval_minutes > 0 && resolved.remote_db_url !== '') {
    ctx.effect(() => {
      const timer = setInterval(
        () => {
          run().catch((error) => logger.warn(`scheduled sync failed: ${redactSecrets(error?.message ?? error)}`))
        },
        resolved.sync_interval_minutes * 60000,
      )
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'dsh-engram-sync: interval')
  }

  if (configError === null && resolved.auto_sync_on_start && resolved.remote_db_url !== '') {
    ctx.effect(() => {
      const timer = setTimeout(
        () => {
          run().catch((error) => logger.warn(`startup sync failed: ${redactSecrets(error?.message ?? error)}`))
        },
        Math.max(0, resolved.startup_delay_seconds) * 1000,
      )
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearTimeout(timer)
    }, 'dsh-engram-sync: startup sync')
  }
}
