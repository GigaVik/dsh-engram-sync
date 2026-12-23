import test from 'node:test'
import assert from 'node:assert/strict'
import { createEngramClient } from '../lib/engram-http.js'
import { SyncError, redactSecrets } from '../lib/errors.js'

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function makeFetch(handler) {
  const calls = []
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init, calls.length)
  }
  return { impl, calls }
}

const origin = () => 'http://127.0.0.1:64072'

test('exportScope requests JSON with scope and project selector', async () => {
  const { impl, calls } = makeFetch(() => jsonResponse({ exportedAt: 1, records: [{ id: 'a' }], edges: [{ from: 'a', to: 'b', type: 'related' }] }))
  const client = createEngramClient({ getOrigin: origin, fetchImpl: impl })
  const data = await client.exportScope({ scope: 'project', projectDbName: 'project-abc.db' })
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, '/api/engram/export')
  assert.equal(url.searchParams.get('scope'), 'project')
  assert.equal(url.searchParams.get('project'), 'project-abc.db')
  assert.equal(url.searchParams.get('format'), 'json')
  assert.equal(data.records.length, 1)
  assert.equal(data.edges.length, 1)
})

test('exportScope omits the project selector for user scope', async () => {
  const { impl, calls } = makeFetch(() => jsonResponse({ records: [], edges: [] }))
  const client = createEngramClient({ getOrigin: origin, fetchImpl: impl })
  await client.exportScope({ scope: 'user' })
  const url = new URL(calls[0].url)
  assert.equal(url.searchParams.get('project'), null)
})

test('importData posts records with JSON content type and dryRun', async () => {
  const { impl, calls } = makeFetch(() =>
    jsonResponse({ imported: 2, skippedDuplicates: 1, conflicts: 0, edgesLinked: 0, edgesDangling: 0 }),
  )
  const client = createEngramClient({ getOrigin: origin, fetchImpl: impl })
  const result = await client.importData({
    scope: 'shared',
    data: { exportedAt: 5, records: [{ id: 'a' }], edges: [] },
    dryRun: true,
  })
  assert.equal(result.imported, 2)
  assert.equal(result.skippedDuplicates, 1)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.scope, 'shared')
  assert.equal(body.dryRun, true)
  assert.deepEqual(body.data.entities, [])
  assert.equal(body.data.exportedAt, 5)
})

test('non-2xx responses become classified SyncErrors', async () => {
  const notFound = makeFetch(() => jsonResponse({ error: 'forbidden: loopback only' }, 404))
  const client404 = createEngramClient({ getOrigin: origin, fetchImpl: notFound.impl })
  await assert.rejects(client404.exportScope({ scope: 'user' }), (error) => {
    assert.ok(error instanceof SyncError)
    assert.equal(error.code, 'engram-api')
    assert.match(error.detail, /loopback/)
    return true
  })

  const serverError = makeFetch(() => jsonResponse({ error: 'boom' }, 500))
  const client500 = createEngramClient({ getOrigin: origin, fetchImpl: serverError.impl })
  await assert.rejects(client500.exportScope({ scope: 'user' }), (error) => {
    assert.equal(error.code, 'engram-http')
    return true
  })
})

test('network failures and malformed JSON are engram-api errors', async () => {
  const unreachable = createEngramClient({
    getOrigin: origin,
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:64072')
    },
  })
  await assert.rejects(unreachable.exportScope({ scope: 'user' }), (error) => error.code === 'engram-api')

  const malformed = createEngramClient({
    getOrigin: origin,
    fetchImpl: async () => new Response('not json', { status: 200 }),
  })
  await assert.rejects(malformed.exportScope({ scope: 'user' }), (error) => error.code === 'engram-api')
})

test('a missing web server origin is an actionable engram-api error', async () => {
  const client = createEngramClient({ getOrigin: () => undefined, fetchImpl: async () => jsonResponse({}) })
  await assert.rejects(client.exportScope({ scope: 'user' }), (error) => {
    assert.equal(error.code, 'engram-api')
    assert.match(error.detail, /web server/)
    return true
  })
})

test('workspaces returns the project list', async () => {
  const { impl } = makeFetch(() => jsonResponse({ items: [{ dbName: 'project-a.db', exists: true }] }))
  const client = createEngramClient({ getOrigin: origin, fetchImpl: impl })
  const items = await client.workspaces()
  assert.equal(items[0].dbName, 'project-a.db')
})

test('redactSecrets masks URL passwords and password parameters', () => {
  assert.equal(
    redactSecrets('postgres://alice:secret@db:5432/engram failed'),
    'postgres://alice:***@db:5432/engram failed',
  )
  assert.equal(redactSecrets('password=hunter2&sslmode=require'), 'password=***&sslmode=require')
})

test('authHeaders are attached to GET and POST engram requests', async () => {
  const { impl, calls } = makeFetch((url) => {
    const pathname = new URL(url).pathname
    if (pathname.endsWith('/export')) return jsonResponse({ records: [], edges: [] })
    return jsonResponse({ imported: 0, skippedDuplicates: 0, conflicts: 0, edgesLinked: 0, edgesDangling: 0 })
  })
  const client = createEngramClient({
    getOrigin: origin,
    fetchImpl: impl,
    authHeaders: () => ({ 'x-dsh-engram-sync-auth': 'token-1' }),
  })
  await client.exportScope({ scope: 'user' })
  await client.importData({ scope: 'user', data: { records: [], edges: [] } })
  assert.equal(calls[0].init.headers['x-dsh-engram-sync-auth'], 'token-1')
  assert.equal(calls[0].init.headers['content-type'], undefined)
  assert.equal(calls[1].init.headers['x-dsh-engram-sync-auth'], 'token-1')
  assert.equal(calls[1].init.headers['content-type'], 'application/json')
})
