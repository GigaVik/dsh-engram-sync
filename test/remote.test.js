import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADVISORY_LOCK_KEY,
  buildRefreshRecordSql,
  buildUpsertEdgesSql,
  buildUpsertRecordsSql,
  createRemoteStore,
  quoteIdent,
  sslOptions,
} from '../lib/remote.js'
import { resolveConfig } from '../lib/config.js'
import { SyncError } from '../lib/errors.js'

function fakePg({ locked = true, connectError } = {}) {
  const queries = []
  const client = {
    async query(text, values = []) {
      queries.push({ text, values })
      if (text.includes('pg_try_advisory_lock')) return { rows: [{ locked }], rowCount: 1 }
      if (text.includes('pg_advisory_unlock')) return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 }
      if (text.includes('SELECT 1 AS ok')) return { rows: [{ ok: 1 }], rowCount: 1 }
      if (text.startsWith('SELECT id, state_hash')) return { rows: [], rowCount: 0 }
      if (text.startsWith('SELECT id, payload')) return { rows: [], rowCount: 0 }
      if (text.startsWith('SELECT from_id')) return { rows: [], rowCount: 0 }
      if (text.startsWith('SELECT last_sync_at')) return { rows: [], rowCount: 0 }
      return { rows: [], rowCount: 1 }
    },
    release() {},
  }
  const pool = {
    async connect() {
      if (connectError !== undefined) throw connectError
      return client
    },
    async end() {},
  }
  return { pool, queries, client }
}

test('quoteIdent validates and quotes', () => {
  assert.equal(quoteIdent('engram_sync'), '"engram_sync"')
  assert.throws(() => quoteIdent('bad name'), SyncError)
  assert.throws(() => quoteIdent('1abc'), SyncError)
  assert.throws(() => quoteIdent('x; drop table y'), SyncError)
})

test('sslOptions maps the configured TLS mode', () => {
  assert.equal(sslOptions('disable'), false)
  assert.deepEqual(sslOptions('require'), { rejectUnauthorized: false })
  assert.deepEqual(sslOptions('verify-full'), { rejectUnauthorized: true })
})

test('record upsert SQL is parameterized and idempotent', () => {
  const rows = [
    { id: 'a', workspace: 'user', text: 't', createdAt: '2026-01-01T00:00:00.000Z', deviceId: 'd', scope: 'user', kind: 'fact', status: 'active', stateHash: 'h', payload: { id: 'a' } },
    { id: 'b', workspace: 'user', text: 't2', createdAt: '2026-01-01T00:00:00.000Z', deviceId: 'd', scope: 'user', kind: 'fact', status: 'active', stateHash: 'h2', payload: { id: 'b' } },
  ]
  const { text, values } = buildUpsertRecordsSql('"engram"."engram_sync"', rows)
  assert.match(text, /^INSERT INTO "engram"\."engram_sync"/)
  assert.match(text, /ON CONFLICT \(id\) DO NOTHING/)
  assert.equal(values.length, 20)
  assert.equal(values[0], 'a')
  assert.equal(values[10], 'b')
  assert.equal(buildRefreshRecordSql('t').includes('WHERE id = $1'), true)
})

test('edge upsert SQL carries workspace and endpoints', () => {
  const { text, values } = buildUpsertEdgesSql('t', [
    { workspace: 'user', from: 'a', to: 'b', type: 'related', createdAt: '2026-01-01T00:00:00.000Z', deviceId: 'd' },
  ])
  assert.match(text, /ON CONFLICT DO NOTHING/)
  assert.equal(values.length, 6)
  assert.deepEqual(values.slice(0, 4), ['user', 'a', 'b', 'related'])
})

test('open resolves the password from the secret and passes discrete driver options', async () => {
  const config = resolveConfig({ remote_db_url: 'postgres://alice@db.example.com:5432/engram' })
  const { pool, queries } = fakePg()
  let options
  const store = await createRemoteStore({
    config,
    deviceId: 'dev-1',
    resolvePassword: async (name) => (name === 'ENGRAM_SYNC_PG_PASSWORD' ? 'secret' : undefined),
    poolFactory: async (received) => {
      options = received
      return pool
    },
  })
  assert.equal(await store.tryLock(), true)
  assert.equal(options.password, 'secret')
  assert.equal(options.host, 'db.example.com')
  assert.equal(options.port, 5432)
  assert.equal(options.user, 'alice')
  assert.equal(options.database, 'engram')
  assert.equal(Object.hasOwn(options, 'connectionString'), false)
  assert.deepEqual(options.ssl, { rejectUnauthorized: false })
  await store.ensureSchema()
  assert.ok(queries.some((entry) => entry.text.includes('CREATE TABLE IF NOT EXISTS')))
  assert.ok(queries.some((entry) => entry.text.includes('CREATE TABLE IF NOT EXISTS "public"."engram_sync_base"')))
  assert.ok(queries.some((entry) => entry.text.includes('CREATE TABLE IF NOT EXISTS "public"."engram_sync_alias"')))
  assert.ok(queries.some((entry) => entry.text.includes('INSERT INTO "public"."engram_sync_meta"')))
  assert.equal(await store.ping(), true)
  assert.equal(await store.unlock(), undefined)
  await store.close()
})

test('a password in the URL is decoded and passed without the resolver', async () => {
  const config = resolveConfig({ remote_db_url: 'postgres://alice:in%20line@db:5433/engram', ssl: 'verify-full' })
  const { pool } = fakePg()
  let options
  let resolved = false
  const store = await createRemoteStore({
    config,
    deviceId: 'dev-1',
    resolvePassword: async () => {
      resolved = true
      return 'from-vault'
    },
    poolFactory: async (received) => {
      options = received
      return pool
    },
    logger: { warn: () => {}, log: () => {} },
  })
  assert.equal(await store.tryLock(), true)
  assert.equal(resolved, false)
  assert.equal(options.password, 'in line')
  assert.equal(options.port, 5433)
  assert.deepEqual(options.ssl, { rejectUnauthorized: true })
  await store.close()
})

test('a missing secret fails with a config error', async () => {
  const config = resolveConfig({ remote_db_url: 'postgres://alice@db:5432/engram' })
  const { pool } = fakePg()
  const store = await createRemoteStore({
    config,
    deviceId: 'dev-1',
    resolvePassword: async () => undefined,
    poolFactory: async () => pool,
  })
  await assert.rejects(store.tryLock(), (error) => {
    assert.ok(error instanceof SyncError)
    assert.equal(error.code, 'config')
    assert.match(error.message, /ENGRAM_SYNC_PG_PASSWORD/)
    return true
  })
})

test('a password from the URL wins and is only warned about', async () => {
  const config = resolveConfig({ remote_db_url: 'postgres://alice:inline@db:5432/engram' })
  const { pool } = fakePg()
  const warnings = []
  let resolved = false
  const store = await createRemoteStore({
    config,
    deviceId: 'dev-1',
    resolvePassword: async () => {
      resolved = true
      return 'from-vault'
    },
    poolFactory: async () => pool,
    logger: { warn: (message) => warnings.push(message), log: () => {} },
  })
  assert.equal(await store.tryLock(), true)
  assert.equal(resolved, false)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /password/i)
  await store.close()
})

test('a refused connection is a remote-db error', async () => {
  const config = resolveConfig({ remote_db_url: 'postgres://alice@db:5432/engram' })
  const { pool } = fakePg({ connectError: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
  const store = await createRemoteStore({
    config,
    deviceId: 'dev-1',
    resolvePassword: async () => 'secret',
    poolFactory: async () => pool,
  })
  await assert.rejects(store.tryLock(), (error) => {
    assert.equal(error.code, 'remote-db')
    return true
  })
})

test('the advisory lock constant is stable', () => {
  assert.equal(ADVISORY_LOCK_KEY, 1702259058)
})
