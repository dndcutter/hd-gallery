import type { Editor } from "@tiptap/core"
import type * as Y from "yjs"
import type { CharacterSheetController } from "./character-sheet"
import type { ExcalidrawBoardController } from "./excalidraw-board"
import type { FirebaseYjsProvider } from "./firebase-yjs"

export type NotesMode = "shared" | "personal"
export type NoteKind = "doc" | "canvas" | "sheet"
export type NotesTheme = "light" | "dark"

export const CHARACTER_PROFILE_NOTE_ID = "character-profile"

export interface PersonalNoteMeta {
  id: string
  title: string
  kind: NoteKind
  order?: number
  createdAt: number
  updatedAt: number
}

export interface SiteLinkTarget {
  label: string
  sublabel: string
  href: string
  searchText: string
}

export interface PlayerProfile {
  uid: string
  displayName: string
  email: string
  photoURL?: string
  updatedAt: number
}

export interface ActiveSession {
  editor: Editor | null
  board: ExcalidrawBoardController | null
  sheet: CharacterSheetController | null
  provider: FirebaseYjsProvider | null
  ydoc: Y.Doc | null
  noteId: string | null
  ownerUid: string | null
  kind: NoteKind | null
}

export interface SessionMountConfig {
  noteId: string
  ownerUid: string
  rtdbDocPath: string
  title: string
  placeholder: string
  kind: NoteKind
  editableTitle: boolean
  readOnly: boolean
  enableAwareness: boolean
  onRename?: (nextTitle: string) => Promise<void>
  onDelete?: () => Promise<void>
}

export interface StorageSummary {
  totalBytes: number
  sharedBytes: number
  personalBytes: number
  docCount: number
  monthlyTrafficBytes: number
  trafficMonth: string
  fetchedAt: number
}
