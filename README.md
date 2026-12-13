# dsh-engram-sync

Плагин DSH: синхронизирует память [`@kenz1117/dsh-engram`](https://github.com/kenz1117/dsh-engram)
с PostgreSQL.

## Зачем

Общая память на нескольких устройствах: новые записи, связи и надгробия забытых записей
появляются на всех устройствах. Синхронизация идёт через HTTP-API engram; SQLite и код engram
не затрагиваются.

## Запуск

### Из npm

**Plugins → Add plugin** → `dsh-engram-sync`.

### Из git

```powershell
git clone https://github.com/GigaVik/dsh-engram-sync.git
```

**Plugins → Add plugin** → каталог клона.

### Настройка

Откройте страницу плагина в **Plugins** → `dsh-engram-sync` и задайте поля: `remote_db_url`,
`ssl` и пароль — в зашифрованном сейфе DSH (плагин `dsh-sealed-secrets`, панель 🔑) под именем
`ENGRAM_SYNC_PG_PASSWORD` либо через `password_file`. Затем выполните `sync_memory` в новой сессии.

Подробности: [docs/REFERENCE.md](https://github.com/GigaVik/dsh-engram-sync/blob/main/docs/REFERENCE.md) ·
[handoff для второго устройства](https://github.com/GigaVik/dsh-engram-sync/blob/main/handoff_engram_sync_plugin.md).
