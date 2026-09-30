import type { MarkerType, TimelineMarker } from '@lens/schemas'
import { create } from 'zustand'
import { markersApi } from '../lib/study-api'
import { player } from './player'
import { useSessionStore } from './session'

interface MarkersState {
  markers: TimelineMarker[]
  /** Short confirmation shown after a marker is created (e.g. by voice). */
  lastCreated: TimelineMarker | null
  load: (videoId: string) => Promise<void>
  /** Marks the current moment (or `timestampMs`). Title is derived server-side when omitted. */
  mark: (type: MarkerType, fields?: { title?: string; content?: string; timestampMs?: number }) => Promise<TimelineMarker | null>
  add: (marker: TimelineMarker) => void
  remove: (id: string) => Promise<void>
  clear: () => void
}

export const useMarkersStore = create<MarkersState>((set, get) => ({
  markers: [],
  lastCreated: null,
  load: async (videoId) => {
    const markers = await markersApi.list(videoId).catch(() => [])
    set({ markers })
  },
  mark: async (type, fields = {}) => {
    const session = useSessionStore.getState().session
    if (!session) return null
    const timestampMs = fields.timestampMs ?? player()?.getPositionMs() ?? 0
    const marker = await markersApi.create(session.id, {
      type,
      timestampMs,
      ...(fields.title ? { title: fields.title } : {}),
      ...(fields.content ? { content: fields.content } : {}),
    })
    get().add(marker)
    set({ lastCreated: marker })
    return marker
  },
  add: (marker) =>
    set((state) => ({
      markers: [...state.markers.filter((m) => m.id !== marker.id), marker].sort((a, b) => a.timestampMs - b.timestampMs),
    })),
  remove: async (id) => {
    await markersApi.remove(id)
    set((state) => ({ markers: state.markers.filter((m) => m.id !== id) }))
  },
  clear: () => set({ markers: [], lastCreated: null }),
}))
