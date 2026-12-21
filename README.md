# House Divided Gallery

Статический сайт и база знаний для настольной ролевой кампании на базе **Quartz v5**: галереи карточек, интерактивные игровые колоды, совместные заметки и доски Excalidraw в реальном времени, а также автоматическая оптимизация изображений в WebP при сборке.

## Стек технологий

![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Quartz v5](https://img.shields.io/badge/Quartz-v5-2B2B2B?style=flat-square) ![TipTap](https://img.shields.io/badge/TipTap-3-111827?style=flat-square) ![Yjs](https://img.shields.io/badge/Yjs-13-6E56CF?style=flat-square) ![Excalidraw](https://img.shields.io/badge/Excalidraw-0.18-6965DB?style=flat-square) ![Firebase](https://img.shields.io/badge/Firebase-RTDB-FFCA28?style=flat-square&logo=firebase&logoColor=black) ![Sharp](https://img.shields.io/badge/Sharp-0.35-99CC00?style=flat-square) ![esbuild](https://img.shields.io/badge/esbuild-0.28-FFCF00?style=flat-square&logo=esbuild&logoColor=black) ![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-CI%2FCD-2088FF?style=flat-square&logo=githubactions&logoColor=white) ![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-Deploy-222222?style=flat-square&logo=githubpages&logoColor=white)

## Модули (`local-plugins/`)

| Модуль | Назначение |
| --- | --- |
| `character-gallery/` | Генерация карточек NPC и персонажей игроков на этапе сборки (через HTML-дерево HAST / unified), карусели, пометки погибших (`~~Имя~~`), генерация `static/character-index.json` и клиентская подсветка упоминаний. |
| `divination-cards/` | Генерация игровых карт и раскладов на этапе сборки (HAST), генерация `static/divination-index.json` и ленивая загрузка `static/divination-cards.{js,css}` на страницах с `cssclasses: [divination-page]`. |
| `collab-notes/` | Совместные заметки и доски Excalidraw (TipTap + Yjs + Firebase Realtime Database), листы персонажей, клиентский экспорт в ZIP (`backup-export.ts`), отдельный чанк `static/collab-excalidraw.{js,css}`. |
| `image-optimize/` | Оптимизация крупных растровых изображений (`.png`/`.jpg` ≥ 150 КБ) в WebP (`public/cache/*.webp`) на этапе сборки через Sharp (с подгрузкой полного разрешения в лайтбоксе по запросу) без изменения исходников. |
| `target-highlight/` | Подсветка элементов при переходе по якорям. |
| `no-index/` | Запрет индексации поисковыми системами (`robots.txt` и `<meta name="robots">`). |
| `shared/` | Общие политики и утилиты для клиентских плагинов (в том числе управление поповерами при SPA-навигации). |

## Структура проекта

Основа сайта — **Quartz v5** (`quartz/`), ниже — основные модули и конфигурация:

```text
hd-gallery/
├── local-plugins/                  # Локальные плагины (HAST-трансформация, клиентские модули, unit-тесты)
│   ├── character-gallery/
│   ├── collab-notes/
│   ├── divination-cards/
│   ├── image-optimize/
│   ├── no-index/
│   ├── shared/
│   └── target-highlight/
├── scripts/
│   └── generate-firebase-rules.mjs # Генератор правил безопасности Firebase RTDB
├── .github/workflows/
│   └── deploy.yml                  # CI/CD: typecheck, тесты, сборка и деплой на GitHub Pages
├── quartz.config.yaml              # Тема, шрифты, плагины и настройки Quartz
├── firebase.database.rules.json    # Правила доступа Firebase Realtime Database
└── FIREBASE_SETUP.md               # Инструкция по настройке Firebase и ограничений API-ключа
```

## Сборка, тесты и CI/CD

При каждом пуше в ветку `v5` workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) автоматически выполняет:

1. Проверку типов: `tsc --noEmit` и `tsc -p tsconfig.local.json --noEmit`.
2. Запуск unit-тестов: `npm test`.
3. Сборку сайта: `npx quartz build`.
4. Публикацию каталога `public/` на **GitHub Pages**.

## Команды разработки

```bash
# Полная сборка сайта в public/
npx quartz build

# Локальный сервер предпросмотра
npx quartz build --serve

# Запуск unit-тестов (Quartz + local-plugins/**/*.test.ts)
npm test

# Проверка типов (tsconfig.json и tsconfig.local.json) и Prettier для local-plugins/ и scripts/
npm run check:local
```

## Настройка Firebase

Подробная инструкция по Realtime Database, правилам доступа (`firebase.database.rules.json`), генератору правил (`scripts/generate-firebase-rules.mjs`) и ограничениям API-ключа описана в [FIREBASE_SETUP.md](FIREBASE_SETUP.md).
