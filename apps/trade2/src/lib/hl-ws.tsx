import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { WS_BASE_URL } from './api'

export type HlNetwork = 'testnet' | 'mainnet'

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

export interface HlUniverseAsset {
  name: string
  szDecimals: number
  maxLeverage: number
  assetIndex: number
}

interface NetworkState {
  mids: Record<string, number>
  ctxByCoin: Record<string, HlAssetCtx>
  universeByCoin: Record<string, HlUniverseAsset>
  upstreamWsConnected: boolean
  lastTickAt: number
}

interface HlStreamContextValue {
  relayConnected: boolean
  byNetwork: Record<HlNetwork, NetworkState>
}

const emptyNet = (): NetworkState => ({
  mids: {},
  ctxByCoin: {},
  universeByCoin: {},
  upstreamWsConnected: false,
  lastTickAt: 0,
})

const HlStreamContext = createContext<HlStreamContextValue | null>(null)

export function HlStreamProvider({ children }: { children: React.ReactNode }) {
  const [relayConnected, setRelayConnected] = useState(false)
  const [byNetwork, setByNetwork] = useState<Record<HlNetwork, NetworkState>>({
    testnet: emptyNet(),
    mainnet: emptyNet(),
  })
  const wsRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    let disposed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      if (disposed) return
      const ws = new WebSocket(`${WS_BASE_URL}/ws/hl`)
      wsRef.current = ws

      ws.onopen = () => {
        if (!disposed) setRelayConnected(true)
      }

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type: 'hl:snapshot' | 'hl:mids' | 'hl:ctx'
            network: HlNetwork
            wsConnected?: boolean
            mids?: Record<string, string>
            ctxByCoin?: Record<string, HlAssetCtx>
            universe?: HlUniverseAsset[]
          }
          if (msg.network !== 'testnet' && msg.network !== 'mainnet') return

          setByNetwork((prev) => {
            const cur = prev[msg.network]
            const nextMids = { ...cur.mids }
            if (msg.mids) {
              for (const [k, v] of Object.entries(msg.mids)) {
                const n = Number(v)
                if (Number.isFinite(n) && n > 0) nextMids[k] = n
              }
            }

            let nextUniverse = cur.universeByCoin
            if (msg.universe && msg.universe.length > 0) {
              nextUniverse = {}
              for (const u of msg.universe) {
                nextUniverse[u.name] = u
              }
            }

            return {
              ...prev,
              [msg.network]: {
                mids: nextMids,
                ctxByCoin: msg.ctxByCoin
                  ? { ...cur.ctxByCoin, ...msg.ctxByCoin }
                  : cur.ctxByCoin,
                universeByCoin: nextUniverse,
                upstreamWsConnected: msg.wsConnected ?? cur.upstreamWsConnected,
                lastTickAt: msg.mids ? Date.now() : cur.lastTickAt,
              },
            }
          })
        } catch {
          // Ignore invalid JSON frames
        }
      }

      ws.onclose = () => {
        if (disposed) return
        setRelayConnected(false)
        reconnectTimer = setTimeout(connect, 2000)
      }

      ws.onerror = () => {
        ws.close()
      }
    }

    connect()
    return () => {
      disposed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      wsRef.current?.close()
    }
  }, [])

  const value = useMemo(
    () => ({ relayConnected, byNetwork }),
    [relayConnected, byNetwork]
  )

  return (
    <HlStreamContext.Provider value={value}>
      {children}
    </HlStreamContext.Provider>
  )
}

export function useHlStream(network: HlNetwork) {
  const ctx = useContext(HlStreamContext)
  if (!ctx) throw new Error('useHlStream must be used within HlStreamProvider')
  return {
    relayConnected: ctx.relayConnected,
    ...ctx.byNetwork[network],
  }
}
