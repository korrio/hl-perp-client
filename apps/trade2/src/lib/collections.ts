import { electricCollectionOptions } from '@tanstack/electric-db-collection'
import { createCollection } from '@tanstack/react-db'
import { z } from 'zod'
import { API_BASE_URL, api } from './api'

// =============================================================================
// Schemas (Aligned with Postgres + ElectricSQL tables in infra/hl-schema.sql)
// =============================================================================

export const hlTripSchema = z.object({
  id: z.string(),
  network: z.enum(['testnet', 'mainnet']),
  user_address: z.string(),
  coin: z.string(),
  is_long: z.boolean(),
  t0: z.union([z.number(), z.bigint(), z.string()]),
  t1: z.union([z.number(), z.bigint(), z.string()]),
  max_sz: z.number(),
  entry_px: z.number(),
  exit_px: z.number(),
  gross_pnl: z.number(),
  fee: z.number(),
  funding: z.number(),
  net_pnl: z.number(),
  fills_count: z.number(),
  created_at: z.string(),
})

export type HlTrip = z.infer<typeof hlTripSchema>

export const hlJournalSchema = z.object({
  id: z.string(),
  network: z.enum(['testnet', 'mainnet']),
  user_address: z.string(),
  coin: z.string(),
  target_kind: z.enum(['position', 'trip', 'plan']),
  target_key: z.string(),
  tag: z.string(),
  mood: z.enum(['calm', 'confident', 'anxious', 'tilted']),
  thesis: z.string(),
  postmortem: z.string(),
  rating: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type HlJournalEntry = z.infer<typeof hlJournalSchema>

export const hlAlertRuleSchema = z.object({
  id: z.string(),
  network: z.enum(['testnet', 'mainnet']),
  user_address: z.string(),
  coin: z.string(),
  rule_type: z.enum([
    'price_above',
    'price_below',
    'liq_dist_pct',
    'missing_sl',
    'funding_apr',
  ]),
  threshold: z.number(),
  enabled: z.boolean(),
  status: z.enum(['armed', 'triggered', 'paused']),
  last_message: z.string(),
  triggered_at: z.string().nullable(),
  created_at: z.string(),
})

export type HlAlertRule = z.infer<typeof hlAlertRuleSchema>

const shapeUrl = (table: string) => `${API_BASE_URL}/api/shapes/${table}`

// =============================================================================
// 1. Trade Trips Collection (Synced from Hyperliquid fills -> Postgres -> Electric)
// =============================================================================

export const hlTripsCollection = createCollection(
  electricCollectionOptions({
    id: 'hl_trade_trips',
    schema: hlTripSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('hl_trade_trips'),
    },
  })
)

// =============================================================================
// 2. HyperTradeJournal Entries Collection (Optimistic Eden + ElectricSQL txid)
// =============================================================================

export const hlJournalCollection = createCollection(
  electricCollectionOptions({
    id: 'hl_journal_entries',
    schema: hlJournalSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('hl_journal_entries'),
    },
    onInsert: async ({ transaction, collection }) => {
      const entry = transaction.mutations[0].modified
      const { data, error } = await api.api.hl.journal.post({
        id: entry.id,
        network: entry.network,
        user_address: entry.user_address,
        coin: entry.coin,
        target_kind: entry.target_kind,
        target_key: entry.target_key,
        tag: entry.tag,
        mood: entry.mood,
        thesis: entry.thesis,
        postmortem: entry.postmortem,
        rating: entry.rating,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to create journal entry')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onUpdate: async ({ transaction, collection }) => {
      const { original, changes } = transaction.mutations[0]
      const { data, error } = await api.api.hl
        .journal({ id: original.id })
        .patch({
          tag: changes.tag,
          mood: changes.mood,
          thesis: changes.thesis,
          postmortem: changes.postmortem,
          rating: changes.rating,
        })
      if (error || !data || !('txid' in data) || typeof data.txid !== 'number') {
        throw new Error('Failed to update journal entry')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.hl
        .journal({ id: original.id })
        .delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete journal entry')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)

// =============================================================================
// 3. 24/7 Watchdog Guard Rules Collection
// =============================================================================

export const hlAlertsCollection = createCollection(
  electricCollectionOptions({
    id: 'hl_alert_rules',
    schema: hlAlertRuleSchema,
    getKey: (item) => item.id,
    shapeOptions: {
      url: shapeUrl('hl_alert_rules'),
    },
    onInsert: async ({ transaction, collection }) => {
      const r = transaction.mutations[0].modified
      const { data, error } = await api.api.hl.alerts.post({
        id: r.id,
        network: r.network,
        user_address: r.user_address,
        coin: r.coin,
        rule_type: r.rule_type,
        threshold: r.threshold,
        enabled: r.enabled,
        last_message: r.last_message,
      })
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to create alert rule')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onUpdate: async ({ transaction, collection }) => {
      const { original, changes } = transaction.mutations[0]
      const { data, error } = await api.api.hl
        .alerts({ id: original.id })
        .patch({
          threshold: changes.threshold,
          enabled: changes.enabled,
          status: changes.status,
        })
      if (error || !data || !('txid' in data) || typeof data.txid !== 'number') {
        throw new Error('Failed to update alert rule')
      }
      await collection.utils.awaitTxId(data.txid)
    },
    onDelete: async ({ transaction, collection }) => {
      const { original } = transaction.mutations[0]
      const { data, error } = await api.api.hl
        .alerts({ id: original.id })
        .delete()
      if (error || !data || typeof data.txid !== 'number') {
        throw new Error('Failed to delete alert rule')
      }
      await collection.utils.awaitTxId(data.txid)
    },
  })
)
