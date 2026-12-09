# House Divided Gallery

Статический сайт кампании **«Дом Разделённый»** (D&D) на базе **Quartz v5** с кастомными модулями галерей персонажей, карт гадания, совместных заметок партии и оптимизации изображений.

## Локальные плагины (`local-plugins/`)

- `character-gallery/` — серверный (HAST) рендеринг карточек NPC и персонажей игроков, каруселей, пометки погибших (`~~Имя~~` / `💀`), генерация `static/character-index.json` и клиентская подсветка упоминаний.
- `divination-cards/` — серверный (HAST) рендеринг старших/младших эмблем и раскладов, генерация `static/divination-index.json` и ленивая загрузка `static/divination-cards.{js,css}` на страницах с `cssclasses: [divination-page]`.
- `collab-notes/` — совместные заметки и доски Excalidraw (TipTap + Yjs + Firebase Realtime Database), листы персонажей, клиентский экспорт в ZIP (`backup-export.ts`), отдельный чанк `static/collab-excalidraw.{js,css}`.
- `image-optimize/` — оптимизация крупных растровых изображений (`.png`/`.jpg` ≥ 150 КБ) в WebP (`public/cache/*.webp`) только на этапе сборки без изменения исходников.
- `target-highlight/`, `no-index/` — подсветка переходов по якорям и запрет индексации (`robots.txt` / `<meta name="robots">`).

## Команды разработки

- `npx quartz build` — полная сборка сайта в `public/`
- `npx quartz build --serve` — локальный сервер предпросмотра
- `npm test` — запуск unit-тестов (Quartz + `local-plugins/**/*.test.ts`)
- `npm run check:local` — проверка типов (`tsconfig.json` и `tsconfig.local.json`) и форматирования (`local-plugins/` и `scripts/`)

## Важно про `content/`

Подкаталоги `content/Cache`, `content/Персонажи`, `content/Правила` и `content/Предметы` — это Windows NTFS-джанкшены на хранилище Obsidian Vault. Не запускайте глобальное форматирование (вроде Prettier) по всей корневой директории с захватом `content/` и не модифицируйте файлы внутри джанкшенов напрямую. Регулярные файлы контента в репозитории — `content/index.md` и `content/Заметки.md`.

## Настройка Firebase

Подробная инструкция по Realtime Database, правилам доступа (`firebase.database.rules.json`), генератору правил (`scripts/generate-firebase-rules.mjs`) и ограничениям API-ключа описана в [FIREBASE_SETUP.md](FIREBASE_SETUP.md).
