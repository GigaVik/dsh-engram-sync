import test from 'node:test'
import assert from 'node:assert/strict'
import { createMessages, resolveLanguage, renderSummary } from '../lib/messages.js'

test('resolveLanguage honors explicit codes and falls back to the locale', () => {
  assert.equal(resolveLanguage('ru'), 'ru')
  assert.equal(resolveLanguage('zh'), 'zh')
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0].toLowerCase()
  const expected = ['ru', 'en', 'zh'].includes(locale) ? locale : 'en'
  assert.equal(resolveLanguage('auto'), expected)
  assert.equal(resolveLanguage('fr'), expected)
  assert.equal(resolveLanguage(undefined), expected)
})

test('messages interpolate placeholders', () => {
  const t = createMessages('en')
  assert.match(t('workspaceLine', { workspace: 'user', uploaded: 1 }), /user/)
  assert.equal(t('missing.key'), 'missing.key')
})

test('renders a successful summary in Russian', () => {
  const t = createMessages('ru')
  const text = renderSummary(
    {
      ok: true,
      dryRun: false,
      deviceId: 'dev-1',
      startedAt: 0,
      finishedAt: 1200,
      workspaces: [
        {
          workspace: 'user',
          ok: true,
          uploaded: 2,
          refreshed: 1,
          downloaded: 3,
          imported: 3,
          skippedDuplicates: 0,
          conflicts: 1,
          edgesPushed: 4,
          error: null,
        },
      ],
      error: null,
    },
    t,
  )
  assert.match(text, /Синхронизация Engram/)
  assert.match(text, /user:/)
  assert.match(text, /Готово/)
})

test('renders the busy notice without a status line', () => {
  const t = createMessages('ru')
  const text = renderSummary(
    {
      ok: false,
      dryRun: false,
      busy: true,
      deviceId: 'dev-1',
      startedAt: 0,
      finishedAt: 0,
      workspaces: [],
      error: { code: 'busy', message: 'busy' },
    },
    t,
  )
  assert.match(text, /уже выполняется/)
  assert.doesNotMatch(text, /Готово|Не выполнено/)
})

test('renders partial and failed summaries', () => {
  const t = createMessages('en')
  const partial = renderSummary(
    {
      ok: false,
      dryRun: true,
      deviceId: 'dev-1',
      startedAt: 0,
      finishedAt: 10,
      workspaces: [
        { workspace: 'user', ok: true, uploaded: 0, refreshed: 0, downloaded: 0, imported: 0, skippedDuplicates: 0, conflicts: 0, edgesPushed: 0, error: null },
        { workspace: 'shared', ok: false, error: { code: 'remote-db', message: 'down' }, uploaded: 0, refreshed: 0, downloaded: 0, imported: 0, skippedDuplicates: 0, conflicts: 0, edgesPushed: 0 },
      ],
      error: null,
    },
    t,
  )
  assert.match(partial, /Dry run/)
  assert.match(partial, /shared: down/)
  assert.match(partial, /Finished with errors/)

  const failed = renderSummary(
    {
      ok: false,
      dryRun: false,
      deviceId: 'dev-1',
      startedAt: 0,
      finishedAt: 10,
      workspaces: [],
      error: { code: 'config', message: 'remote_db_url is not configured' },
    },
    t,
  )
  assert.match(failed, /Not completed: remote_db_url is not configured/)
})
