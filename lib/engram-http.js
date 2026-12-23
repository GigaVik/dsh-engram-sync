import { SyncError, redactSecrets } from './errors.js'

function readJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function responseDetail(response, text) {
  const parsed = readJson(text)
  if (parsed !== undefined && typeof parsed?.error === 'string' && parsed.error !== '') return parsed.error
  return String(text ?? '').slice(0, 400) || `HTTP ${response.status}`
}

/**
 * Client for the local dsh-engram HTTP API.
 *
 * The engram routes are loopback-only and live under /api/engram on the DSH web
 * server; the origin comes from ctx.webServer.getOrigin() at call time because a
 * server restart may change the port.
 *
 * @param {object} options
 * @param {() => string | undefined} options.getOrigin
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.importTimeoutMs]
 * @param {object | (() => object)} [options.authHeaders] - extra headers for every request (DSH 0.3 local auth)
 */
export function createEngramClient({ getOrigin, fetchImpl = globalThis.fetch, timeoutMs = 15000, importTimeoutMs = 120000, authHeaders }) {
  function origin() {
    let value
    try {
      value = getOrigin()
    } catch (error) {
      throw new SyncError('engram-api', 'Engram API origin is unavailable', error?.message ?? error)
    }
    if (typeof value !== 'string' || !/^https?:\/\/[^/]+$/i.test(value.trim())) {
      throw new SyncError('engram-api', 'Engram API origin is unavailable', 'the DSH web server is not listening')
    }
    return value.trim().replace(/\/+$/, '')
  }

  function signalFor(ms, external) {
    const timeout = AbortSignal.timeout(ms)
    if (external === undefined) return timeout
    return AbortSignal.any([external, timeout])
  }

  async function request(path, { method = 'GET', body, timeout = timeoutMs, signal } = {}) {
    const url = origin() + path
    const extra = typeof authHeaders === 'function' ? authHeaders() : authHeaders
    const headers = { ...(extra ?? {}) }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response
    try {
      response = await fetchImpl(url, {
        method,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signalFor(timeout, signal),
      })
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new SyncError('engram-api', 'Engram API request timed out', path)
      }
      throw new SyncError('engram-api', 'Engram API is unreachable', `${path}: ${redactSecrets(error?.message ?? error)}`)
    }
    const text = await response.text()
    if (!response.ok) {
      throw new SyncError(
        response.status === 404 ? 'engram-api' : 'engram-http',
        `Engram API responded ${response.status}`,
        `${path}: ${responseDetail(response, text)}`,
      )
    }
    const parsed = readJson(text)
    if (parsed === undefined) throw new SyncError('engram-api', 'Engram API returned malformed JSON', path)
    return parsed
  }

  function scopeQuery(scope, projectDbName) {
    const query = new URLSearchParams()
    query.set('scope', scope)
    if (scope === 'project' && typeof projectDbName === 'string' && projectDbName !== '') {
      query.set('project', projectDbName)
    }
    return query.toString()
  }

  return {
    /**
     * Export one store: records and edges with all statuses.
     * @param {{scope: string, projectDbName?: string}} input
     */
    async exportScope({ scope, projectDbName }) {
      const data = await request(`/api/engram/export?${scopeQuery(scope, projectDbName)}&format=json`)
      if (data === null || typeof data !== 'object' || !Array.isArray(data.records)) {
        throw new SyncError('engram-api', 'Engram export returned an unexpected payload', 'records is not an array')
      }
      return {
        records: data.records,
        edges: Array.isArray(data.edges) ? data.edges : [],
      }
    },

    /** List project memory stores ("palaces") known to this device. */
    async workspaces() {
      const data = await request('/api/engram/workspaces')
      if (data === null || typeof data !== 'object' || !Array.isArray(data.items)) {
        throw new SyncError('engram-api', 'Engram workspaces returned an unexpected payload', 'items is not an array')
      }
      return data.items
    },

    /**
     * Import records (and optionally edges) into one store.
     * @param {{scope: string, projectDbName?: string, data: {exportedAt?: number, records: object[], edges?: object[]}, dryRun?: boolean}} input
     */
    async importData({ scope, projectDbName, data, dryRun = false }) {
      const query = scopeQuery(scope, projectDbName)
      const body = {
        scope,
        data: {
          exportedAt: typeof data.exportedAt === 'number' ? data.exportedAt : Date.now(),
          records: Array.isArray(data.records) ? data.records : [],
          edges: Array.isArray(data.edges) ? data.edges : [],
          entities: [],
        },
      }
      if (dryRun) body.dryRun = true
      const result = await request(`/api/engram/import?${query}`, {
        method: 'POST',
        body,
        timeout: importTimeoutMs,
      })
      if (result === null || typeof result !== 'object') {
        throw new SyncError('import', 'Engram import returned an unexpected payload')
      }
      return {
        imported: Number(result.imported ?? 0) || 0,
        skippedDuplicates: Number(result.skippedDuplicates ?? 0) || 0,
        conflicts: Number(result.conflicts ?? 0) || 0,
        edgesLinked: Number(result.edgesLinked ?? 0) || 0,
        edgesDangling: Number(result.edgesDangling ?? 0) || 0,
        preview: dryRun ? result.preview : undefined,
      }
    },
  }
}
