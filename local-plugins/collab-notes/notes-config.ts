export interface SharedNoteDefinition {
  id: string
  title: string
  subtitle: string
  placeholder: string
  kind?: "doc" | "canvas"
}

/**
 * Преобразует email в безопасный ключ для Firebase Realtime Database (без '.', '#', '$', '[', ']', '/').
 * Используется для приватной таблицы ников `notes/nicknames` внутри самой базы Firebase,
 * чтобы не хранить почты участников в открытом коде и репозитории.
 */
export function emailToRtdbKey(email?: string | null): string {
  return (email || "").trim().toLowerCase().replace(/\./g, ",")
}

export function rtdbKeyToEmail(key: string): string {
  return key.replace(/,/g, ".")
}

export const SPARK_STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024
export const SPARK_TRAFFIC_LIMIT_BYTES = 10 * 1024 * 1024 * 1024

export function docPathToStorageKey(docPath: string): string {
  return docPath.replace(/^notes\//, "").replace(/[^a-zA-Z0-9_-]/g, "__")
}

export function getCurrentTrafficMonthKey(date = new Date()): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, "0")
  return `${year}-${month}`
}

/**
 * Предопределённый список общих заметок и канвас-досок партии.
 * В этих заметках работает одновременное редактирование с курсорами (Yjs).
 * Чтобы добавить или переименовать вкладку, отредактируйте этот массив.
 */
export const SHARED_NOTES: SharedNoteDefinition[] = [
  {
    id: "session-journal",
    title: "Журнал сессий",
    subtitle: "Хроника событий, даты, ключевые сцены",
    placeholder: "Записывайте события текущей сессии, важные диалоги и решения партии...",
    kind: "doc",
  },
  {
    id: "quests-clues",
    title: "Зацепки и тайны",
    subtitle: "Нити расследования, вопросы, догадки",
    placeholder: "Фиксируйте загадки поместья, найденные улики и версии...",
    kind: "doc",
  },
  {
    id: "party-loot",
    title: "Инвентарь и ресурсы",
    subtitle: "Общие предметы, золото, договоры",
    placeholder: "Учитывайте общий лут, зелья, золото и у кого что находится...",
    kind: "doc",
  },
  {
    id: "npc-notes",
    title: "Заметки по NPC",
    subtitle: "Встречи, мотивы, отношения",
    placeholder: "Кто есть кто в поместье, обещания, подозрения...",
    kind: "doc",
  },
  {
    id: "investigation-board",
    title: "Доска связей",
    subtitle: "Интерактивная доска Excalidraw",
    placeholder: "",
    kind: "canvas",
  },
]
