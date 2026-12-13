import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig, ConfigError, DEFAULTS } from '../lib/config.js'

test('empty config resolves to defaults', () => {
  const config = resolveConfig({})
  assert.equal(config.remote_db_url, '')
  assert.equal(config.password_env, 'ENGRAM_SYNC_PG_PASSWORD')
  assert.equal(config.ssl, 'require')
  assert.equal(config.sync_interval_minutes, 5)
  assert.equal(config.auto_sync_on_start, true)
  assert.equal(config.conflict_resolution, 'last_write_wins')
  assert.deepEqual(config.sync_scopes, ['user', 'shared'])
  assert.equal(config.sync_edges, true)
  assert.equal(config.sync_status_changes, true)
  assert.equal(config.sync_forgotten_records, true)
  assert.equal(config.batch_size, 100)
  assert.equal(config.remote_schema, 'public')
  assert.equal(config.language, 'auto')
})

test('accepts a postgres URL and explicit values', () => {
  const config = resolveConfig({
    remote_db_url: ' postgres://alice@db.example.com:5432/engram ',
    password_env: 'PG_SECRET',
    ssl: 'verify-full',
    sync_interval_minutes: 0,
    auto_sync_on_start: false,
    conflict_resolution: 'local_wins',
    sync_scopes: ['shared', 'user', 'shared'],
    device_id: 'laptop-01',
    remote_schema: 'engram',
  })
  assert.equal(config.remote_db_url, 'postgres://alice@db.example.com:5432/engram')
  assert.equal(config.password_env, 'PG_SECRET')
  assert.equal(config.ssl, 'verify-full')
  assert.equal(config.sync_interval_minutes, 0)
  assert.equal(config.auto_sync_on_start, false)
  assert.equal(config.conflict_resolution, 'local_wins')
  assert.deepEqual(config.sync_scopes, ['shared', 'user'])
  assert.equal(config.device_id, 'laptop-01')
  assert.equal(config.remote_schema, 'engram')
})

test('rejects unknown keys', () => {
  assert.throws(() => resolveConfig({ nope: 1 }), (error) => {
    assert.ok(error instanceof ConfigError)
    assert.equal(error.code, 'config')
    assert.match(error.message, /unknown config key/)
    return true
  })
})

test('rejects a non-postgres URL', () => {
  assert.throws(() => resolveConfig({ remote_db_url: 'mysql://u@h/db' }), /postgres/)
  assert.throws(() => resolveConfig({ remote_db_url: 'not a url' }), /not a valid URL/)
})

test('validates numeric ranges', () => {
  assert.throws(() => resolveConfig({ sync_interval_minutes: 1441 }), ConfigError)
  assert.throws(() => resolveConfig({ sync_interval_minutes: 2.5 }), ConfigError)
  assert.throws(() => resolveConfig({ batch_size: 0 }), ConfigError)
  assert.throws(() => resolveConfig({ connect_timeout_ms: 100 }), ConfigError)
})

test('validates enums', () => {
  assert.throws(() => resolveConfig({ ssl: 'prefer' }), ConfigError)
  assert.throws(() => resolveConfig({ conflict_resolution: 'newest' }), ConfigError)
  assert.throws(() => resolveConfig({ language: 'fr' }), ConfigError)
})

test('validates scopes and schema identifiers', () => {
  assert.throws(() => resolveConfig({ sync_scopes: [] }), ConfigError)
  assert.throws(() => resolveConfig({ sync_scopes: ['all'] }), ConfigError)
  assert.throws(() => resolveConfig({ sync_scopes: 'user' }), ConfigError)
  assert.throws(() => resolveConfig({ remote_schema: 'bad schema' }), ConfigError)
  assert.throws(() => resolveConfig({ remote_schema: '1abc' }), ConfigError)
})

test('validates booleans and the secret name', () => {
  assert.throws(() => resolveConfig({ sync_edges: 'yes' }), ConfigError)
  assert.throws(() => resolveConfig({ password_env: '1bad name' }), ConfigError)
  assert.throws(() => resolveConfig({ password_file: 42 }), ConfigError)
  assert.throws(() => resolveConfig({ device_id: 'has space' }), ConfigError)
})

test('password_file is accepted and keeps its absolute path', () => {
  const config = resolveConfig({ password_file: ' C:/Users/me/.dsh/engram-sync/pg-password ' })
  assert.equal(config.password_file, 'C:/Users/me/.dsh/engram-sync/pg-password')
  assert.equal(resolveConfig({}).password_file, '')
})

test('DEFAULTS is the single source of the resolved shape', () => {
  const config = resolveConfig({})
  for (const key of Object.keys(DEFAULTS)) assert.ok(Object.hasOwn(config, key), `missing ${key}`)
})
