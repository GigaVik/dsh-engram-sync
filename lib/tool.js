import { renderSummary } from './messages.js'

const SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    dryRun: { type: 'boolean' },
    busy: { type: 'boolean' },
    deviceId: { type: 'string' },
    startedAt: { type: 'number' },
    finishedAt: { type: 'number' },
    durationMs: { type: 'number' },
    workspaces: {
      type: 'array',
      items: { type: 'object', additionalProperties: true },
    },
    text: { type: 'string' },
  },
}

/**
 * Tool definition for a manual sync run. Runs are serialized: a second call while
 * a scheduled run is active reports `busy` instead of starting a parallel pass.
 *
 * @param {object} options
 * @param {(input: {dryRun?: boolean, scopes?: string[]}) => Promise<object>} options.run
 * @param {(key: string, params?: Record<string, unknown>) => string} options.t
 */
export function createSyncTool({ run, t }) {
  return {
    name: 'sync_memory',
    description: t('tool.description'),
    parameters: {
      type: 'object',
      properties: {
        dry_run: { type: 'boolean', description: t('tool.dryRun') },
        scopes: {
          type: 'array',
          items: { type: 'string', enum: ['user', 'shared', 'project'] },
          description: t('tool.scopes'),
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: SUMMARY_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: String(value.text ?? '') }],
    },
    isConcurrencySafe: () => false,
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const scopes = Array.isArray(input.scopes)
        ? input.scopes.filter((scope) => typeof scope === 'string')
        : undefined
      const result = await run({ dryRun: input.dry_run === true, scopes })
      const payload = { ...result, text: renderSummary(result, t) }
      // The output schema declares `error` as an object; omit it instead of
      // sending null, which the host validator rejects.
      if (payload.error === null || payload.error === undefined) delete payload.error
      return payload
    },
  }
}
