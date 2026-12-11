import { Elysia, t } from 'elysia'
import { withTxid } from '../db'
import { type HlNetwork, hlInfo, hlStreamService } from '../services/hl-stream'

interface RawFill {
  coin: string
  px: string
  sz: string
  side: string
  time: number
  startPosition: string
  closedPnl?: string
  fee?: string
  tid?: number
}

interface RawFunding {
  time: number
  delta?: {
    type?: string
    coin?: string
    usdc?: string
  }
}

interface FoldedTrip {
  id: string
  network: HlNetwork
  user_address: string
  coin: string
  is_long: boolean
  t0: number
  t1: number
  max_sz: number
  entry_px: number
  exit_px: number
  gross_pnl: number
  fee: number
  funding: number
  net_pnl: number
  fills_count: number
}

/**
 * Exact server-side port of `buildTrips()` from hltrade2/js/app.js:1042
 * Folds raw Hyperliquid fills + funding into round-trip trades persisted in Postgres.
 */
function foldHyperliquidTrips(
  network: HlNetwork,
  userAddress: string,
  fills: RawFill[],
  funding: RawFunding[]
): FoldedTrip[] {
  const byCoin: Record<string, RawFill[]> = {}
  for (const f of fills) {
    if (!f.coin || /^@|\//.test(f.coin)) continue
    ;(byCoin[f.coin] ??= []).push(f)
  }

  interface WorkingTrip {
    coin: string
    isLong: boolean
    t0: number
    t1: number | null
    inSz: number
    inNtl: number
    outSz: number
    outNtl: number
    pnl: number
    fee: number
    fund: number
    fills: number
    maxSz: number
  }

  const working: WorkingTrip[] = []

  for (const coin of Object.keys(byCoin)) {
    const fs = byCoin[coin].sort((a, b) => a.time - b.time || (a.tid ?? 0) - (b.tid ?? 0))
    let cur: WorkingTrip | null = null

    const start = (f: RawFill, isLong: boolean): WorkingTrip => ({
      coin,
      isLong,
      t0: f.time,
      t1: null,
      inSz: 0,
      inNtl: 0,
      outSz: 0,
      outNtl: 0,
      pnl: 0,
      fee: 0,
      fund: 0,
      fills: 0,
      maxSz: 0,
    })

    for (const f of fs) {
      const sz = Number(f.sz)
      const px = Number(f.px)
      const sp = Number(f.startPosition)
      if (!Number.isFinite(sz) || !Number.isFinite(px) || !Number.isFinite(sp)) continue

      const d = f.side === 'B' ? sz : -sz
      const after = sp + d
      const fee = Number(f.fee) || 0
      const pnl = Number(f.closedPnl) || 0

      if (!cur) {
        if (Math.abs(sp) > 1e-12) continue
        cur = start(f, d > 0)
      }

      const flips =
        Math.abs(after) > 1e-12 &&
        Math.sign(after) !== Math.sign(sp) &&
        Math.abs(sp) > 1e-12

      const closeSz =
        Math.abs(sp) < 1e-12
          ? 0
          : Math.min(sz, flips ? Math.abs(sp) : Math.abs(after) < Math.abs(sp) ? sz : 0)
      const openSz = sz - closeSz
      const share = sz ? closeSz / sz : 0

      cur.fills++
      if (closeSz) {
        cur.outSz += closeSz
        cur.outNtl += closeSz * px
        cur.pnl += pnl
        cur.fee += fee * (flips ? share : 1)
      }
      if (openSz && !flips) {
        cur.inSz += openSz
        cur.inNtl += openSz * px
        if (!closeSz) cur.fee += fee
      }
      cur.maxSz = Math.max(cur.maxSz, Math.abs(after))

      if (Math.abs(after) < 1e-12 || flips) {
        cur.t1 = f.time
        working.push(cur)
        cur = null
        if (flips) {
          cur = start(f, after > 0)
          cur.inSz = openSz
          cur.inNtl = openSz * px
          cur.fee = fee * (1 - share)
          cur.maxSz = Math.abs(after)
          cur.fills = 1
        }
      }
    }
  }

  for (const fu of funding) {
    const d = fu.delta
    if (!d?.coin) continue
    const match = working.find(
      (x) => x.coin === d.coin && fu.time >= x.t0 && x.t1 !== null && fu.time <= x.t1
    )
    if (match) match.fund += Number(d.usdc) || 0
  }

  return working
    .filter((w): w is WorkingTrip & { t1: number } => w.t1 !== null)
    .map((w) => {
      const entryPx = w.inSz > 0 ? w.inNtl / w.inSz : 0
      const exitPx = w.outSz > 0 ? w.outNtl / w.outSz : 0
      const net = w.pnl - w.fee + w.fund
      return {
        id: `${network}:${userAddress}:${w.coin}:${w.t1}`,
        network,
        user_address: userAddress,
        coin: w.coin,
        is_long: w.isLong,
        t0: w.t0,
        t1: w.t1,
        max_sz: w.maxSz,
        entry_px: Number(entryPx.toFixed(4)),
        exit_px: Number(exitPx.toFixed(4)),
        gross_pnl: Number(w.pnl.toFixed(6)),
        fee: Number(w.fee.toFixed(6)),
        funding: Number(w.fund.toFixed(6)),
        net_pnl: Number(net.toFixed(6)),
        fills_count: w.fills,
      }
    })
}

const NetworkSchema = t.Union([t.Literal('testnet'), t.Literal('mainnet')])

export const hlRoutes = new Elysia({ name: 'hl-routes' })
  // ---------------------------------------------------------------------------
  // Read-Only Hyperliquid Multiplexed Endpoints (Consumed via TanStack Query + Eden)
  // Zero Private Keys: only public network + public main address
  // ---------------------------------------------------------------------------
  .get(
    '/api/hl/meta',
    async ({ query }) => {
      const network = (query.network === 'mainnet' ? 'mainnet' : 'testnet') as HlNetwork
      return hlStreamService.getMetaSnapshot(network)
    },
    {
      query: t.Object({
        network: t.Optional(NetworkSchema),
      }),
    }
  )

  .get(
    '/api/hl/account',
    async ({ query, set }) => {
      const network = (query.network === 'mainnet' ? 'mainnet' : 'testnet') as HlNetwork
      const user = query.user.trim()
      if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
        set.status = 400
        return { error: 'Invalid Ethereum address' }
      }

      const [state, orders, portfolio, extraAgents] = await Promise.all([
        hlInfo<Record<string, unknown>>(network, { type: 'clearinghouseState', user }),
        hlInfo<Record<string, unknown>[]>(network, { type: 'frontendOpenOrders', user }),
        hlInfo<unknown[]>(network, { type: 'portfolio', user }).catch(() => []),
        hlInfo<Record<string, unknown>[]>(network, { type: 'extraAgents', user }).catch(
          () => []
        ),
      ])

      return {
        network,
        user,
        state,
        orders: Array.isArray(orders) ? orders : [],
        portfolio: Array.isArray(portfolio) ? portfolio : [],
        extraAgents: Array.isArray(extraAgents) ? extraAgents : [],
        fetchedAt: Date.now(),
      }
    },
    {
      query: t.Object({
        network: t.Optional(NetworkSchema),
        user: t.String(),
      }),
    }
  )

  .get(
    '/api/hl/portfolio-details',
    async ({ query, set }) => {
      const network = (query.network === 'mainnet' ? 'mainnet' : 'testnet') as HlNetwork
      const user = query.user.trim()
      if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
        set.status = 400
        return { error: 'Invalid Ethereum address' }
      }

      const [portfolio, spot, vaults, stake, mode, ledger] = await Promise.all([
        hlInfo<unknown[]>(network, { type: 'portfolio', user }),
        hlInfo<Record<string, unknown>>(network, { type: 'spotClearinghouseState', user }),
        hlInfo<Record<string, unknown>[]>(network, { type: 'userVaultEquities', user }).catch(
          () => []
        ),
        hlInfo<Record<string, unknown> | null>(network, {
          type: 'delegatorSummary',
          user,
        }).catch(() => null),
        hlInfo<string | null>(network, { type: 'userAbstraction', user }).catch(() => null),
        hlInfo<Record<string, unknown>[]>(network, {
          type: 'userNonFundingLedgerUpdates',
          user,
          startTime: 0,
        }).catch(() => []),
      ])

      return {
        network,
        user,
        portfolio,
        spot,
        vaults,
        stake,
        mode,
        ledger,
        fetchedAt: Date.now(),
      }
    },
    {
      query: t.Object({
        network: t.Optional(NetworkSchema),
        user: t.String(),
      }),
    }
  )

  // ---------------------------------------------------------------------------
  // Sync Hyperliquid Fills -> Postgres `hl_trade_trips` -> ElectricSQL -> TanStack DB
  // ---------------------------------------------------------------------------
  .post(
    '/api/hl/trips/sync',
    async ({ body, set }) => {
      const network = body.network
      const user = body.user.trim().toLowerCase()
      if (!/^0x[0-9a-fA-F]{40}$/.test(user)) {
        set.status = 400
        return { error: 'Invalid Ethereum address' }
      }

      const days = Math.min(365, Math.max(1, body.days ?? 30))
      const startTime = Date.now() - days * 86_400_000

      const [fills, funding] = await Promise.all([
        hlInfo<RawFill[]>(network, {
          type: 'userFillsByTime',
          user,
          startTime,
          aggregateByTime: true,
        }),
        hlInfo<RawFunding[]>(network, {
          type: 'userFunding',
          user,
          startTime,
        }),
      ])

      const trips = foldHyperliquidTrips(
        network,
        user,
        Array.isArray(fills) ? fills : [],
        Array.isArray(funding) ? funding : []
      )

      const { txid } = await withTxid(async (tx) => {
        for (const tr of trips) {
          await tx`
            INSERT INTO hl_trade_trips (
              id, network, user_address, coin, is_long, t0, t1, max_sz,
              entry_px, exit_px, gross_pnl, fee, funding, net_pnl, fills_count
            )
            VALUES (
              ${tr.id}, ${tr.network}, ${tr.user_address}, ${tr.coin}, ${tr.is_long},
              ${tr.t0}, ${tr.t1}, ${tr.max_sz}, ${tr.entry_px}, ${tr.exit_px},
              ${tr.gross_pnl}, ${tr.fee}, ${tr.funding}, ${tr.net_pnl}, ${tr.fills_count}
            )
            ON CONFLICT (id) DO UPDATE SET
              max_sz = EXCLUDED.max_sz,
              entry_px = EXCLUDED.entry_px,
              exit_px = EXCLUDED.exit_px,
              gross_pnl = EXCLUDED.gross_pnl,
              fee = EXCLUDED.fee,
              funding = EXCLUDED.funding,
              net_pnl = EXCLUDED.net_pnl,
              fills_count = EXCLUDED.fills_count
          `
        }
        return trips.length
      })

      return {
        syncedCount: trips.length,
        rawFillsCount: Array.isArray(fills) ? fills.length : 0,
        txid,
      }
    },
    {
      body: t.Object({
        network: NetworkSchema,
        user: t.String(),
        days: t.Optional(t.Number()),
      }),
    }
  )

  // ---------------------------------------------------------------------------
  // HyperTradeJournal Entries CRUD (ElectricSQL + TanStack DB optimistic txid)
  // ---------------------------------------------------------------------------
  .post(
    '/api/hl/journal',
    async ({ body }) => {
      const id = body.id ?? `jrn-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO hl_journal_entries (
            id, network, user_address, coin, target_kind, target_key, tag, mood, thesis, postmortem, rating
          )
          VALUES (
            ${id},
            ${body.network},
            ${body.user_address.toLowerCase()},
            ${body.coin.toUpperCase()},
            ${body.target_kind},
            ${body.target_key},
            ${body.tag},
            ${body.mood},
            ${body.thesis},
            ${body.postmortem ?? ''},
            ${body.rating ?? 3}
          )
          RETURNING *
        `
        return row
      })
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        network: NetworkSchema,
        user_address: t.String({ minLength: 1 }),
        coin: t.String({ minLength: 1 }),
        target_kind: t.Union([
          t.Literal('position'),
          t.Literal('trip'),
          t.Literal('plan'),
        ]),
        target_key: t.String({ minLength: 1 }),
        tag: t.String({ minLength: 1 }),
        mood: t.Union([
          t.Literal('calm'),
          t.Literal('confident'),
          t.Literal('anxious'),
          t.Literal('tilted'),
        ]),
        thesis: t.String({ minLength: 1 }),
        postmortem: t.Optional(t.String()),
        rating: t.Optional(t.Number({ minimum: 1, maximum: 5 })),
      }),
    }
  )

  .patch(
    '/api/hl/journal/:id',
    async ({ params, body, set }) => {
      const { data, txid } = await withTxid(async (tx) => {
        const [existing] = await tx`
          SELECT * FROM hl_journal_entries WHERE id = ${params.id}
        `
        if (!existing) return null

        const [row] = await tx`
          UPDATE hl_journal_entries
          SET
            tag = ${body.tag ?? existing.tag},
            mood = ${body.mood ?? existing.mood},
            thesis = ${body.thesis ?? existing.thesis},
            postmortem = ${body.postmortem ?? existing.postmortem},
            rating = ${body.rating ?? existing.rating},
            updated_at = NOW()
          WHERE id = ${params.id}
          RETURNING *
        `
        return row
      })

      if (!data) {
        set.status = 404
        return { error: 'Journal entry not found' }
      }
      return { item: data, txid }
    },
    {
      body: t.Object({
        tag: t.Optional(t.String()),
        mood: t.Optional(
          t.Union([
            t.Literal('calm'),
            t.Literal('confident'),
            t.Literal('anxious'),
            t.Literal('tilted'),
          ])
        ),
        thesis: t.Optional(t.String()),
        postmortem: t.Optional(t.String()),
        rating: t.Optional(t.Number({ minimum: 1, maximum: 5 })),
      }),
    }
  )

  .delete('/api/hl/journal/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM hl_journal_entries WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // 24/7 Hyperliquid Watchdog Alert Rules CRUD
  // ---------------------------------------------------------------------------
  .post(
    '/api/hl/alerts',
    async ({ body }) => {
      const id = body.id ?? `alrt-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO hl_alert_rules (
            id, network, user_address, coin, rule_type, threshold, enabled, status, last_message
          )
          VALUES (
            ${id},
            ${body.network},
            ${body.user_address.toLowerCase()},
            ${body.coin.toUpperCase()},
            ${body.rule_type},
            ${body.threshold},
            ${body.enabled ?? true},
            ${body.enabled === false ? 'paused' : 'armed'},
            ${body.last_message ?? ''}
          )
          RETURNING *
        `
        return row
      })
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        network: NetworkSchema,
        user_address: t.String({ minLength: 1 }),
        coin: t.String({ minLength: 1 }),
        rule_type: t.Union([
          t.Literal('price_above'),
          t.Literal('price_below'),
          t.Literal('liq_dist_pct'),
          t.Literal('missing_sl'),
          t.Literal('funding_apr'),
        ]),
        threshold: t.Number(),
        enabled: t.Optional(t.Boolean()),
        last_message: t.Optional(t.String()),
      }),
    }
  )

  .patch(
    '/api/hl/alerts/:id',
    async ({ params, body, set }) => {
      const { data, txid } = await withTxid(async (tx) => {
        const [existing] = await tx`
          SELECT * FROM hl_alert_rules WHERE id = ${params.id}
        `
        if (!existing) return null

        const nextEnabled = body.enabled ?? existing.enabled
        const nextStatus =
          body.status ?? (nextEnabled ? 'armed' : 'paused')

        const [row] = await tx`
          UPDATE hl_alert_rules
          SET
            threshold = ${body.threshold ?? existing.threshold},
            enabled = ${nextEnabled},
            status = ${nextStatus}
          WHERE id = ${params.id}
          RETURNING *
        `
        return row
      })

      if (!data) {
        set.status = 404
        return { error: 'Alert rule not found' }
      }
      return { item: data, txid }
    },
    {
      body: t.Object({
        threshold: t.Optional(t.Number()),
        enabled: t.Optional(t.Boolean()),
        status: t.Optional(
          t.Union([t.Literal('armed'), t.Literal('triggered'), t.Literal('paused')])
        ),
      }),
    }
  )

  .delete('/api/hl/alerts/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM hl_alert_rules WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // Hyperliquid Real-time Market Multiplexer WebSocket (/ws/hl)
  // ---------------------------------------------------------------------------
  .ws('/ws/hl', {
    async open(ws) {
      ws.subscribe('hl:testnet')
      ws.subscribe('hl:mainnet')
      const [testnetSnap, mainnetSnap] = await Promise.all([
        hlStreamService.getMetaSnapshot('testnet'),
        hlStreamService.getMetaSnapshot('mainnet'),
      ])
      ws.send(JSON.stringify({ type: 'hl:snapshot', ...testnetSnap }))
      ws.send(JSON.stringify({ type: 'hl:snapshot', ...mainnetSnap }))
    },
    message() {
      // Read-only market push stream; client subscribes to both networks
    },
  })
