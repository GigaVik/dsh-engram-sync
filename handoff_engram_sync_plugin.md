# Handoff: dsh-engram-sync на втором DSH

## Goal

Поднять плагин синхронизации памяти Engram с PostgreSQL на втором ПК и проверить
двусторонний обмен записями.

## State

- Репозиторий: <https://github.com/GigaVik/dsh-engram-sync> (public), ветка `main`, тег `v0.2.1`.
- DSH 0.3.0-rc.4+: sync сам аутентифицирует свои HTTP-вызовы к `/api/engram` через
  `connection.authentication` (engram не патчится); на 0.2.x этот механизм не нужен.
- На первом ПК работает: `@kenz1117/dsh-engram` 0.11.5 + PostgreSQL 18.7; синхронизировано
  117 записей `user`, 11 `shared`, 7 связей; повторный запуск идемпотентен.
- Схема `public.engram_sync*` создаётся первым настоящим (не `dry_run`) запуском.
- npm-пакет не опубликован (невалидный `NPM_TOKEN`) — ставим из GitHub.

## Decisions

- Установка из GitHub, без npm.
- Пароль: сейф + `password_env`; если сейф не является провайдером `ctx.credentials`,
  используется `password_file` (файл 600). На первом ПК сработал именно `password_file`.
- `ssl: disable`: PostgreSQL на сервере без TLS, доступ по локальной сети.
- Дворцы `user` + `shared`; `project` выключен; импорт аддитивный (существующие `id`
  не перезаписываются).
- `device_id` генерируется автоматически из hostname/пользователя/профиля.

## Next step

Пройти Runbook ниже. «Готово» = `sync_memory` дважды подряд без ошибок, второй раз
«изменений нет», а на первом ПК после его `sync_memory` появились записи второго.

## Open questions / Gotchas

- HTTP-API engram работает только по loopback (`/api/engram/*`) и только при запущенном
  веб-сервере DSH; в headless-профиле будет ошибка `engram-api`.
- `ssl: require` на этом сервере даёт «server does not support SSL connections».
- Импорт не перезаписывает существующие `id`: `engram_forget`/`engram_update` на устройстве A
  не отменяют запись, уже полученную устройством B.
- Новый ПК должен попадать в подсеть, разрешённую в `pg_hba.conf` на сервере.
- После сохранения конфига плагин перезапускается, инструмент `sync_memory` на миг исчезает —
  повторите вызов.
- Каталог плагина ставится ссылкой (`link:`), зависимости лежат в его `node_modules`;
  после переноса/очистки — `pnpm install` в каталоге пакета.

## Runbook

### 0. Предпосылки

- DSH запущен с профилем, где включён `@kenz1117/dsh-engram` (≥ 0.11.5) и есть веб-сервер.
- Node 22+ (идёт вместе с DSH), доступ по сети к PostgreSQL.
- Реквизиты подключения (host, port, database, user) возьмите с первого ПК из
  `cordis.patch.yml` профиля, строка `- id: dsh-engram-sync`, поле `remote_db_url`.
  В этом файле они не приводятся, чтобы не публиковать внутреннюю сеть.

### 1. Установка

```powershell
git clone https://github.com/GigaVik/dsh-engram-sync.git
```

Затем **Plugins → Add plugin** → каталог клона. Альтернатива — зависимость в профиле:
`"dsh-engram-sync": "github:GigaVik/dsh-engram-sync#v0.2.1"`, `pnpm install` в профиле,
`dsh-engram-sync` в `dsh.profile.bundles`.

Откройте новую сессию и убедитесь, что инструмент `sync_memory` появился.

### 2. Конфигурация

Откройте страницу плагина в **Plugins** → `dsh-engram-sync` и заполните поля формы:
`remote_db_url`, `ssl`, `password_env` (имя секрета) или `password_file`, интервал и дворцы.
Сохранение перезапускает плагин; обновите страницу, чтобы увидеть новые значения.

Если формы нет (профиль без веб-клиента), задайте те же значения в `cordis.patch.yml` профиля:

```yaml
- id: dsh-engram-sync
  config:
    remote_db_url: postgres://<PG_USER>@<PG_HOST>:<PG_PORT>/<PG_DB>
    ssl: disable
    password_env: ENGRAM_SYNC_PG_PASSWORD
    sync_interval_minutes: 5
    auto_sync_on_start: true
    sync_scopes: [user, shared]
    language: ru
```

Подставьте реальные `<PG_*>` (пример структуры: `postgres://app@db.example.com:5432/appdb`,
но значения берите со своего первого ПК). Пароль в URL не пишите.

### 3. Пароль (заносит пользователь)

1. Откройте зашифрованный сейф DSH (плагин `dsh-sealed-secrets`, панель 🔑) и сохраните
   секрет **`ENGRAM_SYNC_PG_PASSWORD`** = пароль PostgreSQL
   (или измените `password_env` на своё имя ключа).
2. Проверьте `sync_memory` с `dry_run: true`.
   - Если подключение дошло до БД — готово.
   - Если ошибка «PostgreSQL password is not configured» — сейф `dsh-sealed-secrets` не отдаёт
     значения через `ctx.credentials`. Тогда включите режим провайдера в настройках сейфа
     (нужен перезапуск) **или** используйте файл:

     ```powershell
     $dir = Join-Path $env:USERPROFILE '.dsh\engram-sync'
     New-Item -ItemType Directory -Force $dir | Out-Null
     Set-Content -Path (Join-Path $dir 'pg-password') -Value '<PASSWORD>' -NoNewline -Encoding ascii
     ```

     и добавьте в конфиг:
     `password_file: C:/Users/<USER>/.dsh/engram-sync/pg-password`.
     Файл дополнительно ограничьте ACL: `icacls <file> /inheritance:r /grant:r "<user>:(R)"`.

### 4. Проверка

1. `sync_memory` (`dry_run: true`).
   - До первого настоящего запуска возможна ошибка `relation "public.engram_sync" does not
     exist` — это нормально: схема ещё не создана.
2. `sync_memory` без параметров — создаёт схему и выгружает локальные записи.
3. `sync_memory` ещё раз — должно быть «изменений нет» (идемпотентность).
4. На первом ПК выполните `sync_memory`: он импортирует записи второго устройства.
   «Готово», когда оба устройства видят общий набор и конфликтов нет.

Опциональная проверка БД (с сервера):

```sql
select workspace, count(*) from public.engram_sync group by workspace order by workspace;
select count(*) from public.engram_sync_conflict;  -- ожидается 0
```

### 5. Доступ с новой подсети

Если второй ПК не в подсети, уже разрешённой на сервере, добавьте в `pg_hba.conf`
строку для его подсети (по образцу существующей):

```
host    all             all             <LAN_SUBNET>            scram-sha-256
```

Затем `select pg_reload_conf();` (без рестарта контейнера). Перед правкой сделайте бэкап файла.

### 6. Откат

- Удалить плагин: **Plugins** → удалить бандл/строку `dsh-engram-sync` (или убрать из
  `dsh.profile.bundles` и зависимостей).
- Локальная память engram не затрагивается. Удалённые таблицы `public.engram_sync*` можно
  оставить или удалить вручную — они не влияют на локальную работу.

### 7. Что сообщить по итогам

- Версия DSH и engram на втором ПК.
- Вывод `sync_memory` (счётчики) первого и повторного запуска.
- Совпали ли `count(*)` по `workspace` на обоих устройствах и есть ли конфликты.
- Если ошибка — её код (`config`, `remote-db`, `engram-api`, `lock-busy`, `import`).
