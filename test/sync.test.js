import test from 'node:test'
import assert from 'node:assert/strict'
import { recordRow, stateHash, runSync } from '../lib/sync.js'
import { resolveConfig } from '../lib/config.js'
import { createMessages } from '../lib/messages.js'
import { SyncError } from '../lib/errors.js'

const t = createMessages('en')

function record(id, overrides = {}) {
  return {
    id,
    scope: 'user',
    kind: 'fact',
    content: `content ${id}`,
    importance: 0.5,
    confidence: 0.5,
    status: 'active',
    createdAt: 1_700_000_000_000,
    lastAccessedAt: 1_700_000_000_000,
    accessCount: 0,
    ...overrides,
  }
}

function makeEngram({ exports = new Map(), workspaces = [], importResult = {}, failScope } = {}) {
  const calls = { exports: [], imports: [], workspaces: 0 }
  return {
    calls,
    async exportScope({ scope, projectDbName }) {
      calls.exports.push({ scope, projectDbName })
      if (scope === failScope) throw new SyncError('engram-api', 'Engram API is unreachable', '/api/engram/export')
      return exports.get(scope) ?? { records: [], edges: [] }
    },
    async workspaces() {
      calls.workspaces += 1
      return workspaces
    },
    async importData({ scope, data, dryRun }) {
      calls.imports.push({ scope, records: data.records.length, edges: data.edges.length, dryRun })
      if (dryRun) {
        return {
          imported: 0,
          skippedDuplicates: 0,
          conflicts: 0,
          edgesLinked: 0,
          edgesDangling: 0,
          preview: importResult.preview,
        }
      }
      return {
        imported: importResult.imported ?? data.records.length,
        skippedDuplicates: importResult.skippedDuplicates ?? 0,
        conflicts: importResult.conflicts ?? 0,
        edgesLinked: importResult.edgesLinked ?? data.edges.length,
        edgesDangling: importResult.edgesDangling ?? 0,
      }
    },
  }
}

function makeRemote({ planRows = new Map(), payloads = new Map(), edges = [], locked = true, state = null, failUpsert = false, base = new Map(), aliases = new Map() } = {}) {
  const calls = {
    ping: 0,
    ensure: 0,
    begin: 0,
    commit: 0,
    rollback: 0,
    uploads: 0,
    refreshes: 0,
    saves: [],
    conflicts: [],
    runs: [],
    unlocks: 0,
    edgePushes: 0,
    baseSaves: [],
    aliasSaves: [],
  }
  const baseEntries = new Map(base)
  const aliasEntries = new Map(aliases)
  return {
    calls,
    async ping() {
      calls.ping += 1
      return true
    },
    async tryLock() {
      return locked
    },
    async ensureSchema() {
      calls.ensure += 1
    },
    async begin() {
      calls.begin += 1
    },
    async commit() {
      calls.commit += 1
    },
    async rollback() {
      calls.rollback += 1
    },
    async getPlanRows(workspace) {
      return planRows.get(workspace) ?? []
    },
    async getState() {
      return state
    },
    async getPayloads(_workspace, ids) {
      const map = new Map()
      for (const id of ids) if (payloads.has(id)) map.set(id, payloads.get(id))
      return map
    },
    async getBase() {
      return new Map(baseEntries)
    },
    async saveBase(_workspace, entries) {
      calls.baseSaves.push(entries)
      for (const entry of entries) baseEntries.set(entry.recordId, { local_hash: entry.localHash, remote_hash: entry.remoteHash })
      return entries.length
    },
    async getAliases() {
      return new Map(aliasEntries)
    },
    async saveAliases(_workspace, entries) {
      calls.aliasSaves.push(entries)
      for (const entry of entries) aliasEntries.set(entry.remoteId, entry.localId)
      return entries.length
    },
    async getEdges() {
      return edges
    },
    async upsertRecords(rows) {
      if (failUpsert) throw new SyncError('remote-db', 'PostgreSQL operation failed', 'write failed')
      calls.uploads += rows.length
      return rows.length
    },
    async refreshRecord() {
      calls.refreshes += 1
      return 1
    },
    async upsertEdges(rows) {
      calls.edgePushes += rows.length
      return rows.length
    },
    async logConflict(conflict) {
      calls.conflicts.push(conflict)
    },
    async saveState(stateValue) {
      calls.saves.push(stateValue)
    },
    async logRun(run) {
      calls.runs.push(run)
    },
    async unlock() {
      calls.unlocks += 1
    },
  }
}

const config = () => resolveConfig({ remote_db_url: 'postgres://u@db:5432/engram' })
const userConfig = () => resolveConfig({ remote_db_url: 'postgres://u@db:5432/engram', sync_scopes: ['user'] })

test('dry run reports the plan without writing anywhere', async () => {
  const engram = makeEngram({
    exports: new Map([['user', { records: [record('a'), record('b')], edges: [] }]]),
  })
  const remote = makeRemote()
  const result = await runSync({ config: config(), deviceId: 'dev-1', engram, remote, logger: {}, t, dryRun: true })
  const user = result.workspaces.find((part) => part.workspace === 'user')
  assert.equal(result.ok, true)
  assert.equal(user.uploaded, 2)
  assert.equal(remote.calls.ping, 1)
  assert.equal(remote.calls.ensure, 0)
  assert.equal(remote.calls.begin + remote.calls.commit + remote.calls.uploads, 0)
  assert.equal(remote.calls.saves.length, 0)
  assert.equal(engram.calls.imports.length, 0)
})

test('a real run uploads local-only records and imports remote-only records', async () => {
  const local = record('a')
  const remoteOnly = record('b')
  const engram = makeEngram({
    exports: new Map([['user', { records: [local], edges: [{ from: 'a', to: 'b', type: 'related', createdAt: 1_700_000_000_000 }] }]]),
  })
  const remote = makeRemote({
    planRows: new Map([['user', [recordRow(remoteOnly, 'user', 'other-device')].map((row) => ({ ...row, state_hash: stateHash(remoteOnly), updated_at: new Date() }))]]),
    payloads: new Map([['b', remoteOnly]]),
  })
  const result = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  const user = result.workspaces.find((part) => part.workspace === 'user')
  assert.equal(result.ok, true)
  assert.equal(user.uploaded, 1)
  assert.equal(user.downloaded, 1)
  assert.equal(user.imported, 1)
  assert.equal(user.edgesPushed, 1)
  assert.equal(remote.calls.begin, 1)
  assert.equal(remote.calls.commit, 1)
  assert.equal(remote.calls.unlocks, 1)
  assert.equal(remote.calls.saves.length >= 1, true)
  assert.equal(remote.calls.runs.length, 1)
  assert.equal(remote.calls.runs[0].ok, true)
  assert.equal(engram.calls.imports[0].records, 1)
  assert.equal(engram.calls.imports[0].scope, 'user')
})

test('a lock held by another device skips every workspace', async () => {
  const engram = makeEngram({ exports: new Map([['user', { records: [record('a')], edges: [] }]]) })
  const remote = makeRemote({ locked: false })
  const result = await runSync({ config: config(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'lock-busy')
  assert.equal(result.workspaces.length, 2)
  assert.equal(result.workspaces.every((part) => part.error.code === 'lock-busy'), true)
  assert.equal(engram.calls.exports.length, 0)
  assert.equal(remote.calls.ensure, 0)
})

test('one failing workspace does not stop the others', async () => {
  const engram = makeEngram({
    exports: new Map([
      ['user', { records: [record('a')], edges: [] }],
      ['shared', { records: [record('s')], edges: [] }],
    ]),
    failScope: 'shared',
  })
  const remote = makeRemote()
  const result = await runSync({ config: config(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(result.ok, false)
  assert.equal(result.error, null)
  const user = result.workspaces.find((part) => part.workspace === 'user')
  const shared = result.workspaces.find((part) => part.workspace === 'shared')
  assert.equal(user.ok, true)
  assert.equal(shared.ok, false)
  assert.equal(shared.error.code, 'engram-api')
  assert.equal(remote.calls.runs.length, 1)
})

test('a failed write rolls back and reports remote-db', async () => {
  const engram = makeEngram({ exports: new Map([['user', { records: [record('a')], edges: [] }]]) })
  const remote = makeRemote({ failUpsert: true })
  const result = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  const user = result.workspaces.find((part) => part.workspace === 'user')
  assert.equal(user.ok, false)
  assert.equal(user.error.code, 'remote-db')
  assert.equal(remote.calls.rollback, 1)
  assert.equal(remote.calls.commit, 0)
  assert.equal(remote.calls.unlocks, 1)
})

test('project scope enumerates only existing palaces', async () => {
  const engram = makeEngram({
    exports: new Map([['project', { records: [], edges: [] }]]),
    workspaces: [
      { dbName: 'project-a.db', exists: true },
      { dbName: 'project-b.db', exists: false },
      { dbName: 'project-a.db', exists: true },
    ],
  })
  const remote = makeRemote()
  const scoped = resolveConfig({ remote_db_url: 'postgres://u@db:5432/engram', sync_scopes: ['project'] })
  const result = await runSync({ config: scoped, deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(result.workspaces.length, 1)
  assert.equal(result.workspaces[0].workspace, 'project:project-a.db')
  assert.deepEqual(engram.calls.exports, [{ scope: 'project', projectDbName: 'project-a.db' }])
})

test('forgotten records stay local when their sync is disabled', async () => {
  const engram = makeEngram({
    exports: new Map([
      ['user', { records: [record('gone', { status: 'forgotten' }), record('kept')], edges: [] }],
    ]),
  })
  const remote = makeRemote({
    planRows: new Map([
      ['user', [{ id: 'remote-gone', state_hash: 'x', status: 'forgotten', updated_at: new Date() }]],
    ]),
    payloads: new Map([['remote-gone', record('remote-gone', { status: 'forgotten' })]]),
  })
  const scoped = resolveConfig({ remote_db_url: 'postgres://u@db:5432/engram', sync_forgotten_records: false })
  await runSync({ config: scoped, deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(remote.calls.uploads, 1)
  assert.equal(engram.calls.imports.length, 0)
})

test('the base makes a resolved conflict sticky across runs', async () => {
  const local = record('drift', { status: 'forgotten' })
  const remoteOnlyRecord = record('drift')
  const engram = makeEngram({ exports: new Map([['user', { records: [local], edges: [] }]]) })
  const remote = makeRemote({
    planRows: new Map([
      ['user', [{ id: 'drift', state_hash: stateHash(remoteOnlyRecord), status: 'active', updated_at: new Date(2_000) }]],
    ]),
    payloads: new Map([['drift', remoteOnlyRecord]]),
    state: { last_sync_at: new Date(1_000) },
  })
  const first = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(first.workspaces[0].conflicts, 1)
  assert.equal(first.workspaces[0].refreshed, 0)
  assert.equal(remote.calls.baseSaves.length, 1)
  const second = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(second.workspaces[0].conflicts, 0)
  assert.equal(second.workspaces[0].refreshed, 0)
})

test('an import preview duplicate becomes an alias and is not re-downloaded', async () => {
  const remoteOnlyRecord = record('r1')
  const engram = makeEngram({
    exports: new Map([['user', { records: [], edges: [] }]]),
    importResult: {
      preview: { entries: [{ id: 'r1', classification: 'duplicate', duplicateOf: 'local-twin' }] },
    },
  })
  const remote = makeRemote({
    planRows: new Map([
      ['user', [{ id: 'r1', state_hash: stateHash(remoteOnlyRecord), status: 'active', updated_at: new Date() }]],
    ]),
    payloads: new Map([['r1', remoteOnlyRecord]]),
  })
  const first = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  const user = first.workspaces[0]
  assert.equal(user.downloaded, 1)
  assert.equal(user.imported, 0)
  assert.equal(user.skippedDuplicates, 1)
  assert.deepEqual(remote.calls.aliasSaves[0], [{ remoteId: 'r1', localId: 'local-twin' }])
  assert.equal(engram.calls.imports.length, 1)
  assert.equal(engram.calls.imports[0].dryRun, true)
  const second = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  assert.equal(second.workspaces[0].downloaded, 0)
})

test('a preview-confirmed import writes records and their base', async () => {
  const remoteOnlyRecord = record('r2')
  const engram = makeEngram({
    exports: new Map([['user', { records: [], edges: [] }]]),
    importResult: { preview: { entries: [{ id: 'r2', classification: 'new' }] } },
  })
  const remote = makeRemote({
    planRows: new Map([
      ['user', [{ id: 'r2', state_hash: stateHash(remoteOnlyRecord), status: 'active', updated_at: new Date() }]],
    ]),
    payloads: new Map([['r2', remoteOnlyRecord]]),
  })
  const result = await runSync({ config: userConfig(), deviceId: 'dev-1', engram, remote, logger: {}, t })
  const user = result.workspaces[0]
  assert.equal(user.imported, 1)
  assert.equal(engram.calls.imports.length, 2)
  assert.equal(engram.calls.imports[1].dryRun, undefined)
  const saved = remote.calls.baseSaves.flat()
  assert.ok(saved.some((entry) => entry.recordId === 'r2' && entry.localHash === stateHash(remoteOnlyRecord)))
})
