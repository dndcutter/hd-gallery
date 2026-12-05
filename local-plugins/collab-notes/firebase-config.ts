export interface FirebaseClientConfig {
  apiKey: string
  authDomain: string
  databaseURL: string
  projectId: string
  storageBucket?: string
  messagingSenderId?: string
  appId: string
}

/**
 * Конфигурация клиентского Firebase SDK.
 * Заполните значения из Firebase Console -> Project Settings -> Your apps (Web app)
 * и Realtime Database URL (например, https://<project-id>-default-rtdb.europe-west1.firebasedatabase.app).
 *
 * Примечание: в Firebase web-приложениях эти поля не являются секретом;
 * доступ к данным защищается на сервере через Firebase Authentication и Realtime Database Rules.
 */
export const firebaseConfig: FirebaseClientConfig = {
  apiKey: "AIzaSyAOfFMYvfC4nOGstp07PZFAXgxIwv36pKU",
  authDomain: "hd-gallery-2f896.firebaseapp.com",
  databaseURL: "https://hd-gallery-2f896-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "hd-gallery-2f896",
  storageBucket: "hd-gallery-2f896.firebasestorage.app",
  messagingSenderId: "689339059485",
  appId: "1:689339059485:web:64cb5cb34e7e98f1ba65f4",
}

export function isFirebaseConfigured(cfg: FirebaseClientConfig = firebaseConfig): boolean {
  return Boolean(
    cfg.apiKey &&
      !cfg.apiKey.startsWith("YOUR_") &&
      cfg.projectId &&
      !cfg.projectId.startsWith("YOUR_") &&
      cfg.databaseURL &&
      !cfg.databaseURL.includes("YOUR_PROJECT_ID"),
  )
}
