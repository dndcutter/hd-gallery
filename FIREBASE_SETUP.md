# Настройка Firebase для совместных заметок

Система заметок работает полностью на статическом сайте (GitHub Pages) через бесплатный тариф **Firebase Spark** (без сервера и без «засыпания» базы при перерывах).

## 1. Создание проекта Firebase

1. Откройте [Firebase Console](https://console.firebase.google.com/) и создайте новый проект (Google Analytics можно отключить).
2. Выберите **Web (`</>`)**, зарегистрируйте приложение (например, `hd-gallery`) и скопируйте объект `firebaseConfig`.

## 2. Включение входа через Google (Authentication)

1. В левом меню откройте **Build -> Authentication -> Get started**.
2. На вкладке **Sign-in method** выберите **Google**, включите переключатель **Enable**, укажите свой email поддержки и сохраните.
3. Перейдите на вкладку **Settings -> Authorized domains** и добавьте домен вашего сайта:
   - `dndcutter.github.io`
   - (`localhost` уже разрешён по умолчанию для локальной проверки `npx quartz build --serve`).

## 3. Включение Realtime Database

1. В левом меню откройте **Build -> Realtime Database -> Create Database**.
2. Выберите ближайший регион (например, **Belgium (`europe-west1`)**) и стартуйте в **Locked mode**.
3. Скопируйте URL базы (вида `https://<project-id>-default-rtdb.europe-west1.firebasedatabase.app`).
4. Откройте вкладку **Rules** и вставьте правила (из шаблона `firebase.database.rules.json` или сгенерированные локально):
   - Чтобы не редактировать JSON вручную и не засветить реальные email в git, создайте локальный (игнорируемый `.gitignore`) файл `firebase.participants.local.json`:
     ```json
     {
       "master": "master@example.com",
       "players": ["player1@example.com", "player2@example.com"]
     }
     ```
   - Запустите `node scripts/generate-firebase-rules.mjs` — скрипт создаст `firebase.database.rules.local.json` с экранированными регулярками и строгой `.validate`-схемой. (Проверить шаблон без локального файла можно через `node scripts/generate-firebase-rules.mjs --example`.)
   - Вставьте содержимое `firebase.database.rules.local.json` в **Firebase Console → Realtime Database → Rules** и нажмите **Publish**.

   В правилах уже настроено:
   - личные папки игроков (`notes/personal/<uid>`) доступны владельцу (чтение и запись) и мастеру (чтение и редактирование);
   - список игроков (`notes/players`), ники (`notes/nicknames`), метрики хранения и трафика (`notes/storage`, `notes/traffic`) защищены строгими `.validate`-правилами и проверкой email с флагом `i` (без учёта регистра);
   - не-мастер не может удалить непустую общую заметку (`notes/shared/<noteId>`);
   - белый список почт и почта мастера хранятся только локально и в консоли Firebase (не попадают в репозиторий).

## 4. Подключение ключей к сайту

Откройте `local-plugins/collab-notes/firebase-config.ts` и вставьте ваши значения из шага 1 и `databaseURL` из шага 3:

```ts
export const firebaseConfig: FirebaseClientConfig = {
  apiKey: "...",
  authDomain: "...",
  databaseURL: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "...",
}
```

## 5. Защита Browser API key в Google Cloud (рекомендуется)

Значения `firebaseConfig` являются публичными идентификаторами веб-приложения и видны в клиентском бандле браузера, а доступ к базе защищён серверными **Realtime Database Rules** и токеном Google-авторизации. Чтобы дополнительно запретить использование вашего `apiKey` для лишних API (например, Gemini/Cloud SQL) или со сторонних сайтов:

1. Откройте **Google Cloud Console → APIs & Services → Credentials** в нужном проекте Firebase (не в стороннем проекте) и выберите **Browser key (auto created by Firebase)**.
2. В разделе **API restrictions** выберите **Restrict key** и оставьте только необходимые для Auth/SDK API:
   - `Identity Toolkit API`
   - `Token Service API`
   - `Firebase Installations API`
3. В разделе **Application restrictions** выберите **Websites** и добавьте по одной строке (порт без `*`, т.к. wildcard в порту консоль не принимает):
   - `https://dndcutter.github.io/*`
   - `https://<project-id>.firebaseapp.com/*` *(нужно для всплывающего окна входа Google через `authDomain`)*
   - `https://<project-id>.web.app/*`
   - `http://localhost/*` *(для локальной проверки)*
   - `http://localhost:8080/*` *(порт `npx quartz build --serve`)*
4. Сохраните изменения (применяются до 5 минут) и проверьте вход через Google на сайте.
   > **Примечание:** некоторые браузеры и блокировщики рекламы вырезают заголовок `Referer` у всплывающего окна входа Google (`auth/requests-from-referer-<empty>-are-blocked`). Если такая ошибка появится, переключите **Application restrictions** обратно в **None**, оставив **API restrictions** и **Realtime Database Rules**.

## 6. Изменение списка общих заметок

Список предопределённых разделов общих заметок настраивается в `local-plugins/collab-notes/notes-config.ts` (`SHARED_NOTES`).

После правок сделайте коммит и пуш в ветку `v5` — GitHub Actions автоматически пересоберёт и опубликует сайт.
