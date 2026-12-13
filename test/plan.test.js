import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computePlan,
  edgeRow,
  isUsableRecord,
  recordRow,
  stateHash,
  toMillis,
  workspaceProject,
  workspaceScope,
} from '../lib/sync.js'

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
    lastAccessedAt: 1_800_000_000_000,
    accessCount: 4,
    ...overrides,
  }
}

function remoteRow(recordValue, updatedAt = 1_700_000_500_000) {
  return {
    id: recordValue.id,
    state_hash: stateHash(recordValue),
    status: recordValue.status,
    updated_at: new Date(updatedAt),
  }
}

const base = {
  localRecords: [],
  remoteRows: [],
  lastSyncAt: null,
  policy: 'last_write_wins',
  syncStatusChanges: true,
  syncForgottenRecords: true,
}

test('state hash ignores access counters and review, but tracks state', () => {
  const a = record('a')
  const b = { ...a, lastAccessedAt: a.lastAccessedAt + 999, accessCount: 99, review: { reps: 5 } }
  assert.equal(stateHash(a), stateHash(b))
  assert.notEqual(stateHash(a), stateHash({ ...a, status: 'forgotten' }))
  assert.notEqual(stateHash(a), stateHash({ ...a, importance: 0.9 }))
  assert.notEqual(stateHash(a), stateHash({ ...a, slot: { room: 'fact', index: 2 } }))
})

test('local-only records are uploaded and remote-only records downloaded', () => {
  const local = [record('new')]
  const remote = [remoteRow(record('remote-only'))]
  const plan = computePlan({ ...base, localRecords: local, remoteRows: remote })
  assert.deepEqual(
    plan.upload.map((item) => item.id),
    ['new'],
  )
  assert.deepEqual(
    plan.download.map((item) => item.id),
    ['remote-only'],
  )
  assert.equal(plan.refresh.length, 0)
  assert.equal(plan.conflicts.length, 0)
})

test('equal hashes produce no work', () => {
  const local = record('same')
  const plan = computePlan({ ...base, localRecords: [local], remoteRows: [remoteRow(local)] })
  assert.equal(plan.upload.length + plan.refresh.length + plan.download.length + plan.conflicts.length, 0)
})

test('local_wins refreshes a drift and logs no conflict', () => {
  const local = record('drift', { status: 'forgotten' })
  const remote = [remoteRow(record('drift'))]
  const plan = computePlan({ ...base, localRecords: [local], remoteRows: remote, policy: 'local_wins' })
  assert.equal(plan.refresh.length, 1)
  assert.equal(plan.conflicts.length, 0)
})

test('remote_wins keeps the remote snapshot and records a conflict', () => {
  const local = record('drift', { status: 'forgotten' })
  const plan = computePlan({
    ...base,
    localRecords: [local],
    remoteRows: [remoteRow(record('drift'))],
    policy: 'remote_wins',
  })
  assert.equal(plan.refresh.length, 0)
  assert.equal(plan.conflicts.length, 1)
  assert.equal(plan.conflicts[0].resolution, 'remote_kept')
})

test('last_write_wins compares the remote write time with the device watermark', () => {
  const local = record('drift', { status: 'forgotten' })
  const remote = [remoteRow(record('drift'), 2_000)]

  const localNewer = computePlan({ ...base, localRecords: [local], remoteRows: remote, lastSyncAt: 3_000 })
  assert.equal(localNewer.refresh.length, 1)
  assert.equal(localNewer.conflicts.length, 0)

  const remoteNewer = computePlan({ ...base, localRecords: [local], remoteRows: remote, lastSyncAt: 1_000 })
  assert.equal(remoteNewer.refresh.length, 0)
  assert.equal(remoteNewer.conflicts.length, 1)

  const firstSync = computePlan({ ...base, localRecords: [local], remoteRows: remote, lastSyncAt: null })
  assert.equal(firstSync.refresh.length, 1)
})

test('state sync can be disabled', () => {
  const local = record('drift', { status: 'forgotten' })
  const plan = computePlan({
    ...base,
    localRecords: [local],
    remoteRows: [remoteRow(record('drift'))],
    syncStatusChanges: false,
  })
  assert.equal(plan.refresh.length, 0)
  assert.equal(plan.conflicts[0].resolution, 'state_sync_disabled')
})

test('forgotten records are skipped when their sync is disabled', () => {
  const local = [record('forgotten-local', { status: 'forgotten' }), record('active-local')]
  const remote = [remoteRow(record('forgotten-remote', { status: 'forgotten' }))]
  const plan = computePlan({ ...base, localRecords: local, remoteRows: remote, syncForgottenRecords: false })
  assert.deepEqual(
    plan.upload.map((item) => item.id),
    ['active-local'],
  )
  assert.equal(plan.download.length, 0)
})

test('records and edges map onto the remote row shape', () => {
  const row = recordRow(record('a'), 'user', 'dev-1')
  assert.equal(row.id, 'a')
  assert.equal(row.text, 'content a')
  assert.equal(row.deviceId, 'dev-1')
  assert.equal(row.createdAt, new Date(1_700_000_000_000).toISOString())
  assert.equal(row.stateHash, stateHash(record('a')))

  const edge = edgeRow({ from: 'a', to: 'b', type: 'related', createdAt: 1_700_000_000_000 }, 'project:db', 'dev-1')
  assert.equal(edge.workspace, 'project:db')
  assert.equal(edge.type, 'related')
})

test('workspace helpers split project keys', () => {
  assert.equal(workspaceScope('user'), 'user')
  assert.equal(workspaceProject('user'), undefined)
  assert.equal(workspaceScope('project:abc.db'), 'project')
  assert.equal(workspaceProject('project:abc.db'), 'abc.db')
})

test('toMillis accepts dates, numbers and ISO strings', () => {
  assert.equal(toMillis(new Date(5)), 5)
  assert.equal(toMillis(7), 7)
  assert.equal(toMillis('1970-01-01T00:00:00.010Z'), 10)
  assert.equal(toMillis(null), null)
  assert.equal(toMillis('nope'), null)
})

test('isUsableRecord rejects incomplete exports', () => {
  assert.equal(isUsableRecord(record('a')), true)
  assert.equal(isUsableRecord({ ...record('a'), content: undefined }), false)
  assert.equal(isUsableRecord({ ...record('a'), createdAt: 'yesterday' }), false)
  assert.equal(isUsableRecord(null), false)
})
