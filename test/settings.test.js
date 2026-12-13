import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/config.js'
import {
  PANEL_FIELDS,
  buildSettingsCandidate,
  panelConfig,
  redactUrlPassword,
  settingsPatch,
} from '../lib/settings.js'

test('redactUrlPassword hides the password and keeps the rest', () => {
  assert.equal(
    redactUrlPassword('postgres://alice:secret@db:5432/engram'),
    'postgres://alice:***@db:5432/engram',
  )
  assert.equal(redactUrlPassword('postgres://alice@db:5432/engram'), 'postgres://alice@db:5432/engram')
  assert.equal(redactUrlPassword(''), '')
})

test('panelConfig exposes the editable fields and never the password', () => {
  const resolved = resolveConfig({
    remote_db_url: 'postgres://alice:secret@db:5432/engram',
    password_env: 'PG_PASSWORD',
    sync_scopes: ['user'],
  })
  const view = panelConfig(resolved)
  assert.deepEqual(Object.keys(view).sort(), [...PANEL_FIELDS].sort())
  assert.equal(view.remote_db_url, 'postgres://alice:***@db:5432/engram')
  assert.equal(view.password_env, 'PG_PASSWORD')
  assert.deepEqual(view.sync_scopes, ['user'])
  assert.equal(Object.hasOwn(view, 'password'), false)
})

test('settingsPatch keeps only editable keys', () => {
  const patch = settingsPatch({
    remote_db_url: 'postgres://u@h/db',
    ssl: 'disable',
    batch_size: 5,
    unknown: true,
  })
  assert.deepEqual(patch, { remote_db_url: 'postgres://u@h/db', ssl: 'disable' })
  assert.throws(() => settingsPatch({}), /no settings/)
  assert.throws(() => settingsPatch(null), /object/)
})

test('buildSettingsCandidate merges into the raw row config and validates', () => {
  const { candidate, patch } = buildSettingsCandidate(
    { batch_size: 50, sync_interval_minutes: 5 },
    { remote_db_url: 'postgres://u@db:5432/engram', ssl: 'disable' },
  )
  assert.equal(candidate.batch_size, 50)
  assert.equal(candidate.sync_interval_minutes, 5)
  assert.equal(candidate.remote_db_url, 'postgres://u@db:5432/engram')
  assert.deepEqual(patch, { remote_db_url: 'postgres://u@db:5432/engram', ssl: 'disable' })
  assert.doesNotThrow(() => resolveConfig(candidate))
})

test('buildSettingsCandidate rejects values the plugin would refuse', () => {
  assert.throws(() => buildSettingsCandidate({}, { ssl: 'prefer' }), /ssl/)
  assert.throws(() => buildSettingsCandidate({}, { sync_scopes: [] }), /sync_scopes/)
  assert.throws(() => buildSettingsCandidate({}, { remote_db_url: 'mysql://u@h/db' }), /postgres/)
})

test('a redacted URL password is never written back', () => {
  assert.throws(
    () => buildSettingsCandidate({}, { remote_db_url: 'postgres://alice:***@db:5432/engram' }),
    /redacted password/,
  )
})
