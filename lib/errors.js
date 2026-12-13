/** Error codes surfaced by sync_memory. */
export const ERROR_CODES = Object.freeze({
  config: 'config',
  engramApi: 'engram-api',
  engramHttp: 'engram-http',
  remoteDb: 'remote-db',
  lockBusy: 'lock-busy',
  importFailed: 'import',
  partial: 'partial',
})

/** A classified sync failure; the tool reports it instead of throwing. */
export class SyncError extends Error {
  /**
   * @param {string} code - one of ERROR_CODES.
   * @param {string} message - short human explanation.
   * @param {unknown} [detail] - extra context, already redacted by callers.
   */
  constructor(code, message, detail) {
    super(message)
    this.name = 'SyncError'
    this.code = code
    this.detail = detail === undefined ? undefined : String(detail)
  }
}

/**
 * Mask credentials in any diagnostic text: URL userinfo and password query values.
 * @param {unknown} value
 * @returns {string}
 */
export function redactSecrets(value) {
  return String(value ?? '')
    .replace(/(postgres(?:ql)?:\/\/[^:@/\s]+:)([^@/\s]+)(@)/gi, '$1***$3')
    .replace(/(password=)([^&\s]+)/gi, '$1***')
    .replace(/(pg:\/\/[^:@/\s]+:)([^@/\s]+)(@)/gi, '$1***$3')
}

/**
 * Normalize unknown thrown values into SyncError for the result payload.
 * @param {unknown} error
 * @param {string} [fallbackCode]
 * @returns {SyncError}
 */
export function toSyncError(error, fallbackCode = ERROR_CODES.partial) {
  if (error instanceof SyncError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new SyncError(fallbackCode, redactSecrets(message))
}
