import { createHash } from 'node:crypto'
import { chunk } from './remote.js'
import { SyncError, toSyncError } from './errors.js'

/**
 * State fingerprint of one memory record.
 *
 * Content of an engram record never changes for a given id, so a differing hash
 * means the record state changed (status, importance, confidence, slot, caption).
 * Last-access counters and the review schedule are device-local learning and are
 * deliberately excluded: including them would rewrite remote rows on every read.
 *
 * @param {object} record
 * @returns {string}
 */
export function stateHash(record) {
  const parts = [
    record.id,
    record.scope,
    record.kind,
    record.content,
    record.status,
    Number.isFinite(record.importance) ? record.importance : null,
    Number.isFinite(record.confidence) ? record.confidence : null,
    record.createdAt,
    record.slot?.room ?? null,
    record.slot?.index ?? null,
    record.imagery?.caption ?? null,
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** True when a record from the engram export carries the fields this plugin indexes. */
export function isUsableRecord(record) {
  return (
    record !== null &&
    typeof record === 'object' &&
    typeof record.id === 'string' &&
    record.id !== '' &&
    typeof record.content === 'string' &&
    typeof record.scope === 'string' &&
    typeof record.kind === 'string' &&
    typeof record.status === 'string' &&
    Number.isFinite(record.createdAt)
  )
}

/** Timestamp valued in milliseconds from a pg timestamptz, a number, or an ISO string. */
export function toMillis(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(String(value))
  return Number.isNaN(parsed) ? null : parsed
}

/** Scope implied by a workspace key. */
export function workspaceScope(workspace) {
  return workspace.startsWith('project:') ? 'project' : workspace
}

/** Project dbName implied by a workspace key, or undefined for user/shared. */
export function workspaceProject(workspace) {
  return workspace.startsWith('project:') ? workspace.slice('project:'.length) : undefined
}

/**
 * Retirement order of a record status. Sync may move a record forward
 * (active → archived → forgotten) but must never revive it: a device that still
 * has an old "active" copy would otherwise overwrite the retirement every run.
 */
export const STATUS_ORDER = Object.freeze({ active: 0, archived: 1, forgotten: 2 })

/** Rank of a record status; unknown statuses count as active. */
export function statusRank(status) {
  return Object.prototype.hasOwnProperty.call(STATUS_ORDER, status) ? STATUS_ORDER[status] : STATUS_ORDER.active
}

/** More retired of two statuses (active < archived < forgotten). */
export function mergeStatus(localStatus, remoteStatus) {
  return statusRank(remoteStatus) > statusRank(localStatus) ? remoteStatus : localStatus
}

/** Map an exported record onto the remote row shape. */
export function recordRow(record, workspace, deviceId) {
  const createdAt = toMillis(record.createdAt)
  return {
    id: String(record.id),
    workspace,
    text: String(record.content ?? ''),
    createdAt: new Date(createdAt ?? Date.now()).toISOString(),
    deviceId,
    scope: String(record.scope ?? workspaceScope(workspace)),
    kind: String(record.kind ?? ''),
    status: String(record.status ?? 'active'),
    stateHash: stateHash(record),
    payload: record,
  }
}

/** Map an exported edge onto the remote row shape. */
export function edgeRow(edge, workspace, deviceId) {
  return {
    workspace,
    from: String(edge.from),
    to: String(edge.to),
    type: String(edge.type),
    createdAt: new Date(toMillis(edge.createdAt) ?? Date.now()).toISOString(),
    deviceId,
  }
}

/**
 * Classify records into upload, refresh, download and conflicts.
 *
 * A per-device base (`baseHashes`: record id → the last reconciled pair of
 * state hashes) turns the comparison into a three-way merge: only a side that
 * changed since the base may write, and an already-reconciled pair stays
 * settled even when the two sides still disagree (state changes cannot be
 * applied locally, so remote changes are adopted silently). Legacy records
 * without a base fall back to the old watermark heuristic once and receive a
 * base afterwards.
 *
 * `aliases` maps a remote record id to the id of a local record with the same
 * content that engram refused to import; such rows are never downloaded again.
 *
 * @param {object} input
 * @param {object[]} input.localRecords - usable records from the local export.
 * @param {{id: string, state_hash: string, status: string, updated_at: unknown}[]} input.remoteRows
 * @param {number | null} input.lastSyncAt - ms of the last completed run on this device.
 * @param {'last_write_wins'|'local_wins'|'remote_wins'} input.policy
 * @param {boolean} input.syncStatusChanges
 * @param {boolean} input.syncForgottenRecords
 * @param {Map<string, {local_hash: string, remote_hash: string}>} [input.baseHashes]
 * @param {Map<string, string>} [input.aliases]
 * @returns {{upload: object[], refresh: object[], download: object[], conflicts: object[], base: {recordId: string, localHash: string, remoteHash: string}[]}}
 */
export function computePlan({
  localRecords,
  remoteRows,
  lastSyncAt,
  policy,
  syncStatusChanges,
  syncForgottenRecords,
  baseHashes = new Map(),
  aliases = new Map(),
}) {
  const plan = { upload: [], refresh: [], download: [], conflicts: [], base: [] }
  const rememberBase = (recordId, localHash, remoteHash) => {
    const previous = baseHashes.get(recordId)
    if (previous !== undefined && previous.local_hash === localHash && previous.remote_hash === remoteHash) return
    plan.base.push({ recordId, localHash, remoteHash })
  }
  const localById = new Map()
  for (const record of localRecords) {
    if (!syncForgottenRecords && record.status === 'forgotten') continue
    localById.set(String(record.id), record)
  }
  const remoteById = new Map()
  for (const row of remoteRows) remoteById.set(String(row.id), row)

  for (const [id, record] of localById) {
    const remote = remoteById.get(id)
    const localHash = stateHash(record)
    if (remote === undefined) {
      plan.upload.push(record)
      rememberBase(id, localHash, localHash)
      continue
    }
    const remoteHash = String(remote.state_hash)
    if (remoteHash === localHash) {
      rememberBase(id, localHash, remoteHash)
      continue
    }
    const base = baseHashes.get(id)
    // This exact pair was already reconciled; stay settled until one side
    // actually changes.
    if (base !== undefined && base.local_hash === localHash && base.remote_hash === remoteHash) continue
    const localChanged = base === undefined || base.local_hash !== localHash
    const remoteChanged = base === undefined || base.remote_hash !== remoteHash
    if (base !== undefined && !localChanged && remoteChanged) {
      // Only the remote moved. Engram cannot rewrite an existing record, so the
      // newer remote state is adopted without a write.
      rememberBase(id, localHash, remoteHash)
      continue
    }
    if (!syncStatusChanges) {
      plan.conflicts.push({
        recordId: id,
        localHash,
        remoteHash,
        resolution: 'state_sync_disabled',
      })
      rememberBase(id, localHash, remoteHash)
      continue
    }
    const remoteUpdatedAt = toMillis(remote.updated_at)
    let push
    if (policy === 'local_wins') {
      push = true
    } else if (policy === 'remote_wins') {
      push = false
    } else if (base !== undefined && localChanged && !remoteChanged) {
      push = true
    } else {
      // Legacy row without a base, or both sides changed: the old watermark
      // heuristic decides once and the base makes the decision sticky.
      push = lastSyncAt === null || remoteUpdatedAt === null || remoteUpdatedAt <= lastSyncAt
    }
    if (!push) {
      plan.conflicts.push({ recordId: id, localHash, remoteHash, resolution: 'remote_kept' })
      rememberBase(id, localHash, remoteHash)
      continue
    }
    // Monotonic status: a retirement already visible on the remote side is
    // carried into the snapshot instead of being revived.
    const effectiveStatus = mergeStatus(record.status, remote.status)
    const pushed = effectiveStatus === record.status ? record : { ...record, status: effectiveStatus }
    plan.refresh.push(pushed)
    rememberBase(id, localHash, stateHash(pushed))
  }

  for (const [id, row] of remoteById) {
    if (localById.has(id)) continue
    if (aliases.has(id)) continue
    if (!syncForgottenRecords && row.status === 'forgotten') continue
    plan.download.push(row)
  }

  return plan
}

function buildWorkspaces(requested, items) {
  const workspaces = []
  if (requested.includes('user')) workspaces.push({ workspace: 'user' })
  if (requested.includes('shared')) workspaces.push({ workspace: 'shared' })
  if (requested.includes('project')) {
    const seen = new Set()
    for (const item of items) {
      if (item === null || typeof item !== 'object' || typeof item.dbName !== 'string' || item.dbName === '') continue
      if (item.exists !== true || seen.has(item.dbName)) continue
      seen.add(item.dbName)
      workspaces.push({ workspace: `project:${item.dbName}` })
    }
  }
  return workspaces
}

function errorPayload(error) {
  return { code: error.code, message: error.detail ? `${error.message}: ${error.detail}` : error.message }
}

function emptyPart(workspace) {
  return {
    workspace,
    ok: false,
    uploaded: 0,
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
  }
}

/**
 * One full sync run across the requested scopes.
 *
 * @param {object} input
 * @param {ReturnType<import('./config.js').resolveConfig>} input.config
 * @param {string} input.deviceId
 * @param {{ exportScope: Function, workspaces: Function, importData: Function }} input.engram
 * @param {Awaited<ReturnType<import('./remote.js').createRemoteStore>>} input.remote
 * @param {Console} input.logger
 * @param {(key: string, params?: Record<string, unknown>) => string} input.t
 * @param {boolean} [input.dryRun]
 * @param {string[]} [input.scopes]
 */
export async function runSync({ config, deviceId, engram, remote, logger, t, dryRun = false, scopes }) {
  const startedAt = Date.now()
  const requested = Array.isArray(scopes) && scopes.length > 0 ? scopes : config.sync_scopes
  const result = {
    ok: false,
    dryRun,
    busy: false,
    startedAt,
    finishedAt: startedAt,
    durationMs: 0,
    deviceId,
    workspaces: [],
    error: null,
  }

  let locked = false
  try {
    let items = []
    if (requested.includes('project')) items = await engram.workspaces()
    const planned = buildWorkspaces(requested, items)
    if (planned.length === 0) {
      result.ok = true
      result.finishedAt = Date.now()
      result.durationMs = result.finishedAt - result.startedAt
      return result
    }

    if (dryRun) {
      await remote.ping()
    } else {
      locked = await remote.tryLock()
      if (!locked) {
        result.error = { code: 'lock-busy', message: t('errors.lockBusy') }
        result.workspaces = planned.map(({ workspace }) => ({ ...emptyPart(workspace), error: result.error }))
        result.finishedAt = Date.now()
        result.durationMs = result.finishedAt - result.startedAt
        return result
      }
      await remote.ensureSchema()
    }

    for (const { workspace } of planned) {
      const part = emptyPart(workspace)
      const scope = workspaceScope(workspace)
      const projectDbName = workspaceProject(workspace)
      try {
        const local = await engram.exportScope({ scope, projectDbName })
        const localRecords = []
        for (const record of local.records) {
          if (!isUsableRecord(record)) {
            part.invalid += 1
            continue
          }
          localRecords.push(record)
        }
        const remoteRows = await remote.getPlanRows(workspace)
        const state = await remote.getState(workspace)
        const baseHashes = await remote.getBase(workspace)
        const aliases = await remote.getAliases(workspace)
        const plan = computePlan({
          localRecords,
          remoteRows,
          lastSyncAt: toMillis(state?.last_sync_at),
          policy: config.conflict_resolution,
          syncStatusChanges: config.sync_status_changes,
          syncForgottenRecords: config.sync_forgotten_records,
          baseHashes,
          aliases,
        })

        part.uploaded = plan.upload.length
        part.refreshed = plan.refresh.length
        part.downloaded = plan.download.length
        part.conflicts = plan.conflicts.length

        if (dryRun) {
          part.ok = true
          result.workspaces.push(part)
          continue
        }

        await remote.begin()
        try {
          part.uploaded = await remote.upsertRecords(
            plan.upload.map((record) => recordRow(record, workspace, deviceId)),
          )
          let refreshed = 0
          for (const record of plan.refresh) {
            refreshed += await remote.refreshRecord(recordRow(record, workspace, deviceId))
          }
          part.refreshed = refreshed
          for (const conflict of plan.conflicts) {
            await remote.logConflict({
              workspace,
              recordId: conflict.recordId,
              localHash: conflict.localHash,
              remoteHash: conflict.remoteHash,
              resolution: conflict.resolution,
              detail: { syncedAt: startedAt, policy: config.conflict_resolution },
            })
          }
          await remote.saveBase(workspace, plan.base)
          if (config.sync_edges) {
            const edges = local.edges
              .filter((edge) => edge !== null && typeof edge === 'object' && typeof edge.from === 'string' && typeof edge.to === 'string' && typeof edge.type === 'string')
              .map((edge) => edgeRow(edge, workspace, deviceId))
            part.edgesPushed = await remote.upsertEdges(edges)
          }
          await remote.commit()
        } catch (error) {
          await remote.rollback()
          throw error
        }

        if (plan.download.length > 0) {
          const payloads = await remote.getPayloads(
            workspace,
            plan.download.map((row) => String(row.id)),
          )
          const records = []
          for (const row of plan.download) {
            const payload = payloads.get(String(row.id))
            if (payload === undefined) {
              part.invalid += 1
              continue
            }
            records.push(payload)
          }
          const importedBase = []
          for (const batch of chunk(records, config.batch_size)) {
            let batchToImport = batch
            let previewEntries
            try {
              const preview = await engram.importData({
                scope,
                projectDbName,
                data: { exportedAt: Date.now(), records: batch, edges: [] },
                dryRun: true,
              })
              previewEntries = Array.isArray(preview?.preview?.entries) ? preview.preview.entries : undefined
            } catch {
              previewEntries = undefined
            }
            const aliasesToSave = []
            if (previewEntries !== undefined) {
              const byId = new Map(batch.map((record) => [String(record.id), record]))
              const fresh = []
              for (const entry of previewEntries) {
                const id = String(entry?.id ?? '')
                if (entry?.classification === 'duplicate') {
                  const localId = String(entry?.duplicateOf ?? '')
                  if (localId !== '') aliasesToSave.push({ remoteId: id, localId })
                  part.skippedDuplicates += 1
                } else if (entry?.classification === 'new') {
                  const record = byId.get(id)
                  if (record !== undefined) fresh.push(record)
                } else {
                  part.conflicts += 1
                }
              }
              batchToImport = fresh
            }
            if (aliasesToSave.length > 0) await remote.saveAliases(workspace, aliasesToSave)
            if (batchToImport.length === 0) continue
            const imported = await engram.importData({
              scope,
              projectDbName,
              data: { exportedAt: Date.now(), records: batchToImport, edges: [] },
            })
            part.imported += imported.imported
            part.skippedDuplicates += imported.skippedDuplicates
            part.conflicts += imported.conflicts
            part.edgesLinked += imported.edgesLinked
            part.edgesDangling += imported.edgesDangling
            for (const record of batchToImport) {
              const hash = stateHash(record)
              importedBase.push({ recordId: String(record.id), localHash: hash, remoteHash: hash })
            }
          }
          if (importedBase.length > 0) await remote.saveBase(workspace, importedBase)
        }

        if (config.sync_edges) {
          const remoteEdges = await remote.getEdges(workspace)
          if (remoteEdges.length > 0) {
            const imported = await engram.importData({
              scope,
              projectDbName,
              data: {
                exportedAt: Date.now(),
                records: [],
                edges: remoteEdges.map((edge) => ({
                  from: edge.from_id,
                  to: edge.to_id,
                  type: edge.type,
                  createdAt: toMillis(edge.created_at) ?? Date.now(),
                })),
              },
            })
            part.edgesLinked += imported.edgesLinked
            part.edgesDangling += imported.edgesDangling
          }
        }

        const now = Date.now()
        await remote.saveState({
          workspace,
          lastSyncAt: now,
          lastPushAt: part.uploaded + part.refreshed > 0 ? now : null,
          lastPullAt: now,
          lastError: null,
        })
        part.ok = true
      } catch (error) {
        const syncError = toSyncError(error)
        part.error = errorPayload(syncError)
        logger.warn?.(`[dsh-engram-sync] ${workspace}: ${part.error.message}`)
        try {
          await remote.saveState({
            workspace,
            lastSyncAt: null,
            lastPushAt: null,
            lastPullAt: null,
            lastError: part.error.message.slice(0, 1000),
          })
        } catch {
          // A state write is best effort when the database itself is failing.
        }
      }
      result.workspaces.push(part)
    }

    const succeeded = result.workspaces.filter((part) => part.ok).length
    result.ok = succeeded === result.workspaces.length
    if (!result.ok && succeeded === 0 && result.workspaces.length > 0) {
      result.error = result.workspaces[0].error ?? { code: 'partial', message: t('errors.partial') }
    }
  } catch (error) {
    const syncError = toSyncError(error)
    result.error = errorPayload(syncError)
    logger.warn?.(`[dsh-engram-sync] sync failed: ${result.error.message}`)
  } finally {
    if (locked) await remote.unlock()
    result.finishedAt = Date.now()
    result.durationMs = result.finishedAt - result.startedAt
    if (!dryRun && result.workspaces.length > 0) {
      try {
        await remote.logRun({
          startedAt: result.startedAt,
          finishedAt: result.finishedAt,
          ok: result.ok,
          stats: {
            deviceId,
            workspaces: result.workspaces.map((part) => ({
              workspace: part.workspace,
              ok: part.ok,
              uploaded: part.uploaded,
              refreshed: part.refreshed,
              downloaded: part.downloaded,
              imported: part.imported,
              skippedDuplicates: part.skippedDuplicates,
              conflicts: part.conflicts,
              edgesPushed: part.edgesPushed,
              edgesLinked: part.edgesLinked,
              edgesDangling: part.edgesDangling,
              invalid: part.invalid,
              error: part.error,
            })),
          },
          error: result.error?.message ?? null,
        })
      } catch (error) {
        logger.warn?.(`[dsh-engram-sync] run log was not written: ${toSyncError(error).message}`)
      }
    }
  }

  return result
}
