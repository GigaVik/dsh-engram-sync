import { SyncError, redactSecrets } from './errors.js'

/** Advisory lock key shared by every syncing device of this database. */
export const ADVISORY_LOCK_KEY = 1702259058

const RECORD_COLUMNS = 'id, workspace, text, created_at, device_id, scope, kind, status, state_hash, payload, updated_at, synced_at'
const EDGE_COLUMNS = 'workspace, from_id, to_id, type, created_at, device_id'

/**
 * Validate and quote a PostgreSQL identifier. Only schema/table names owned by
 * this plugin arrive here; anything outside the safe set is a configuration bug.
 * @param {string} name
 * @returns {string}
 */
export function quoteIdent(name) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(name)) {
    throw new SyncError('config', 'Invalid PostgreSQL identifier', String(name))
  }
  return `"${name}"`
}

/**
 * Map the configured TLS mode onto node-postgres ssl options.
 * @param {'disable'|'require'|'verify-full'} mode
 * @returns {false | {rejectUnauthorized: boolean}}
 */
export function sslOptions(mode) {
  if (mode === 'disable') return false
  return { rejectUnauthorized: mode === 'verify-full' }
}

/**
 * Build one multi-row INSERT ... ON CONFLICT DO NOTHING for records.
 * @param {string} table - quoted, schema-qualified table.
 * @param {object[]} rows
 * @returns {{text: string, values: unknown[]}}
 */
export function buildUpsertRecordsSql(table, rows) {
  const values = []
  const tuples = []
  for (const [index, row] of rows.entries()) {
    const base = index * 10
    values.push(
      row.id,
      row.workspace,
      row.text,
      row.createdAt,
      row.deviceId,
      row.scope,
      row.kind,
      row.status,
      row.stateHash,
      JSON.stringify(row.payload),
    )
    tuples.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::timestamptz, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}::jsonb, now(), now())`,
    )
  }
  return {
    text: `INSERT INTO ${table} (${RECORD_COLUMNS}) VALUES ${tuples.join(', ')} ON CONFLICT (id) DO NOTHING`,
    values,
  }
}

/**
 * Build one multi-row edge INSERT.
 * @param {string} table
 * @param {object[]} rows
 * @returns {{text: string, values: unknown[]}}
 */
export function buildUpsertEdgesSql(table, rows) {
  const values = []
  const tuples = []
  for (const [index, row] of rows.entries()) {
    const base = index * 6
    values.push(row.workspace, row.from, row.to, row.type, row.createdAt, row.deviceId)
    tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::timestamptz, $${base + 6})`)
  }
  return {
    text: `INSERT INTO ${table} (${EDGE_COLUMNS}) VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`,
    values,
  }
}

/** Single-row UPDATE that replaces the remote snapshot of an existing record. */
export function buildRefreshRecordSql(table) {
  return `UPDATE ${table} SET text = $3, device_id = $4, scope = $5, kind = $6, status = $7, state_hash = $8, payload = $9::jsonb, updated_at = now(), synced_at = now() WHERE id = $1 AND workspace = $2`
}

/** Chunk helper shared by the batch writes. */
export function chunk(items, size) {
  const chunks = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

async function defaultPoolFactory(options) {
  let module
  try {
    module = await import('pg')
  } catch (error) {
    throw new SyncError('remote-db', 'The pg package is not installed', redactSecrets(error?.message ?? error))
  }
  const pg = module.default ?? module
  const Pool = pg.Pool ?? module.Pool
  if (typeof Pool !== 'function') throw new SyncError('remote-db', 'The pg package exposes no Pool constructor')
  return new Pool(options)
}

/**
 * PostgreSQL store for the engram_sync tables.
 *
 * A pool and one dedicated client are created per sync run: the advisory lock is
 * session-scoped and must be released on the same connection. Unit tests inject
 * poolFactory and resolvePassword to avoid a live server.
 *
 * @param {object} options
 * @param {ReturnType<import('./config.js').resolveConfig>} options.config
 * @param {string} options.deviceId
 * @param {(name: string) => Promise<string | undefined>} [options.resolvePassword]
 * @param {(options: object) => Promise<object>} [options.poolFactory]
 * @param {Console} [options.logger]
 */
export async function createRemoteStore({ config, deviceId, resolvePassword, poolFactory, logger = console }) {
  const schema = quoteIdent(config.remote_schema)
  const recordsTable = `${schema}.${quoteIdent('engram_sync')}`
  const edgesTable = `${schema}.${quoteIdent('engram_sync_edge')}`
  const stateTable = `${schema}.${quoteIdent('engram_sync_state')}`
  const conflictTable = `${schema}.${quoteIdent('engram_sync_conflict')}`
  const runTable = `${schema}.${quoteIdent('engram_sync_run')}`
  const metaTable = `${schema}.${quoteIdent('engram_sync_meta')}`
  const baseTable = `${schema}.${quoteIdent('engram_sync_base')}`
  const aliasTable = `${schema}.${quoteIdent('engram_sync_alias')}`
  const stateRef = quoteIdent('engram_sync_state')

  let pool
  let client

  async function db(call) {
    try {
      return await call()
    } catch (error) {
      if (error instanceof SyncError) throw error
      throw new SyncError(
        'remote-db',
        'PostgreSQL operation failed',
        `${error?.code === undefined ? '' : `${error.code} `}${redactSecrets(error?.message ?? error)}`.trim(),
      )
    }
  }

  async function open() {
    if (client !== undefined) return client
    if (!config.remote_db_url) {
      throw new SyncError('config', 'remote_db_url is not configured', 'set it in the dsh-engram-sync config')
    }
    let url
    try {
      url = new URL(config.remote_db_url)
    } catch {
      throw new SyncError('config', 'remote_db_url is not a valid URL')
    }
    let password
    if (url.password !== '') {
      password = decodeURIComponent(url.password)
      logger.warn?.(
        `[dsh-engram-sync] password is embedded in remote_db_url; prefer the vault secret ${config.password_env}`,
      )
    } else {
      if (typeof resolvePassword !== 'function') {
        throw new SyncError('config', 'PostgreSQL password resolver is unavailable')
      }
      password = await resolvePassword(config.password_env)
      if (typeof password !== 'string' || password === '') {
        throw new SyncError(
          'config',
          `PostgreSQL password is not configured (${config.password_env})`,
          'store the secret in the DSH vault or set the environment variable',
        )
      }
    }

    // node-postgres merges a parsed connectionString over the explicit options,
    // and a URL without a password would overwrite the resolved one. Pass the
    // discrete fields instead so the resolved secret actually reaches the driver.
    const options = {
      host: url.hostname,
      port: url.port === '' ? 5432 : Number(url.port),
      user: decodeURIComponent(url.username) === '' ? undefined : decodeURIComponent(url.username),
      database:
        decodeURIComponent(url.pathname.replace(/^\/+/, '')) === ''
          ? undefined
          : decodeURIComponent(url.pathname.replace(/^\/+/, '')),
      password,
      ssl: sslOptions(config.ssl),
      application_name: 'dsh-engram-sync',
      max: 2,
      connectionTimeoutMillis: config.connect_timeout_ms,
      idleTimeoutMillis: 10000,
      statement_timeout: config.statement_timeout_ms,
    }

    return db(async () => {
      pool = await (poolFactory ?? defaultPoolFactory)(options)
      client = await pool.connect()
      return client
    })
  }

  async function ensureSchema() {
    const target = await open()
    await db(async () => {
      const statements = [
        `CREATE SCHEMA IF NOT EXISTS ${schema}`,
        `CREATE TABLE IF NOT EXISTS ${recordsTable} (id text PRIMARY KEY, workspace text NOT NULL, text text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), device_id text NOT NULL, scope text NOT NULL, kind text NOT NULL, status text NOT NULL, state_hash text NOT NULL, payload jsonb NOT NULL, synced_at timestamptz NOT NULL DEFAULT now())`,
        `CREATE INDEX IF NOT EXISTS engram_sync_workspace_idx ON ${recordsTable} (workspace)`,
        `CREATE INDEX IF NOT EXISTS engram_sync_workspace_updated_idx ON ${recordsTable} (workspace, updated_at)`,
        `CREATE TABLE IF NOT EXISTS ${edgesTable} (workspace text NOT NULL, from_id text NOT NULL, to_id text NOT NULL, type text NOT NULL, created_at timestamptz NOT NULL, device_id text NOT NULL, PRIMARY KEY (workspace, from_id, to_id, type))`,
        `CREATE TABLE IF NOT EXISTS ${stateTable} (workspace text NOT NULL, device_id text NOT NULL, last_sync_at timestamptz, last_push_at timestamptz, last_pull_at timestamptz, last_error text, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace, device_id))`,
        `CREATE TABLE IF NOT EXISTS ${conflictTable} (workspace text NOT NULL, record_id text NOT NULL, local_hash text NOT NULL, remote_hash text NOT NULL, resolution text NOT NULL, device_id text NOT NULL, detail jsonb, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace, record_id, local_hash, remote_hash))`,
        `CREATE TABLE IF NOT EXISTS ${runTable} (id bigserial PRIMARY KEY, started_at timestamptz NOT NULL, finished_at timestamptz NOT NULL, device_id text NOT NULL, ok boolean NOT NULL, stats jsonb NOT NULL, error text)`,
        `CREATE TABLE IF NOT EXISTS ${baseTable} (workspace text NOT NULL, device_id text NOT NULL, record_id text NOT NULL, local_hash text NOT NULL, remote_hash text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace, device_id, record_id))`,
        `CREATE TABLE IF NOT EXISTS ${aliasTable} (workspace text NOT NULL, remote_id text NOT NULL, local_id text NOT NULL, device_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace, remote_id))`,
        `CREATE TABLE IF NOT EXISTS ${metaTable} (schema_version int NOT NULL)`,
        `INSERT INTO ${metaTable} (schema_version) SELECT 2 WHERE NOT EXISTS (SELECT 1 FROM ${metaTable})`,
        `UPDATE ${metaTable} SET schema_version = 2 WHERE schema_version < 2`,
      ]
      for (const sql of statements) await target.query(sql)
    })
    return target
  }

  return {
    schema: config.remote_schema,
    deviceId,

    open,
    ensureSchema,

    /** Read-only connectivity check used by dry runs. */
    async ping() {
      const target = await open()
      return db(async () => {
        const result = await target.query('SELECT 1 AS ok')
        return result?.rows?.[0]?.ok === 1
      })
    },

    async close() {
      try {
        client?.release()
      } catch {
        // A released or broken client needs no further cleanup.
      }
      client = undefined
      try {
        await pool?.end()
      } catch {
        // Closing an already broken pool must not mask the sync result.
      }
      pool = undefined
    },

    /** Try to take the cross-device advisory lock; false means another device is syncing. */
    async tryLock() {
      const target = await open()
      return db(async () => {
        const result = await target.query('SELECT pg_try_advisory_lock($1::bigint) AS locked', [ADVISORY_LOCK_KEY])
        return result?.rows?.[0]?.locked === true
      })
    },

    async unlock() {
      if (client === undefined) return
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [ADVISORY_LOCK_KEY])
      } catch {
        // The connection will release the lock on close anyway.
      }
    },

    async begin() {
      const target = await open()
      await db(() => target.query('BEGIN'))
    },

    async commit() {
      const target = await open()
      await db(() => target.query('COMMIT'))
    },

    async rollback() {
      if (client === undefined) return
      try {
        await client.query('ROLLBACK')
      } catch {
        // Nothing to roll back on a broken session.
      }
    },

    async getPlanRows(workspace) {
      const target = await open()
      return db(async () => {
        const result = await target.query(
          `SELECT id, state_hash, status, updated_at FROM ${recordsTable} WHERE workspace = $1`,
          [workspace],
        )
        return result.rows ?? []
      })
    },

    async getPayloads(workspace, ids) {
      const target = await open()
      return db(async () => {
        const map = new Map()
        for (const part of chunk(ids, 500)) {
          const result = await target.query(
            `SELECT id, payload FROM ${recordsTable} WHERE workspace = $1 AND id = ANY($2::text[])`,
            [workspace, part],
          )
          for (const row of result.rows ?? []) map.set(row.id, row.payload)
        }
        return map
      })
    },

    async getEdges(workspace) {
      const target = await open()
      return db(async () => {
        const result = await target.query(
          `SELECT from_id, to_id, type FROM ${edgesTable} WHERE workspace = $1`,
          [workspace],
        )
        return result.rows ?? []
      })
    },

    async getState(workspace) {
      const target = await open()
      return db(async () => {
        const result = await target.query(
          `SELECT last_sync_at, last_push_at, last_pull_at FROM ${stateTable} WHERE workspace = $1 AND device_id = $2`,
          [workspace, deviceId],
        )
        return result.rows?.[0] ?? null
      })
    },

    /** Last reconciled (local, remote) hash pair per record for this device. */
    async getBase(workspace) {
      const target = await open()
      return db(async () => {
        const result = await target.query(
          `SELECT record_id, local_hash, remote_hash FROM ${baseTable} WHERE workspace = $1 AND device_id = $2`,
          [workspace, deviceId],
        )
        const map = new Map()
        for (const row of result.rows ?? []) {
          map.set(String(row.record_id), {
            local_hash: String(row.local_hash),
            remote_hash: String(row.remote_hash),
          })
        }
        return map
      })
    },

    async saveBase(workspace, entries) {
      if (!Array.isArray(entries) || entries.length === 0) return 0
      const target = await open()
      return db(async () => {
        let written = 0
        for (const part of chunk(entries, config.batch_size)) {
          const values = []
          const tuples = []
          for (const [index, entry] of part.entries()) {
            const at = index * 5
            values.push(workspace, deviceId, entry.recordId, entry.localHash, entry.remoteHash)
            tuples.push(
              `($${at + 1}, $${at + 2}, $${at + 3}, $${at + 4}, $${at + 5}, now())`,
            )
          }
          const result = await target.query(
            `INSERT INTO ${baseTable} (workspace, device_id, record_id, local_hash, remote_hash, updated_at)
             VALUES ${tuples.join(', ')}
             ON CONFLICT (workspace, device_id, record_id) DO UPDATE SET
               local_hash = EXCLUDED.local_hash,
               remote_hash = EXCLUDED.remote_hash,
               updated_at = now()`,
            values,
          )
          written += Number(result.rowCount ?? 0) || 0
        }
        return written
      })
    },

    /** Remote record id → local record id for content duplicates engram refused. */
    async getAliases(workspace) {
      const target = await open()
      return db(async () => {
        const result = await target.query(
          `SELECT remote_id, local_id FROM ${aliasTable} WHERE workspace = $1`,
          [workspace],
        )
        const map = new Map()
        for (const row of result.rows ?? []) map.set(String(row.remote_id), String(row.local_id))
        return map
      })
    },

    async saveAliases(workspace, entries) {
      if (!Array.isArray(entries) || entries.length === 0) return 0
      const target = await open()
      return db(async () => {
        let written = 0
        for (const part of chunk(entries, config.batch_size)) {
          const values = []
          const tuples = []
          for (const [index, entry] of part.entries()) {
            const at = index * 4
            values.push(workspace, entry.remoteId, entry.localId, deviceId)
            tuples.push(`($${at + 1}, $${at + 2}, $${at + 3}, $${at + 4})`)
          }
          const result = await target.query(
            `INSERT INTO ${aliasTable} (workspace, remote_id, local_id, device_id)
             VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`,
            values,
          )
          written += Number(result.rowCount ?? 0) || 0
        }
        return written
      })
    },

    async saveState({ workspace, lastSyncAt, lastPushAt, lastPullAt, lastError }) {
      const target = await open()
      return db(() =>
        target.query(
          `INSERT INTO ${stateTable} (workspace, device_id, last_sync_at, last_push_at, last_pull_at, last_error, updated_at)
           VALUES ($1, $2, to_timestamp($3::double precision / 1000.0), to_timestamp($4::double precision / 1000.0), to_timestamp($5::double precision / 1000.0), $6, now())
           ON CONFLICT (workspace, device_id) DO UPDATE SET
             last_sync_at = COALESCE(EXCLUDED.last_sync_at, ${stateRef}.last_sync_at),
             last_push_at = COALESCE(EXCLUDED.last_push_at, ${stateRef}.last_push_at),
             last_pull_at = COALESCE(EXCLUDED.last_pull_at, ${stateRef}.last_pull_at),
             last_error = EXCLUDED.last_error,
             updated_at = now()`,
          [workspace, deviceId, lastSyncAt ?? null, lastPushAt ?? null, lastPullAt ?? null, lastError ?? null],
        ),
      )
    },

    async upsertRecords(rows) {
      if (rows.length === 0) return 0
      const target = await open()
      return db(async () => {
        let written = 0
        for (const part of chunk(rows, config.batch_size)) {
          const { text, values } = buildUpsertRecordsSql(recordsTable, part)
          const result = await target.query(text, values)
          written += Number(result.rowCount ?? 0) || 0
        }
        return written
      })
    },

    async refreshRecord(row) {
      const target = await open()
      return db(async () => {
        const result = await target.query(buildRefreshRecordSql(recordsTable), [
          row.id,
          row.workspace,
          row.text,
          row.deviceId,
          row.scope,
          row.kind,
          row.status,
          row.stateHash,
          JSON.stringify(row.payload),
        ])
        return Number(result.rowCount ?? 0) || 0
      })
    },

    async upsertEdges(rows) {
      if (rows.length === 0) return 0
      const target = await open()
      return db(async () => {
        let written = 0
        for (const part of chunk(rows, config.batch_size)) {
          const { text, values } = buildUpsertEdgesSql(edgesTable, part)
          const result = await target.query(text, values)
          written += Number(result.rowCount ?? 0) || 0
        }
        return written
      })
    },

    async logConflict({ workspace, recordId, localHash, remoteHash, resolution, detail }) {
      const target = await open()
      return db(() =>
        target.query(
          `INSERT INTO ${conflictTable} (workspace, record_id, local_hash, remote_hash, resolution, device_id, detail)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb) ON CONFLICT DO NOTHING`,
          [workspace, recordId, localHash, remoteHash, resolution, deviceId, detail === undefined ? null : JSON.stringify(detail)],
        ),
      )
    },

    async logRun({ startedAt, finishedAt, ok, stats, error }) {
      const target = await open()
      return db(() =>
        target.query(
          `INSERT INTO ${runTable} (started_at, finished_at, device_id, ok, stats, error)
           VALUES (to_timestamp($1::double precision / 1000.0), to_timestamp($2::double precision / 1000.0), $3, $4, $5::jsonb, $6)`,
          [startedAt, finishedAt, deviceId, ok, JSON.stringify(stats), error ?? null],
        ),
      )
    },
  }
}
