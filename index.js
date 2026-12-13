import os from 'node:os'
import { createHash } from 'node:crypto'
import { Config, resolveConfig } from './lib/config.js'
import { createEngramClient } from './lib/engram-http.js'
import { createRemoteStore } from './lib/remote.js'
import { runSync } from './lib/sync.js'
import { createSyncTool } from './lib/tool.js'
import { createMessages, resolveLanguage } from './lib/messages.js'
import { createPasswordResolver } from './lib/passwords.js'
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
