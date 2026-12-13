import { resolveConfig } from './config.js'

/** Settings the plugin page form can read and write. */
export const PANEL_FIELDS = [
  'remote_db_url',
  'ssl',
  'password_env',
  'password_file',
  'sync_interval_minutes',
  'auto_sync_on_start',
  'sync_scopes',
  'conflict_resolution',
  'language',
]

/**
 * Display a connection URL without its password. The page never shows the
 * secret and never writes it back into the form.
 * @param {string} url
 * @returns {string}
 */
export function redactUrlPassword(url) {
  if (typeof url !== 'string' || url === '') return ''
  try {
    const parsed = new URL(url)
    if (parsed.password === '') return url
    parsed.password = '***'
    return parsed.toString()
  } catch {
    return url
  }
}

/**
 * The values the plugin page renders. Passwords are not part of this view.
 * @param {ReturnType<typeof resolveConfig>} resolved
 */
export function panelConfig(resolved) {
  return {
    remote_db_url: redactUrlPassword(resolved.remote_db_url),
    ssl: resolved.ssl,
    password_env: resolved.password_env,
    password_file: resolved.password_file,
    sync_interval_minutes: resolved.sync_interval_minutes,
    auto_sync_on_start: resolved.auto_sync_on_start,
    sync_scopes: [...resolved.sync_scopes],
    conflict_resolution: resolved.conflict_resolution,
    language: resolved.language,
  }
}

/**
 * Pick only the editable fields supplied by the page.
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
export function settingsPatch(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('settings body must be an object')
  }
  const patch = {}
  for (const key of PANEL_FIELDS) {
    if (Object.hasOwn(body, key)) patch[key] = body[key]
  }
  if (Object.keys(patch).length === 0) throw new Error('no settings supplied')
  return patch
}

/**
 * Merge the page values into the row's current raw config and validate the
 * result with the same resolver the plugin uses, so a bad value is refused
 * before it is written and the plugin never restarts broken.
 * @param {unknown} current
 * @param {unknown} body
 * @returns {{candidate: Record<string, unknown>, patch: Record<string, unknown>}}
 */
export function buildSettingsCandidate(current, body) {
  const base = current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {}
  const patch = settingsPatch(body)
  if (typeof patch.remote_db_url === 'string' && patch.remote_db_url.includes('***@')) {
    throw new Error('the URL still contains the redacted password; remove the password from the URL and store it in the vault')
  }
  const candidate = { ...base, ...patch }
  resolveConfig(candidate)
  return { candidate, patch }
}
