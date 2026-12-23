import test from 'node:test'
import assert from 'node:assert/strict'
import { LOCAL_AUTH_HEADER, createLocalAuth } from '../lib/local-auth.js'

function setup() {
  const registered = []
  const peer = { signal: { aborted: false } }
  const connection = {
    createPeer: () => peer,
    authentication: {
      register: (provider) => {
        registered.push(provider)
        return () => {}
      },
    },
  }
  return { registered, peer, connection }
}

test('no connection.authentication means DSH 0.2.x and no local auth', () => {
  assert.equal(createLocalAuth(undefined), undefined)
  assert.equal(createLocalAuth({ createPeer() {} }), undefined)
  const auth = createLocalAuth({ createPeer() {}, authentication: {} })
  assert.equal(auth, undefined)
})

test('the provider admits only the sync token on engram paths', () => {
  const { registered, peer, connection } = setup()
  const auth = createLocalAuth(connection, { logger: { warn() {} } })
  assert.equal(auth.enabled, true)
  const headers = auth.headers()
  const token = headers[LOCAL_AUTH_HEADER]
  assert.equal(typeof token, 'string')
  assert.ok(token.length >= 64)

  const provider = registered[0]
  const url = 'http://127.0.0.1:56036/api/engram/export?scope=user&format=json'
  assert.equal(provider.authenticate({ url, headers: { [LOCAL_AUTH_HEADER]: token } }), peer)
  assert.equal(provider.authenticate({ url, headers: new Headers({ [LOCAL_AUTH_HEADER]: token }) }), peer)
  assert.equal(provider.authenticate({ url, headers: { [LOCAL_AUTH_HEADER]: 'wrong' } }), undefined)
  assert.equal(provider.authenticate({ url, headers: {} }), undefined)
  assert.equal(
    provider.authenticate({ url: 'http://127.0.0.1:56036/api/settings', headers: { [LOCAL_AUTH_HEADER]: token } }),
    undefined,
  )
})

test('an aborted peer is never admitted and each activation gets a fresh token', () => {
  const first = setup()
  const authA = createLocalAuth(first.connection, { logger: { warn() {} } })
  const second = setup()
  const authB = createLocalAuth(second.connection, { logger: { warn() {} } })
  assert.notEqual(authA.headers()[LOCAL_AUTH_HEADER], authB.headers()[LOCAL_AUTH_HEADER])

  first.peer.signal.aborted = true
  const provider = first.registered[0]
  assert.equal(
    provider.authenticate({
      url: 'http://127.0.0.1:56036/api/engram/export',
      headers: { [LOCAL_AUTH_HEADER]: authA.headers()[LOCAL_AUTH_HEADER] },
    }),
    undefined,
  )
})

test('a missing createPeer or register is handled without throwing', () => {
  assert.equal(
    createLocalAuth({
      authentication: { register() {} },
      createPeer: () => {
        throw new Error('closed')
      },
    }, { logger: { warn() {} } }),
    undefined,
  )
  assert.equal(
    createLocalAuth({
      createPeer: () => ({ signal: { aborted: false } }),
      authentication: { register: () => { throw new Error('disposed') } },
    }, { logger: { warn() {} } }),
    undefined,
  )
})
