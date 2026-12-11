export type MarketSymbol = 'BTCUSDT' | 'ETHUSDT' | 'SOLUSDT' | 'BNBUSDT'

export interface MarketTick {
  symbol: MarketSymbol
  price: number
  open24h: number
  changePct24h: number
  volume24h: number
  source: 'binance' | 'simulator'
  updatedAt: number
}

export interface PricePoint {
  ts: number
  price: number
}

const SYMBOLS: MarketSymbol[] = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']

const INITIAL_PRICES: Record<MarketSymbol, { price: number; open24h: number; volume24h: number }> = {
  BTCUSDT: { price: 96420.5, open24h: 94850.0, volume24h: 28_420_000_000 },
  ETHUSDT: { price: 3180.25, open24h: 3125.0, volume24h: 14_150_000_000 },
  SOLUSDT: { price: 194.8, open24h: 186.4, volume24h: 4_820_000_000 },
  BNBUSDT: { price: 678.4, open24h: 671.0, volume24h: 1_940_000_000 },
}

type TickListener = (ticks: Record<MarketSymbol, MarketTick>) => void

class MarketFeedService {
  private ticks: Record<MarketSymbol, MarketTick>
  private history: Record<MarketSymbol, PricePoint[]>
  private listeners = new Set<TickListener>()
  private ws: WebSocket | null = null
  private simulatorTimer: ReturnType<typeof setInterval> | null = null
  private broadcastTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private lastBinanceTickAt = 0

  constructor() {
    const now = Date.now()
    this.ticks = {} as Record<MarketSymbol, MarketTick>
    this.history = {} as Record<MarketSymbol, PricePoint[]>

    for (const sym of SYMBOLS) {
      const seed = INITIAL_PRICES[sym]
      const changePct24h = ((seed.price - seed.open24h) / seed.open24h) * 100
      this.ticks[sym] = {
        symbol: sym,
        price: seed.price,
        open24h: seed.open24h,
        changePct24h,
        volume24h: seed.volume24h,
        source: 'simulator',
        updatedAt: now,
      }

      // Seed 30 historical points for immediate sparklines
      const pts: PricePoint[] = []
      let p = seed.price * 0.994
      for (let i = 30; i >= 1; i--) {
        const drift = (seed.price - p) * 0.12
        const noise = p * (Math.random() - 0.48) * 0.0022
        p = Math.max(0.01, p + drift + noise)
        pts.push({ ts: now - i * 4000, price: Number(p.toFixed(2)) })
      }
      pts.push({ ts: now, price: seed.price })
      this.history[sym] = pts
    }
  }

  start() {
    this.connectBinance()

    // Fallback simulator keeps prices moving smoothly whenever Binance WS is quiet/unreachable
    this.simulatorTimer = setInterval(() => {
      const now = Date.now()
      if (now - this.lastBinanceTickAt < 5000) return

      for (const sym of SYMBOLS) {
        const current = this.ticks[sym]
        const volatility = sym === 'SOLUSDT' ? 0.0016 : sym === 'ETHUSDT' ? 0.0011 : 0.0008
        const delta = current.price * (Math.random() - 0.498) * volatility
        const nextPrice = Number(Math.max(0.01, current.price + delta).toFixed(2))
        const changePct24h = ((nextPrice - current.open24h) / current.open24h) * 100

        this.ticks[sym] = {
          ...current,
          price: nextPrice,
          changePct24h: Number(changePct24h.toFixed(2)),
          source: 'simulator',
          updatedAt: now,
        }
        this.recordHistory(sym, nextPrice, now)
      }
    }, 1000)

    // Broadcast latest snapshot every 800ms to WS War Room clients
    this.broadcastTimer = setInterval(() => {
      const snapshot = this.getSnapshot()
      for (const listener of this.listeners) {
        listener(snapshot)
      }
    }, 800)
  }

  private connectBinance() {
    try {
      const streams = SYMBOLS.map((s) => `${s.toLowerCase()}@miniTicker`).join('/')
      const url = `wss://stream.binance.com:9443/stream?streams=${streams}`
      const ws = new WebSocket(url)
      this.ws = ws

      ws.onopen = () => {
        console.log('[market-feed] Connected to Binance public miniTicker stream')
      }

      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as {
            data?: { s?: string; c?: string; o?: string; q?: string }
          }
          const d = parsed.data
          if (!d?.s || !d.c || !d.o) return
          const sym = d.s.toUpperCase() as MarketSymbol
          if (!SYMBOLS.includes(sym)) return

          const price = Number(d.c)
          const open24h = Number(d.o)
          const volume24h = Number(d.q ?? 0)
          if (!Number.isFinite(price) || price <= 0) return

          const now = Date.now()
          this.lastBinanceTickAt = now
          const changePct24h = open24h > 0 ? ((price - open24h) / open24h) * 100 : 0

          this.ticks[sym] = {
            symbol: sym,
            price: Number(price.toFixed(2)),
            open24h: Number(open24h.toFixed(2)),
            changePct24h: Number(changePct24h.toFixed(2)),
            volume24h,
            source: 'binance',
            updatedAt: now,
          }
          this.recordHistory(sym, Number(price.toFixed(2)), now)
        } catch {
          // Ignore malformed frames
        }
      }

      ws.onerror = () => {
        // Fallback simulator takes over seamlessly
      }

      ws.onclose = () => {
        this.ws = null
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
        this.reconnectTimer = setTimeout(() => this.connectBinance(), 15_000)
      }
    } catch {
      // Fallback simulator remains active
    }
  }

  private recordHistory(symbol: MarketSymbol, price: number, ts: number) {
    const series = this.history[symbol]
    const last = series[series.length - 1]
    if (last && ts - last.ts < 2000) {
      last.price = price
      return
    }
    series.push({ ts, price })
    if (series.length > 60) {
      series.shift()
    }
  }

  subscribe(listener: TickListener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getPrice(symbol: string): number | null {
    const key = symbol.toUpperCase() as MarketSymbol
    return this.ticks[key]?.price ?? null
  }

  getSnapshot(): Record<MarketSymbol, MarketTick> {
    return {
      BTCUSDT: { ...this.ticks.BTCUSDT },
      ETHUSDT: { ...this.ticks.ETHUSDT },
      SOLUSDT: { ...this.ticks.SOLUSDT },
      BNBUSDT: { ...this.ticks.BNBUSDT },
    }
  }

  getHistory(): Record<MarketSymbol, PricePoint[]> {
    return {
      BTCUSDT: [...this.history.BTCUSDT],
      ETHUSDT: [...this.history.ETHUSDT],
      SOLUSDT: [...this.history.SOLUSDT],
      BNBUSDT: [...this.history.BNBUSDT],
    }
  }

  getSource(): 'binance' | 'simulator' {
    return Date.now() - this.lastBinanceTickAt < 5000 ? 'binance' : 'simulator'
  }

  stop() {
    if (this.simulatorTimer) clearInterval(this.simulatorTimer)
    if (this.broadcastTimer) clearInterval(this.broadcastTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.ws?.close()
  }
}

export const marketFeed = new MarketFeedService()
