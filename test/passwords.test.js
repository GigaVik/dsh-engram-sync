import test from 'node:test'
import assert from 'node:assert/strict'
import { createPasswordResolver } from '../lib/passwords.js'
import { SyncError } from '../lib/errors.js'

const quiet = { warn: () => {}, log: () => {} }

test('password_file wins over credentials and the environment', async () => {
  const resolve = createPasswordResolver({
    getCredentials: () => ({ resolve: async () => ({ value: 'from-vault' }) }),
    env: { ENGRAM_SYNC_PG_PASSWORD: 'from-env' },
    readFileImpl: async () => 'file-secret\n',
    logger: quiet,
  })
  assert.equal(
    await resolve({ passwordEnv: 'ENGRAM_SYNC_PG_PASSWORD', passwordFile: 'C:/secret.txt' }),
    'file-secret',
  )
})

test('a BOM and surrounding whitespace are stripped from the file', async () => {
  const resolve = createPasswordResolver({
    readFileImpl: async () => '\uFEFF  secret-value \r\n',
    logger: quiet,
  })
  assert.equal(await resolve({ passwordEnv: 'X', passwordFile: 'f' }), 'secret-value')
})

test('a missing or empty password_file is a config error', async () => {
  const missing = createPasswordResolver({
    readFileImpl: async () => {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    },
    logger: quiet,
  })
  await assert.rejects(missing({ passwordEnv: 'X', passwordFile: 'f' }), (error) => {
    assert.ok(error instanceof SyncError)
    assert.equal(error.code, 'config')
    assert.match(error.message, /cannot read password_file/)
    return true
  })

  const empty = createPasswordResolver({ readFileImpl: async () => '   \n', logger: quiet })
  await assert.rejects(empty({ passwordEnv: 'X', passwordFile: 'f' }), /password_file is empty/)
})

test('credentials are used when no file is configured', async () => {
  const resolve = createPasswordResolver({
    getCredentials: () => ({ resolve: async (name) => (name === 'PG' ? { value: 'vault' } : undefined) }),
    env: {},
    logger: quiet,
  })
  assert.equal(await resolve({ passwordEnv: 'PG', passwordFile: '' }), 'vault')
})

test('the environment is the last fallback', async () => {
  const resolve = createPasswordResolver({
    getCredentials: () => ({ resolve: async () => undefined }),
    env: { PG: 'env-value' },
    logger: quiet,
  })
  assert.equal(await resolve({ passwordEnv: 'PG', passwordFile: '' }), 'env-value')
})

test('a failing credential lookup falls through to the environment', async () => {
  const warnings = []
  const resolve = createPasswordResolver({
    getCredentials: () => ({
      resolve: async () => {
        throw new Error('vault locked')
      },
    }),
    env: { PG: 'env-value' },
    logger: { warn: (message) => warnings.push(message), log: () => {} },
  })
  assert.equal(await resolve({ passwordEnv: 'PG', passwordFile: '' }), 'env-value')
  assert.equal(warnings.length, 1)
})

test('an absent password resolves to undefined', async () => {
  const resolve = createPasswordResolver({ env: {}, logger: quiet })
  assert.equal(await resolve({ passwordEnv: 'PG', passwordFile: '' }), undefined)
})
