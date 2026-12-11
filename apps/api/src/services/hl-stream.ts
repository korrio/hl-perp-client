import { sql } from '../db'

export type HlNetwork = 'testnet' | 'mainnet'

const HTTP_BASE: Record<HlNetwork, string> = {
  mainnet: 'https://api.hyperliquid.xyz',
  testnet: 'https://api.hyperliquid-testnet.xyz',
}

const WS_BASE: Record<HlNetwork, string> = {
  mainnet: 'wss://api.hyperliquid.xyz/ws',
  testnet: 'wss://api.hyperliquid-testnet.xyz/ws',
}

export const TRACKED_COINS = ['BTC', 'ETH', 'SOL', 'HYPE'] as const

export interface HlUniverseAsset {
  name: string
  szDecimals: number
  maxLeverage: number
  assetIndex: number
}

export interface HlAssetCtx {
  coin: string
  markPx: number
  oraclePx: number
  prevDayPx: number
  funding: number
  premium: number
  openInterest: number
  dayNtlVlm: number
}

export async function hlInfo<T = unknown>(
  network: HlNetwork,
  body: Record<string, unknown>
): Promise<T> {
  const res = await fetch(`${HTTP_BASE[network]}/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) {
    throw new Error(`Hyperliquid /info HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

interface NetworkCache {
  mids: Record<string, string>
  midsUpdatedAt: number
  wsConnected: boolean
  universe: HlUniverseAsset[]
  ctxByCoin: Record<string, HlAssetCtx>
  metaUpdatedAt: number
}

type StreamListener = (payload: {
  network: HlNetwork
  type: 'hl:mids' | 'hl:ctx'
  mids?: Record<string, string>
  ctxByCoin?: Record<string, HlAssetCtx>
  wsConnected: boolean
  ts: number
}) => void

class HlStreamService {
  private cache: Record<HlNetwork, NetworkCache> = {
    testnet: {
      mids: {},
      midsUpdatedAt: 0,
      wsConnected: false,
      universe: [],
      ctxByCoin: {},
      metaUpdatedAt: 0,
    },
    mainnet: {
      mids: {},
      midsUpdatedAt: 0,
      wsConnected: false,
      universe: [],
      ctxByCoin: {},
      metaUpdatedAt: 0,
    },
  }

  private sockets: Partial<Record<HlNetwork, WebSocket>> = {}
  private listeners = new Set<StreamListener>()
  private timers: ReturnType<typeof setInterval>[] = []
  private started = false

  start() {
    if (this.started) return
    this.started = true

    for (const net of ['testnet', 'mainnet'] as const) {
      void this.refreshMetaAndCtx(net)
      void this.fallbackPollMids(net)
      this.connectWs(net)
    }

    // Refresh meta + funding/24h contexts every 15s (shared across all users)
    this.timers.push(
      setInterval(() => {
        void this.refreshMetaAndCtx('testnet')
        void this.refreshMetaAndCtx('mainnet')
      }, 15_000)
    )

    // Fallback HTTP mids check if WS is silent > 8s
    this.timers.push(
      setInterval(() => {
        const now = Date.now()
        for (const net of ['testnet', 'mainnet'] as const) {
          if (now - this.cache[net].midsUpdatedAt > 8000) {
            void this.fallbackPollMids(net)
          }
        }
      }, 5000)
    )

    // 24/7 Hyperliquid Watchdog Rule Evaluator (runs every 10s)
    this.timers.push(
      setInterval(() => {
        void this.evaluateAlertRules()
      }, 10_000)
    )
  }

  private connectWs(network: HlNetwork) {
    try {
      const ws = new WebSocket(WS_BASE[network])
      this.sockets[network] = ws

      ws.onopen = () => {
        this.cache[network].wsConnected = true
        ws.send(
          JSON.stringify({
            method: 'subscribe',
            subscription: { type: 'allMids' },
          })
        )
        console.log(`[hl-stream] Connected to Hyperliquid ${network} WS`)
      }

      let lastEmit = 0
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            channel?: string
            data?: { mids?: Record<string, string> }
          }
          if (msg.channel === 'allMids' && msg.data?.mids) {
            const now = Date.now()
            this.cache[network].mids = msg.data.mids
            this.cache[network].midsUpdatedAt = now

            // Throttle fan-out to max ~4 updates/sec per network to keep UI butter-smooth
            if (now - lastEmit >= 250) {
              lastEmit = now
              this.emit({
                network,
                type: 'hl:mids',
                mids: this.pickRelevantMids(msg.data.mids),
                wsConnected: true,
                ts: now,
              })
            }
          }
        } catch {
          // Ignore non-JSON frames
        }
      }

      ws.onerror = () => {
        this.cache[network].wsConnected = false
      }

      ws.onclose = () => {
        this.cache[network].wsConnected = false
        setTimeout(() => this.connectWs(network), 5000)
      }
    } catch {
      this.cache[network].wsConnected = false
    }
  }

  private pickRelevantMids(allMids: Record<string, string>): Record<string, string> {
    // Always include tracked coins + popular majors without sending 300+ unused keys over WS
    const keep = [
      'BTC',
      'ETH',
      'SOL',
      'HYPE',
      'ARB',
      'SUI',
      'DOGE',
      'XRP',
      'BNB',
      'AVAX',
      'LINK',
      'PURR',
    ]
    const out: Record<string, string> = {}
    for (const k of keep) {
      if (allMids[k] != null) out[k] = allMids[k]
    }
    return out
  }

  private async fallbackPollMids(network: HlNetwork) {
    try {
      const mids = await hlInfo<Record<string, string>>(network, { type: 'allMids' })
      const now = Date.now()
      this.cache[network].mids = mids
      this.cache[network].midsUpdatedAt = now
      this.emit({
        network,
        type: 'hl:mids',
        mids: this.pickRelevantMids(mids),
        wsConnected: this.cache[network].wsConnected,
        ts: now,
      })
    } catch {
      // Retry next cycle
    }
  }

  async refreshMetaAndCtx(network: HlNetwork) {
    try {
      const res = await hlInfo<
        [
          { universe: { name: string; szDecimals: number; maxLeverage: number }[] },
          {
            markPx?: string
            oraclePx?: string
            prevDayPx?: string
            funding?: string
            premium?: string
            openInterest?: string
            dayNtlVlm?: string
          }[],
        ]
      >(network, { type: 'metaAndAssetCtxs' })

      if (!Array.isArray(res) || !res[0]?.universe || !Array.isArray(res[1])) return

      const universe: HlUniverseAsset[] = res[0].universe.map((u, idx) => ({
        name: u.name,
        szDecimals: u.szDecimals,
        maxLeverage: u.maxLeverage,
        assetIndex: idx,
      }))

      const ctxByCoin: Record<string, HlAssetCtx> = {}
      res[0].universe.forEach((u, i) => {
        const c = res[1][i]
        if (!c) return
        ctxByCoin[u.name] = {
          coin: u.name,
          markPx: Number(c.markPx ?? 0),
          oraclePx: Number(c.oraclePx ?? 0),
          prevDayPx: Number(c.prevDayPx ?? 0),
          funding: Number(c.funding ?? 0),
          premium: Number(c.premium ?? 0),
          openInterest: Number(c.openInterest ?? 0),
          dayNtlVlm: Number(c.dayNtlVlm ?? 0),
        }
      })

      const now = Date.now()
      this.cache[network].universe = universe
      this.cache[network].ctxByCoin = ctxByCoin
      this.cache[network].metaUpdatedAt = now

      this.emit({
        network,
        type: 'hl:ctx',
        ctxByCoin: this.getTrackedCtx(network),
        wsConnected: this.cache[network].wsConnected,
        ts: now,
      })
    } catch {
      // Keep stale cache until next refresh
    }
  }

  private getTrackedCtx(network: HlNetwork): Record<string, HlAssetCtx> {
    const src = this.cache[network].ctxByCoin
    const out: Record<string, HlAssetCtx> = {}
    for (const c of TRACKED_COINS) {
      if (src[c]) out[c] = src[c]
    }
    return out
  }

  async getMetaSnapshot(network: HlNetwork) {
    if (this.cache[network].universe.length === 0) {
      await this.refreshMetaAndCtx(network)
    }
    if (Object.keys(this.cache[network].mids).length === 0) {
      await this.fallbackPollMids(network)
    }
    return {
      network,
      wsConnected: this.cache[network].wsConnected,
      universe: this.cache[network].universe,
      ctxByCoin: this.getTrackedCtx(network),
      mids: this.pickRelevantMids(this.cache[network].mids),
      midsUpdatedAt: this.cache[network].midsUpdatedAt,
      metaUpdatedAt: this.cache[network].metaUpdatedAt,
    }
  }

  getAllMids(network: HlNetwork) {
    return this.cache[network].mids
  }

  subscribe(listener: StreamListener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(payload: Parameters<StreamListener>[0]) {
    for (const listener of this.listeners) {
      listener(payload)
    }
  }

  private async evaluateAlertRules() {
    try {
      const rules = await sql<
        {
          id: string
          network: HlNetwork
          user_address: string
          coin: string
          rule_type: 'price_above' | 'price_below' | 'liq_dist_pct' | 'missing_sl' | 'funding_apr'
          threshold: number
          status: string
        }[]
      >`
        SELECT id, network, user_address, coin, rule_type, threshold, status
        FROM hl_alert_rules
        WHERE enabled = true
      `

      for (const rule of rules) {
        const net = rule.network
        const mid = Number(this.cache[net].mids[rule.coin] ?? NaN)
        const ctx = this.cache[net].ctxByCoin[rule.coin]

        let triggered = false
        let message = ''

        if (rule.rule_type === 'price_above' && Number.isFinite(mid)) {
          if (mid >= rule.threshold) {
            triggered = true
            message = `${rule.coin} แตะ $${mid.toLocaleString()} (สูงกว่าเป้า $${rule.threshold.toLocaleString()})`
          }
        } else if (rule.rule_type === 'price_below' && Number.isFinite(mid)) {
          if (mid <= rule.threshold) {
            triggered = true
            message = `${rule.coin} ลงมาที่ $${mid.toLocaleString()} (ต่ำกว่าเป้า $${rule.threshold.toLocaleString()})`
          }
        } else if (rule.rule_type === 'funding_apr' && ctx) {
          const apr = Math.abs(ctx.funding * 24 * 365 * 100)
          if (apr >= rule.threshold) {
            triggered = true
            message = `${rule.coin} Funding APR ${apr.toFixed(1)}%/ปี เกินเกณฑ์ ${rule.threshold}%`
          }
        } else if (
          (rule.rule_type === 'liq_dist_pct' || rule.rule_type === 'missing_sl') &&
          /^0x[0-9a-fA-F]{40}$/.test(rule.user_address)
        ) {
          // Check real Hyperliquid positions for this public wallet address
          try {
            const [st, orders] = await Promise.all([
              hlInfo<{
                assetPositions?: {
                  position?: {
                    coin: string
                    szi: string
                    positionValue: string
                    liquidationPx: string | null
                  }
                }[]
              }>(net, { type: 'clearinghouseState', user: rule.user_address }),
              hlInfo<
                {
                  coin: string
                  isTrigger?: boolean
                  reduceOnly?: boolean
                  orderType?: string
                }[]
              >(net, { type: 'frontendOpenOrders', user: rule.user_address }),
            ])

            const openPositions = (st.assetPositions ?? [])
              .map((p) => p.position)
              .filter((p): p is NonNullable<typeof p> => !!p && Number(p.szi) !== 0)
              .filter((p) => rule.coin === 'ALL' || p.coin === rule.coin)

            if (rule.rule_type === 'liq_dist_pct') {
              for (const p of openPositions) {
                const szi = Number(p.szi)
                const mark = Number(p.positionValue) / Math.abs(szi)
                const liq = p.liquidationPx ? Number(p.liquidationPx) : NaN
                if (!Number.isFinite(liq) || liq <= 0 || !Number.isFinite(mark)) continue
                const distPct =
                  (szi > 0 ? (mark - liq) / mark : (liq - mark) / mark) * 100
                if (distPct <= rule.threshold) {
                  triggered = true
                  message = `⚠️ ${p.coin} ห่างจุดล้างพอร์ตเพียง ${distPct.toFixed(2)}% (เกณฑ์ ≤ ${rule.threshold}%)`
                  break
                }
              }
            } else if (rule.rule_type === 'missing_sl') {
              for (const p of openPositions) {
                const hasSl = (orders ?? []).some(
                  (o) =>
                    o.coin === p.coin &&
                    o.isTrigger &&
                    o.reduceOnly &&
                    /stop/i.test(o.orderType ?? '')
                )
                if (!hasSl) {
                  triggered = true
                  message = `⚠️ โพซิชัน ${p.coin} ยังไม่ได้ตั้ง Stop-Loss!`
                  break
                }
              }
            }
          } catch {
            // Skip transient Hyperliquid API error
          }
        }

        const nextStatus = triggered ? 'triggered' : 'armed'
        if (nextStatus !== rule.status || (triggered && message)) {
          await sql`
            UPDATE hl_alert_rules
            SET
              status = ${nextStatus},
              last_message = ${triggered ? message : sql`last_message`},
              triggered_at = ${triggered ? sql`NOW()` : sql`triggered_at`}
            WHERE id = ${rule.id}
          `
        }
      }
    } catch {
      // Ignore watchdog cycle failure
    }
  }
}

export const hlStreamService = new HlStreamService()
