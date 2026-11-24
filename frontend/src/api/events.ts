import { request } from './client'
import type { EventCreate, EventOccurrence, EventResponse, EventUpdate } from '../types'

export const createEvent = (data: EventCreate) =>
  request<EventResponse>('/events', {
    method: 'POST',
    body: JSON.stringify(data),
  })

/** All occurrences starting within [from, to) — recurring events materialised. */
export const listEventOccurrences = (from: string, to: string) =>
  request<EventOccurrence[]>(
    `/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  )

export const getEvent = (id: number) => request<EventResponse>(`/events/${id}`)

export const updateEvent = (id: number, data: EventUpdate) =>
  request<EventResponse>(`/events/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })

export const deleteEvent = (id: number) =>
  request<void>(`/events/${id}`, { method: 'DELETE' })

export const restoreEvent = (id: number) =>
  request<EventResponse>(`/events/${id}/restore`, { method: 'POST' })

/** Soft-deleted events (trash view), newest deletion first. */
export const listDeletedEvents = () => request<EventResponse[]>('/events/trash')
