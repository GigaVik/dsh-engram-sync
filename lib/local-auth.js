import { randomBytes, timingSafeEqual } from 'node:crypto'

/** Header that carries the per-activation local credential. */
export const LOCAL_AUTH_HEADER = 'x-dsh-engram-sync-auth'

const ENGRAM_PREFIX = '/api/engram/'

function readHeader(headers, name) {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get(name)
    return typeof value === 'string' ? value : undefined
  }
  const value = headers[name] ?? headers[name.toLowerCase()]
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
  return typeof value === 'string' ? value : undefined
}

function pathnameOf(url) {
  if (typeof url === 'string') {
    try {
      return new URL(url, 'http://127.0.0.1').pathname
    } catch {
      return ''
    }
  }
  if (url instanceof URL) return url.pathname
  return ''
}

/**
 * DSH 0.3 requires authentication for plugin HTTP routes by default. The
 * engram API is loopback-only and offers no Host service, so the sync plugin
 * authenticates its own HTTP calls through the documented credential-provider
 * seam: it registers a verifier that accepts one random per-activation token
 * in a private header, only for `/api/engram/*` paths, and returns an owner
 * Peer created with `connection.createPeer`.
 *
 * On DSH 0.2.x there is no `connection.authentication`; the function returns
 * undefined and the caller keeps making plain requests.
 *
 * @param {object} connection - ctx.connection (DSH >= 0.3, with connection.authentication injected)
 * @param {{ logger?: Console }} [options]
 * @returns {{ enabled: boolean, headers: () => Record<string, string> } | undefined}
 */
export function createLocalAuth(connection, { logger = console } = {}) {
  const authentication = connection?.authentication
  if (
    connection === null ||
    connection === undefined ||
    authentication === null ||
    authentication === undefined ||
    typeof connection.createPeer !== 'function' ||
    typeof authentication.register !== 'function'
  ) {
    return undefined
  }

  const token = randomBytes(32).toString('hex')
  const expected = Buffer.from(token, 'utf8')
  let peer
  try {
    peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  } catch (error) {
    logger.warn?.(`[dsh-engram-sync] local auth peer is unavailable: ${error?.message ?? error}`)
    return undefined
  }

  const provider = {
    authenticate(request) {
      if (peer === undefined || peer.signal?.aborted === true) return undefined
      if (!pathnameOf(request?.url).startsWith(ENGRAM_PREFIX)) return undefined
      const value = readHeader(request?.headers, LOCAL_AUTH_HEADER)
      if (typeof value !== 'string') return undefined
      const given = Buffer.from(value, 'utf8')
      if (given.length !== expected.length) return undefined
      return timingSafeEqual(given, expected) ? peer : undefined
    },
  }

  try {
    authentication.register(provider)
  } catch (error) {
    logger.warn?.(`[dsh-engram-sync] local auth provider is unavailable: ${error?.message ?? error}`)
    return undefined
  }

  return {
    enabled: true,
    headers: () => ({ [LOCAL_AUTH_HEADER]: token }),
  }
}
