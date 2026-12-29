import { create } from 'zustand'
import type { Note, Task, UpdateNoteRequest } from '@/types'
import * as api from '@/services/api'

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

let activeNoteRequestVersion = 0

interface NoteState {
  notes: Note[]
  activeNote: Note | null
  linkedTasks: Task[]
  loading: boolean
  saveStatus: SaveStatus
  lastSaveConflict: boolean
  error: string | null
  includeArchived: boolean
  loadNotes: (options?: { includeArchived?: boolean; query?: string }) => Promise<Note[]>
  setActiveNote: (note: Note) => void
  createNote: (data?: { title?: string; contentHtml?: string; tags?: string[]; linkedTaskIds?: string[] }) => Promise<Note>
  updateActiveNote: (data: UpdateNoteRequest) => Promise<Note | null>
  archiveActiveNote: () => Promise<void>
  unarchiveActiveNote: () => Promise<void>
  loadLinkedTasks: (noteId: string) => Promise<Task[]>
}

export const useNoteStore = create<NoteState>((set, get) => ({
  notes: [],
  activeNote: null,
  linkedTasks: [],
  loading: false,
  saveStatus: 'idle',
  lastSaveConflict: false,
  error: null,
  includeArchived: false,

  loadNotes: async (options) => {
    const includeArchived = options?.includeArchived ?? get().includeArchived
    set({ loading: true, error: null, includeArchived })
    try {
      const notes = await api.fetchNotes({ includeArchived, query: options?.query, limit: 300 })
      set({ notes, loading: false, includeArchived })
      return notes
    } catch (error: any) {
      set({ error: error?.message || 'Failed to load notes', loading: false })
      return []
    }
  },

  setActiveNote: (note) => {
    activeNoteRequestVersion += 1
    set({ activeNote: note, linkedTasks: [], saveStatus: 'idle', lastSaveConflict: false, error: null })
    void get().loadLinkedTasks(note.id).catch(() => {}) // HTTP errors are reported by the API client.
  },

  createNote: async (data) => {
    const note = await api.createNote({
      title: data?.title ?? '',
      contentHtml: data?.contentHtml || '<p></p>',
      tags: data?.tags || [],
      linkedTaskIds: data?.linkedTaskIds || [],
    })
    set((state) => ({ notes: [note, ...state.notes] }))
    return note
  },

  updateActiveNote: async (data) => {
    const active = get().activeNote
    if (!active) return null
    const requestVersion = activeNoteRequestVersion
    set({ saveStatus: 'saving', lastSaveConflict: false })
    try {
      const note = await api.updateNote(active.id, {
        ...data,
        expectedRevision: data.expectedRevision ?? active.revision,
      })
      if (requestVersion !== activeNoteRequestVersion) return note
      if (!note) {
        set({ saveStatus: 'error', lastSaveConflict: false })
        return null
      }
      set((state) => ({
        activeNote: note,
        notes: state.notes.map((item) => item.id === note.id ? note : item),
        saveStatus: 'saved',
      }))
      await get().loadLinkedTasks(note.id)
      return note
    } catch (error: any) {
      if (requestVersion !== activeNoteRequestVersion) return null
      set({
        saveStatus: 'error',
        lastSaveConflict: error?.response?.status === 409 || error?.code === 'NOTE_REVISION_CONFLICT',
        error: error?.message || 'Failed to save note',
      })
      return null
    }
  },

  archiveActiveNote: async () => {
    const active = get().activeNote
    if (!active) return
    const requestVersion = activeNoteRequestVersion
    const note = await api.archiveNote(active.id)
    set((state) => ({
      activeNote: requestVersion === activeNoteRequestVersion ? note : state.activeNote,
      notes: state.notes.filter((item) => item.id !== active.id),
    }))
  },

  unarchiveActiveNote: async () => {
    const active = get().activeNote
    if (!active) return
    const requestVersion = activeNoteRequestVersion
    const note = await api.unarchiveNote(active.id)
    if (note) set((state) => ({
      activeNote: requestVersion === activeNoteRequestVersion ? note : state.activeNote,
      notes: [note, ...state.notes.filter((item) => item.id !== note.id)],
    }))
  },

  loadLinkedTasks: async (noteId) => {
    const requestVersion = activeNoteRequestVersion
    const linkedTasks = await api.fetchNoteTasks(noteId)
    if (requestVersion === activeNoteRequestVersion && get().activeNote?.id === noteId) set({ linkedTasks })
    return linkedTasks
  },
}))
