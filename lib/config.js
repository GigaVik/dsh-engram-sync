import z from '@deepseek-ai/schemastery'

/** Configuration error: reported by the tool instead of crashing activation. */
export class ConfigError extends Error {
  constructor(message, key) {
    super(`dsh-engram-sync: ${message}`)
    this.name = 'ConfigError'
    this.code = 'config'
    this.key = key
  }
}

export const DEFAULTS = {
  remote_db_url: '',
  password_env: 'ENGRAM_SYNC_PG_PASSWORD',
  password_file: '',
  ssl: 'require',
  sync_interval_minutes: 5,
  auto_sync_on_start: true,
  startup_delay_seconds: 20,
  device_id: '',
  conflict_resolution: 'last_write_wins',
  sync_scopes: ['user', 'shared'],
  sync_edges: true,
  sync_status_changes: true,
  sync_forgotten_records: true,
  batch_size: 100,
  connect_timeout_ms: 10000,
  statement_timeout_ms: 30000,
  import_timeout_ms: 120000,
  remote_schema: 'public',
  language: 'auto',
}

const SSL_MODES = ['require', 'verify-full', 'disable']
const CONFLICT_MODES = ['last_write_wins', 'local_wins', 'remote_wins']
const SCOPES = ['user', 'project', 'shared']
const LANGUAGES = ['auto', 'en', 'ru', 'zh']

/** Schemastery surface: the Loader validates the row and projects defaults into the settings UI. */
export const Config = z.object({
  remote_db_url: z
    .string()
    .default(DEFAULTS.remote_db_url)
    .description('PostgreSQL connection URL, for example postgres://user@host:5432/db. Leave the password out; it is read from password_env.'),
  password_env: z
    .string()
    .default(DEFAULTS.password_env)
    .description('Name of the secret holding the PostgreSQL password: DSH credentials first, then the process environment.'),
  password_file: z
    .string()
    .default(DEFAULTS.password_file)
    .description('Optional absolute path to a mode-600 file that holds the PostgreSQL password; takes precedence over password_env.'),
  ssl: z
    .union([...SSL_MODES])
    .default(DEFAULTS.ssl)
    .description('TLS mode for PostgreSQL: require, verify-full, or disable for a local database.'),
  sync_interval_minutes: z
    .natural()
    .max(1440)
    .default(DEFAULTS.sync_interval_minutes)
    .description('Automatic sync period in minutes; 0 disables the schedule.'),
  auto_sync_on_start: z
    .boolean()
    .default(DEFAULTS.auto_sync_on_start)
    .description('Run one sync shortly after the plugin starts.'),
  startup_delay_seconds: z
    .natural()
    .max(600)
    .default(DEFAULTS.startup_delay_seconds)
    .description('Delay before the startup sync, in seconds.'),
  device_id: z
    .string()
    .default(DEFAULTS.device_id)
    .description('Stable device id. Empty derives one from the host, the OS user and the DSH profile.'),
  conflict_resolution: z
    .union([...CONFLICT_MODES])
    .default(DEFAULTS.conflict_resolution)
    .description('How a drift of an existing record id is treated: last_write_wins, local_wins, remote_wins.'),
  sync_scopes: z
    .array(z.union([...SCOPES]))
    .default([...DEFAULTS.sync_scopes])
    .description('Engram scopes to sync. Project scope needs the same project identity on each device.'),
  sync_edges: z.boolean().default(DEFAULTS.sync_edges).description('Sync memory edges (corridors) along with records.'),
  sync_status_changes: z
    .boolean()
    .default(DEFAULTS.sync_status_changes)
    .description('Update the remote snapshot when a record state changes (status, importance, slot).'),
  sync_forgotten_records: z
    .boolean()
    .default(DEFAULTS.sync_forgotten_records)
    .description('Sync forgotten records as tombstones so they do not resurface on other devices.'),
  batch_size: z
    .natural()
    .min(1)
    .max(500)
    .default(DEFAULTS.batch_size)
    .description('Rows per batch for PostgreSQL writes and engram imports.'),
  connect_timeout_ms: z
    .natural()
    .min(1000)
    .max(60000)
    .default(DEFAULTS.connect_timeout_ms)
    .description('PostgreSQL connection timeout, in milliseconds.'),
  statement_timeout_ms: z
    .natural()
    .min(1000)
    .max(300000)
    .default(DEFAULTS.statement_timeout_ms)
    .description('PostgreSQL statement timeout, in milliseconds.'),
  import_timeout_ms: z
    .natural()
    .min(5000)
    .max(600000)
    .default(DEFAULTS.import_timeout_ms)
    .description('Timeout of one engram import request, in milliseconds (engram computes embeddings there).'),
  remote_schema: z
    .string()
    .default(DEFAULTS.remote_schema)
    .description('PostgreSQL schema that holds the engram_sync tables.'),
  language: z
    .union([...LANGUAGES])
    .default(DEFAULTS.language)
    .description('Language of the sync_memory summaries: auto, ru, en, zh.'),
})

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message, key) {
  throw new ConfigError(message, key)
}

function readInt(input, key, min, max) {
  const value = input[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(`${key} must be an integer`, key)
  if (value < min || value > max) fail(`${key} must be in [${min}, ${max}]`, key)
  return value
}

function readBoolean(input, key) {
  const value = input[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'boolean') fail(`${key} must be a boolean`, key)
  return value
}

function readEnum(input, key, allowed) {
  const value = input[key]
  if (value === undefined) return DEFAULTS[key]
  if (typeof value !== 'string' || !allowed.includes(value)) fail(`${key} must be one of ${allowed.join('|')}`, key)
  return value
}

/**
 * Resolve the plugin config with explicit defaults and loud validation.
 * Unknown keys fail instead of being silently ignored, like dsh-engram does.
 * @param {unknown} raw - config object handed to apply() or read from the row.
 * @returns {typeof DEFAULTS}
 */
export function resolveConfig(raw) {
  const input = isPlainObject(raw) ? raw : {}
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(DEFAULTS, key)) fail(`unknown config key "${key}"`, key)
  }

  const resolved = { ...DEFAULTS, sync_scopes: [...DEFAULTS.sync_scopes] }

  const url = input.remote_db_url
  if (url !== undefined) {
    if (typeof url !== 'string') fail('remote_db_url must be a string', 'remote_db_url')
    const trimmed = url.trim()
    if (trimmed !== '') {
      let parsed
      try {
        parsed = new URL(trimmed)
      } catch {
        fail('remote_db_url is not a valid URL', 'remote_db_url')
      }
      if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
        fail('remote_db_url must start with postgres:// or postgresql://', 'remote_db_url')
      }
      if (parsed.hostname === '') fail('remote_db_url has no host', 'remote_db_url')
      resolved.remote_db_url = trimmed
    }
  }

  const passwordEnv = input.password_env
  if (passwordEnv !== undefined) {
    if (typeof passwordEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(passwordEnv)) {
      fail('password_env must be a valid environment variable name', 'password_env')
    }
    resolved.password_env = passwordEnv
  } else {
    resolved.password_env = DEFAULTS.password_env
  }

  if (input.password_file !== undefined) {
    if (typeof input.password_file !== 'string') fail('password_file must be a string', 'password_file')
    resolved.password_file = input.password_file.trim()
  } else {
    resolved.password_file = DEFAULTS.password_file
  }

  resolved.ssl = readEnum(input, 'ssl', SSL_MODES)
  resolved.conflict_resolution = readEnum(input, 'conflict_resolution', CONFLICT_MODES)
  resolved.language = readEnum(input, 'language', LANGUAGES)

  resolved.sync_interval_minutes = readInt(input, 'sync_interval_minutes', 0, 1440)
  resolved.startup_delay_seconds = readInt(input, 'startup_delay_seconds', 0, 600)
  resolved.batch_size = readInt(input, 'batch_size', 1, 500)
  resolved.connect_timeout_ms = readInt(input, 'connect_timeout_ms', 1000, 60000)
  resolved.statement_timeout_ms = readInt(input, 'statement_timeout_ms', 1000, 300000)
  resolved.import_timeout_ms = readInt(input, 'import_timeout_ms', 5000, 600000)

  resolved.auto_sync_on_start = readBoolean(input, 'auto_sync_on_start')
  resolved.sync_edges = readBoolean(input, 'sync_edges')
  resolved.sync_status_changes = readBoolean(input, 'sync_status_changes')
  resolved.sync_forgotten_records = readBoolean(input, 'sync_forgotten_records')

  if (input.device_id !== undefined) {
    if (typeof input.device_id !== 'string') fail('device_id must be a string', 'device_id')
    const deviceId = input.device_id.trim()
    if (deviceId !== '' && !/^[A-Za-z0-9._:-]{1,64}$/.test(deviceId)) {
      fail('device_id may contain letters, digits, dot, underscore, colon and dash (max 64)', 'device_id')
    }
    resolved.device_id = deviceId
  } else {
    resolved.device_id = DEFAULTS.device_id
  }

  if (input.sync_scopes !== undefined) {
    if (!Array.isArray(input.sync_scopes)) fail('sync_scopes must be an array', 'sync_scopes')
    const scopes = []
    for (const scope of input.sync_scopes) {
      if (typeof scope !== 'string' || !SCOPES.includes(scope)) {
        fail(`sync_scopes entries must be one of ${SCOPES.join('|')}`, 'sync_scopes')
      }
      if (!scopes.includes(scope)) scopes.push(scope)
    }
    if (scopes.length === 0) fail('sync_scopes must contain at least one scope', 'sync_scopes')
    resolved.sync_scopes = scopes
  } else {
    resolved.sync_scopes = [...DEFAULTS.sync_scopes]
  }

  if (input.remote_schema !== undefined) {
    if (typeof input.remote_schema !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(input.remote_schema.trim())) {
      fail('remote_schema must be a PostgreSQL identifier (letters, digits, underscore; max 63)', 'remote_schema')
    }
    resolved.remote_schema = input.remote_schema.trim()
  } else {
    resolved.remote_schema = DEFAULTS.remote_schema
  }

  return resolved
}
