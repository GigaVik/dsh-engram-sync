const FLAT = {
  ru: {
    'tool.description':
      'Синхронизировать локальную память Engram с удалённой базой PostgreSQL: выгрузить отсутствующие на сервере записи и импортировать записи, которых нет на этом устройстве. Работает через штатный HTTP-API Engram, не трогает SQLite. Обычно запускается по расписанию из настроек плагина dsh-engram-sync; этот инструмент — для ручного запуска и проверки.',
    'tool.dryRun': 'Только показать план: не писать в PostgreSQL и не импортировать в Engram.',
    'tool.scopes': 'Ограничить набор дворцов (по умолчанию берётся из настроек плагина).',
    header: 'Синхронизация Engram · устройство {device}',
    dryRun: 'Режим проверки: удалённая БД не изменяется',
    workspaceLine:
      '{workspace}: выгружено {uploaded}, обновлено {refreshed}, получено {downloaded}, импортировано {imported}, дубликатов {skipped}, конфликтов {conflicts}, связей {edges}',
    workspaceEmpty: '{workspace}: изменений нет',
    workspaceError: '{workspace}: {message}',
    statusOk: 'Готово за {duration}',
    statusPartial: 'Завершено с ошибками за {duration}',
    statusFailed: 'Не выполнено: {message}',
    busy: 'Синхронизация уже выполняется, повторите позже.',
    'errors.configMissingUrl': 'не задан remote_db_url в настройках плагина dsh-engram-sync',
    'errors.configMissingPassword':
      'не найден пароль PostgreSQL: сохраните секрет {name} в сейфе DSH (или задайте переменную окружения)',
    'errors.engramUnavailable':
      'локальный API Engram недоступен ({detail}); проверьте, что dsh-engram включён и веб-сервер DSH запущен',
    'errors.remoteUnavailable': 'удалённая БД недоступна: {detail}',
    'errors.lockBusy': 'другое устройство уже выполняет синхронизацию',
    'errors.importFailed': 'импорт в Engram не удался: {detail}',
    'errors.partial': 'часть дворцов синхронизирована с ошибками',
    durationMs: '{value} мс',
    durationSec: '{value} с',
    durationMin: '{value} мин',
  },
  en: {
    'tool.description':
      "Sync local Engram memory with a remote PostgreSQL database: upload records the server lacks and import records this device lacks. It uses the engram HTTP API and never touches SQLite. The dsh-engram-sync plugin normally syncs on a schedule; this tool is for a manual run or a plan check.",
    'tool.dryRun': 'Only compute the plan: write nothing to PostgreSQL and import nothing into Engram.',
    'tool.scopes': 'Limit the set of memory stores (defaults to the plugin config).',
    header: 'Engram sync · device {device}',
    dryRun: 'Dry run: the remote database is not modified',
    workspaceLine:
      '{workspace}: uploaded {uploaded}, refreshed {refreshed}, downloaded {downloaded}, imported {imported}, duplicates {skipped}, conflicts {conflicts}, edges {edges}',
    workspaceEmpty: '{workspace}: no changes',
    workspaceError: '{workspace}: {message}',
    statusOk: 'Done in {duration}',
    statusPartial: 'Finished with errors in {duration}',
    statusFailed: 'Not completed: {message}',
    busy: 'A sync is already running; try again later.',
    'errors.configMissingUrl': 'remote_db_url is not set in the dsh-engram-sync config',
    'errors.configMissingPassword':
      'PostgreSQL password not found: store the secret {name} in the DSH vault (or set the environment variable)',
    'errors.engramUnavailable':
      'the local Engram API is unavailable ({detail}); check that dsh-engram is enabled and the DSH web server is running',
    'errors.remoteUnavailable': 'the remote database is unavailable: {detail}',
    'errors.lockBusy': 'another device is already syncing',
    'errors.importFailed': 'the import into Engram failed: {detail}',
    'errors.partial': 'some memory stores finished with errors',
    durationMs: '{value} ms',
    durationSec: '{value} s',
    durationMin: '{value} min',
  },
  zh: {
    'tool.description':
      '把本机 Engram 记忆与远程 PostgreSQL 数据库双向同步：上传服务器缺少的记录，导入本机缺少的记录。全程走 engram 的 HTTP API，不读写 SQLite。平时由 dsh-engram-sync 插件按计划自动同步；本工具用于手动执行或查看计划。',
    'tool.dryRun': '只计算计划：不写 PostgreSQL，也不向 Engram 导入。',
    'tool.scopes': '限制要同步的记忆库（默认取插件配置）。',
    header: 'Engram 同步 · 设备 {device}',
    dryRun: '试运行：不修改远程数据库',
    workspaceLine:
      '{workspace}: 上传 {uploaded}，更新 {refreshed}，下载 {downloaded}，导入 {imported}，重复 {skipped}，冲突 {conflicts}，关系 {edges}',
    workspaceEmpty: '{workspace}: 无变化',
    workspaceError: '{workspace}: {message}',
    statusOk: '完成，用时 {duration}',
    statusPartial: '完成但有错误，用时 {duration}',
    statusFailed: '未完成：{message}',
    busy: '同步正在进行，请稍后再试。',
    'errors.configMissingUrl': '未在 dsh-engram-sync 配置中设置 remote_db_url',
    'errors.configMissingPassword': '找不到 PostgreSQL 密码：请把密钥 {name} 存到 DSH 保险库（或设置环境变量）',
    'errors.engramUnavailable': '本地 Engram API 不可用（{detail}）；请确认 dsh-engram 已启用且 DSH Web 服务在运行',
    'errors.remoteUnavailable': '远程数据库不可用：{detail}',
    'errors.lockBusy': '另一台设备正在同步',
    'errors.importFailed': '导入 Engram 失败：{detail}',
    'errors.partial': '部分记忆库同步出错',
    durationMs: '{value} 毫秒',
    durationSec: '{value} 秒',
    durationMin: '{value} 分钟',
  },
}

export const LANGUAGES = ['ru', 'en', 'zh']

/**
 * Resolve the output language: an explicit code wins, otherwise the host locale.
 * @param {unknown} raw - config.language value.
 * @returns {'ru'|'en'|'zh'}
 */
export function resolveLanguage(raw) {
  if (typeof raw === 'string' && LANGUAGES.includes(raw)) return raw
  let locale = ''
  try {
    locale = Intl.DateTimeFormat().resolvedOptions().locale || ''
  } catch {
    locale = ''
  }
  const primary = locale.split('-')[0].toLowerCase()
  return LANGUAGES.includes(primary) ? primary : 'en'
}

/**
 * Build a message function for one language.
 * @param {'ru'|'en'|'zh'} language
 * @returns {(key: string, params?: Record<string, unknown>) => string}
 */
export function createMessages(language) {
  const table = FLAT[language] ?? FLAT.en
  return function t(key, params) {
    const template = table[key] ?? FLAT.en[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name) =>
      Object.hasOwn(params, name) ? String(params[name]) : match,
    )
  }
}

function formatDuration(ms, t) {
  if (ms < 1000) return t('durationMs', { value: Math.max(0, Math.round(ms)) })
  const seconds = ms / 1000
  if (seconds < 60) return t('durationSec', { value: seconds.toFixed(1) })
  return t('durationMin', { value: Math.round(seconds / 60) })
}

/**
 * Render a sync result as plain text for the agent.
 * @param {object} result - runSync result.
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @returns {string}
 */
export function renderSummary(result, t) {
  const lines = [t('header', { device: result.deviceId ?? '?' })]
  if (result.dryRun) lines.push(t('dryRun'))
  if (result.busy) {
    lines.push(t('busy'))
    return lines.join('\n')
  }
  for (const part of result.workspaces ?? []) {
    if (!part.ok) {
      lines.push(t('workspaceError', { workspace: part.workspace, message: part.error?.message ?? '' }))
      continue
    }
    const changed =
      part.uploaded + part.refreshed + part.downloaded + part.imported + part.edgesPushed > 0
    lines.push(
      changed
        ? t('workspaceLine', {
            workspace: part.workspace,
            uploaded: part.uploaded,
            refreshed: part.refreshed,
            downloaded: part.downloaded,
            imported: part.imported,
            skipped: part.skippedDuplicates,
            conflicts: part.conflicts,
            edges: part.edgesPushed,
          })
        : t('workspaceEmpty', { workspace: part.workspace }),
    )
    if (part.error !== null && part.error !== undefined) {
      lines.push(t('workspaceError', { workspace: part.workspace, message: part.error.message }))
    }
  }
  const duration = formatDuration(result.finishedAt - result.startedAt, t)
  if (result.ok) lines.push(t('statusOk', { duration }))
  else if (result.error !== null && result.error !== undefined) lines.push(t('statusFailed', { message: result.error.message }))
  else lines.push(t('statusPartial', { duration }))
  return lines.join('\n')
}
