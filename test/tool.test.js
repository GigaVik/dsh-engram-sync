import test from 'node:test'
import assert from 'node:assert/strict'
import { createSyncTool } from '../lib/tool.js'
import { createMessages } from '../lib/messages.js'

const t = createMessages('en')

function result(overrides = {}) {
  return {
    ok: true,
    dryRun: false,
    busy: false,
    deviceId: 'dev-1',
    startedAt: 0,
    finishedAt: 5,
    durationMs: 5,
    workspaces: [
      {
        workspace: 'user',
        ok: true,
        uploaded: 1,
        refreshed: 0,
        downloaded: 0,
        imported: 0,
        skippedDuplicates: 0,
        conflicts: 0,
        edgesPushed: 0,
        edgesLinked: 0,
        edgesDangling: 0,
        invalid: 0,
        error: null,
      },
    ],
    error: null,
    ...overrides,
  }
}

test('a successful run omits the null error the output schema rejects', async () => {
  const tool = createSyncTool({ run: async () => result(), t })
  const value = await tool.execute({})
  assert.equal(Object.hasOwn(value, 'error'), false)
  assert.equal(typeof value.text, 'string')
  assert.match(value.text, /Done in/)
})

test('a failed run keeps the error object', async () => {
  const tool = createSyncTool({
    run: async () => result({ ok: false, workspaces: [], error: { code: 'remote-db', message: 'down' } }),
    t,
  })
  const value = await tool.execute({ dry_run: true })
  assert.equal(value.error.code, 'remote-db')
  assert.match(value.text, /Not completed: down/)
  // error is intentionally absent from the output schema: the host rejects a
  // declared-but-null property, while additionalProperties allows the object.
  assert.equal(Object.hasOwn(tool.output.schema.properties, 'error'), false)
})

test('the tool forwards dry_run and scopes', async () => {
  let seen
  const tool = createSyncTool({
    run: async (input) => {
      seen = input
      return result()
    },
    t,
  })
  await tool.execute({ dry_run: true, scopes: ['user', 42, 'shared'] })
  assert.deepEqual(seen, { dryRun: true, scopes: ['user', 'shared'] })
})
