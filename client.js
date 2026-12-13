/**
 * dsh-engram-sync — browser settings form.
 *
 * Registers `plugins.bundle.config` for this bundle, so the plugin's own page
 * in Plugins (Settings → Plugins) shows the editable fields. The form talks to
 * the loopback route `/dsh-engram-sync/config`; saving writes the row config
 * through the Host config editor and restarts the plugin.
 */
window.__ModuleLoader__.load({
  id: 'dsh-engram-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-engram-sync'

    const DICT = {
      en: {
        sectionTitle: 'Settings',
        urlLabel: 'PostgreSQL',
        urlHint: 'postgres://user@host:5432/db',
        sslLabel: 'TLS',
        passwordEnvLabel: 'Secret name',
        passwordEnvHint: 'The password lives in the encrypted DSH vault (dsh-sealed-secrets, 🔑) under this name; do not paste it here.',
        passwordFileLabel: 'Password file',
        passwordFileHint: 'Alternative: an absolute path to a mode-600 file with the password.',
        intervalLabel: 'Sync every, minutes',
        intervalHint: '0 — manual runs only',
        autoStartLabel: 'Sync at plugin start',
        scopesLabel: 'Memory stores',
        scopeProjectHint: 'project — only when the same project identity exists on every device',
        conflictLabel: 'Conflicts',
        languageLabel: 'Language',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved. The plugin restarts; refresh the page to see the new values.',
        saveFailed: 'Could not save',
        loadFailed: 'Could not read the settings',
        noEditor: 'This profile has no config editor; set the values in cordis.patch.yml instead.',
      },
      ru: {
        sectionTitle: 'Настройки',
        urlLabel: 'PostgreSQL',
        urlHint: 'postgres://user@host:5432/db',
        sslLabel: 'TLS',
        passwordEnvLabel: 'Имя секрета',
        passwordEnvHint: 'Пароль хранится в зашифрованном сейфе DSH (dsh-sealed-secrets, 🔑) под этим именем; сюда его вводить не нужно.',
        passwordFileLabel: 'Файл с паролем',
        passwordFileHint: 'Альтернатива: абсолютный путь к файлу 600 с паролем.',
        intervalLabel: 'Синхронизация, мин',
        intervalHint: '0 — только вручную',
        autoStartLabel: 'Синхронизировать при старте',
        scopesLabel: 'Дворцы',
        scopeProjectHint: 'project — только если одинаковая идентичность проекта на всех устройствах',
        conflictLabel: 'Конфликты',
        languageLabel: 'Язык',
        save: 'Сохранить',
        saving: 'Сохраняю…',
        saved: 'Сохранено. Плагин перезапускается; обновите страницу, чтобы увидеть новые значения.',
        saveFailed: 'Не удалось сохранить',
        loadFailed: 'Не удалось прочитать настройки',
        noEditor: 'В этом профиле нет редактора настроек; задайте значения в cordis.patch.yml.',
      },
      zh: {
        sectionTitle: '设置',
        urlLabel: 'PostgreSQL',
        urlHint: 'postgres://user@host:5432/db',
        sslLabel: 'TLS',
        passwordEnvLabel: '密钥名称',
        passwordEnvHint: '密码保存在 DSH 加密保险库（dsh-sealed-secrets，🔑）中，名称即此项；不要在这里填写密码。',
        passwordFileLabel: '密码文件',
        passwordFileHint: '替代方案：含密码的 600 权限文件的绝对路径。',
        intervalLabel: '同步间隔，分钟',
        intervalHint: '0 — 仅手动运行',
        autoStartLabel: '启动时同步',
        scopesLabel: '记忆库',
        scopeProjectHint: 'project — 仅当各设备上的项目标识一致时',
        conflictLabel: '冲突',
        languageLabel: '语言',
        save: '保存',
        saving: '正在保存…',
        saved: '已保存。插件正在重启；刷新页面即可看到新值。',
        saveFailed: '保存失败',
        loadFailed: '无法读取设置',
        noEditor: '此配置没有配置编辑器；请改在 cordis.patch.yml 中设置。',
      },
    }

    const labelStyle = { color: 'var(--dsw-alias-text-secondary, #9a9aa2)', fontSize: 12 }
    const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', flexWrap: 'wrap' }
    const fieldStyle = {
      padding: '4px 6px',
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border, rgba(255,255,255,.16))',
      background: 'var(--dsw-alias-bg-elevated, rgba(255,255,255,.06))',
      color: 'inherit',
      font: 'inherit',
    }
    const hintStyle = { ...labelStyle, opacity: 0.75, flexBasis: '100%', marginLeft: 0 }

    function ConfigPanel(props) {
      const t = props.t
      const [settings, setSettings] = React.useState(null)
      const [editable, setEditable] = React.useState(true)
      const [status, setStatus] = React.useState({ kind: 'idle', text: '' })

      React.useEffect(() => {
        let alive = true
        fetch('/dsh-engram-sync/config')
          .then((response) => response.json())
          .then((data) => {
            if (!alive) return
            if (data && data.ok) {
              setSettings(data.config)
              setEditable(data.editable !== false)
            } else {
              setStatus({ kind: 'error', text: (data && data.error) || t('loadFailed') })
            }
          })
          .catch((error) => alive && setStatus({ kind: 'error', text: String((error && error.message) || error) }))
        return () => {
          alive = false
        }
      }, [])

      if (settings === null) {
        return h('div', { style: labelStyle }, status.text || '…')
      }

      const busy = status.kind === 'saving'
      const update = (patch) => setSettings({ ...settings, ...patch })
      const select = (value, options, onChange) =>
        h(
          'select',
          { value, disabled: busy || !editable, style: { ...fieldStyle, minWidth: 140 }, onChange: (event) => onChange(event.target.value) },
          options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
        )
      const text = (value, onChange, width) =>
        h('input', {
          type: 'text',
          value,
          disabled: busy || !editable,
          style: { ...fieldStyle, width: width ?? 260 },
          onChange: (event) => onChange(event.target.value),
        })

      const toggleScope = (scope, checked) => {
        const next = new Set(settings.sync_scopes || [])
        if (checked) next.add(scope)
        else next.delete(scope)
        update({ sync_scopes: [...next] })
      }

      const save = () => {
        setStatus({ kind: 'saving', text: t('saving') })
        fetch('/dsh-engram-sync/config', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            remote_db_url: settings.remote_db_url,
            ssl: settings.ssl,
            password_env: settings.password_env,
            password_file: settings.password_file,
            sync_interval_minutes: Number(settings.sync_interval_minutes) || 0,
            auto_sync_on_start: settings.auto_sync_on_start === true,
            sync_scopes: settings.sync_scopes,
            conflict_resolution: settings.conflict_resolution,
            language: settings.language,
          }),
        })
          .then((response) => response.json())
          .then((data) => {
            if (data && data.ok) {
              if (data.config) setSettings(data.config)
              setStatus({ kind: 'saved', text: t('saved') })
            } else {
              setStatus({ kind: 'error', text: t('saveFailed') + ': ' + ((data && data.error) || 'HTTP') })
            }
          })
          .catch((error) => setStatus({ kind: 'error', text: t('saveFailed') + ': ' + String((error && error.message) || error) }))
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 0 8px' } },
        h('div', { style: { fontWeight: 600, marginBottom: 2 } }, t('sectionTitle')),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('urlLabel')),
          text(settings.remote_db_url, (value) => update({ remote_db_url: value }), 340),
          h('span', { style: hintStyle }, t('urlHint')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('sslLabel')),
          select(settings.ssl, [
            { value: 'require', label: 'require' },
            { value: 'verify-full', label: 'verify-full' },
            { value: 'disable', label: 'disable' },
          ], (value) => update({ ssl: value })),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('passwordEnvLabel')),
          text(settings.password_env, (value) => update({ password_env: value }), 220),
          h('span', { style: hintStyle }, t('passwordEnvHint')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('passwordFileLabel')),
          text(settings.password_file, (value) => update({ password_file: value }), 340),
          h('span', { style: hintStyle }, t('passwordFileHint')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('intervalLabel')),
          h('input', {
            type: 'number',
            min: 0,
            max: 1440,
            step: 1,
            value: settings.sync_interval_minutes,
            disabled: busy || !editable,
            style: { ...fieldStyle, width: 90 },
            onChange: (event) => update({ sync_interval_minutes: Number(event.target.value) }),
          }),
          h('span', { style: hintStyle }, t('intervalHint')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('input', {
            type: 'checkbox',
            checked: settings.auto_sync_on_start === true,
            disabled: busy || !editable,
            onChange: (event) => update({ auto_sync_on_start: event.target.checked }),
          }),
          h('span', null, t('autoStartLabel')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('scopesLabel')),
          ['user', 'shared', 'project'].map((scope) =>
            h(
              'label',
              { key: scope, style: { display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 8 } },
              h('input', {
                type: 'checkbox',
                checked: (settings.sync_scopes || []).includes(scope),
                disabled: busy || !editable,
                onChange: (event) => toggleScope(scope, event.target.checked),
              }),
              h('span', null, scope),
            ),
          ),
          h('span', { style: hintStyle }, t('scopeProjectHint')),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('conflictLabel')),
          select(settings.conflict_resolution, [
            { value: 'last_write_wins', label: 'last_write_wins' },
            { value: 'local_wins', label: 'local_wins' },
            { value: 'remote_wins', label: 'remote_wins' },
          ], (value) => update({ conflict_resolution: value })),
        ),

        h(
          'label',
          { style: rowStyle },
          h('span', { style: labelStyle }, t('languageLabel')),
          select(settings.language, [
            { value: 'auto', label: 'auto' },
            { value: 'ru', label: 'Русский' },
            { value: 'en', label: 'English' },
            { value: 'zh', label: '中文' },
          ], (value) => update({ language: value })),
        ),

        editable
          ? null
          : h('div', { style: { ...labelStyle, marginTop: 4 } }, t('noEditor')),

        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 } },
          h(
            'button',
            {
              type: 'button',
              disabled: busy || !editable,
              onClick: save,
              style: {
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px solid var(--dsw-alias-accent, #2f6fed)',
                background: 'var(--dsw-alias-accent, #2f6fed)',
                color: '#fff',
                cursor: busy || !editable ? 'default' : 'pointer',
                font: 'inherit',
              },
            },
            t('save'),
          ),
          h(
            'span',
            {
              style: {
                ...labelStyle,
                color: status.kind === 'error' ? 'var(--dsw-alias-danger, #ff8a8a)' : labelStyle.color,
              },
            },
            status.text,
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICT), 'dsh-engram-sync: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-engram-sync', order: 0, inject: () => ({ t }) },
            ConfigPanel,
          ),
        )
      },
    }
  },
})
