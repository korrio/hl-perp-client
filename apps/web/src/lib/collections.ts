import { electricCollectionOptions } from '@tanstack/electric-db-collection'
import { createCollection } from '@tanstack/react-db'
import { z } from 'zod'
import { API_BASE_URL, api } from './api'

// =============================================================================
// Schemas (Aligned with Postgres + ElectricSQL tables)
// =============================================================================

export const monitorSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['price', 'http']),
  target: z.string(),
  condition: z.enum(['above', 'below', 'status_ok']),
  threshold: z.number(),
  status: z.enum(['healthy', 'alerting', 'degraded', 'paused']),
  last_value: z.number().nullable(),
  latency_ms: z.number().nullable(),
  enabled: z.boolean(),
  last_checked_at: z.string().nullable(),
  created_at: z.string(),
})

export type Monitor = z.infer<typeof monitorSchema>

export const incidentSchema = z.object({
  id: z.string(),
  monitor_id: z.string().nullable(),
  title: z.string(),
  summary: z.string(),
  severity: z.enum(['critical', 'high', 'medium']),
  status: z.enum(['open', 'investigating', 'mitigated', 'resolved']),
  symbol: z.string().nullable(),
  trigger_value: z.number().nullable(),
  assignee: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type Incident = z.infer<typeof incidentSchema>

export const strategySchema = z.object({
  id: z.string(),
  incident_id: z.string().nullable(),
  title: z.string(),
  symbol: z.string(),
  bias: z.enum(['LONG', 'SHORT', 'HEDGE']),
  entry_price: z.number(),
  target_price: z.number(),
  stop_loss: z.number(),
  thesis: z.string(),
  status: z.enum(['draft', 'active', 'executed', 'invalidated']),
  votes: z.number(),
  author: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type Strategy = z.infer<typeof strategySchema>

export const warRoomNoteSchema = z.object({
  id: z.string(),
  incident_id: z.string(),
  author: z.string(),
  author_color: z.string(),
  kind: z.enum(['update', 'action', 'postmortem']),
  content: z.string(),
  created_at: z.string(),
})

export type WarRoomNote = z.infer<typeof warRoomNoteSchema>

const shapeUrl = (table: string) => `${API_BASE_URL}/api/shapes/${table}`

// =============================================================================
// 1. Monitors Collection (ElectricSQL -> TanStack DB + Eden Optimistic Writes)
// =============================================================================

export const monitorsCollection = createCollection(
  electricCollectionOptions({
    id: 'monitors',
    schema: monitorSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('monitors'),
    },
    onInsert: async ({ transaction, collection }) => {
      const m = transaction.mutations[0].modified
      const { data, error } = await api.api.monitors.post({
        id: m.id,
        name: m.name,
        kind: m.kind,
        target: m.target,
        condition: m.condition,
        threshold: m.threshold,
        enabled: m.enabled,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to create monitor')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onUpdate: async ({ transaction, collection }) => {
      const { original, changes } = transaction.mutations[0]
      const { data, error } = await api.api.monitors({ id: original.id }).patch({
        name: changes.name,
        threshold: changes.threshold,
        condition: changes.condition,
        enabled: changes.enabled,
        status: changes.status,
      })
      if (error || !data || !('txid' in data) || typeof data.txid !== 'number') {
        throw new Error('Failed to update monitor')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.monitors({ id: original.id }).delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete monitor')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)

// =============================================================================
// 2. Incidents Collection
// =============================================================================

export const incidentsCollection = createCollection(
  electricCollectionOptions({
    id: 'incidents',
    schema: incidentSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('incidents'),
    },
    onInsert: async ({ transaction, collection }) => {
      const inc = transaction.mutations[0].modified
      const { data, error } = await api.api.incidents.post({
        id: inc.id,
        monitor_id: inc.monitor_id,
        title: inc.title,
        summary: inc.summary,
        severity: inc.severity,
        status: inc.status,
        symbol: inc.symbol,
        trigger_value: inc.trigger_value,
        assignee: inc.assignee,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to create incident')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onUpdate: async ({ transaction, collection }) => {
      const { original, changes } = transaction.mutations[0]
      const { data, error } = await api.api.incidents({ id: original.id }).patch({
        title: changes.title,
        summary: changes.summary,
        severity: changes.severity,
        status: changes.status,
        assignee: changes.assignee,
      })
      if (error || !data || !('txid' in data) || typeof data.txid !== 'number') {
        throw new Error('Failed to update incident')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.incidents({ id: original.id }).delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete incident')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)

// =============================================================================
// 3. Strategies Collection (Collaborative Trading Plans / Whiteboard Cards)
// =============================================================================

export const strategiesCollection = createCollection(
  electricCollectionOptions({
    id: 'strategies',
    schema: strategySchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('strategies'),
    },
    onInsert: async ({ transaction, collection }) => {
      const s = transaction.mutations[0].modified
      const { data, error } = await api.api.strategies.post({
        id: s.id,
        incident_id: s.incident_id,
        title: s.title,
        symbol: s.symbol,
        bias: s.bias,
        entry_price: s.entry_price,
        target_price: s.target_price,
        stop_loss: s.stop_loss,
        thesis: s.thesis,
        status: s.status,
        votes: s.votes,
        author: s.author,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to create strategy')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onUpdate: async ({ transaction, collection }) => {
      const { original, changes } = transaction.mutations[0]
      const { data, error } = await api.api.strategies({ id: original.id }).patch({
        title: changes.title,
        bias: changes.bias,
        entry_price: changes.entry_price,
        target_price: changes.target_price,
        stop_loss: changes.stop_loss,
        thesis: changes.thesis,
        status: changes.status,
        votes: changes.votes,
      })
      if (error || !data || !('txid' in data) || typeof data.txid !== 'number') {
        throw new Error('Failed to update strategy')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.strategies({ id: original.id }).delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete strategy')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)

// =============================================================================
// 4. War Room Notes Collection (Collaborative Incident Post-Mortem Timeline)
// =============================================================================

export const notesCollection = createCollection(
  electricCollectionOptions({
    id: 'war_room_notes',
    schema: warRoomNoteSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('war_room_notes'),
    },
    onInsert: async ({ transaction, collection }) => {
      const n = transaction.mutations[0].modified
      const { data, error } = await api.api.notes.post({
        id: n.id,
        incident_id: n.incident_id,
        author: n.author,
        author_color: n.author_color,
        kind: n.kind,
        content: n.content,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to add note')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.notes({ id: original.id }).delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete note')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)
