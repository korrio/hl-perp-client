import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { WS_BASE_URL } from './api'

export type ActiveTab = 'watchdog' | 'war-room' | 'strategies'

export interface MarketTick {
  symbol: 'BTCUSDT' | 'ETHUSDT' | 'SOLUSDT' | 'BNBUSDT'
  price: number
  open24h: number
  changePct24h: number
  volume24h: number
  source: 'binance' | 'simulator'
  updatedAt: number
}

export interface PeerPresence {
  peerId: string
  name: string
  color: string
  activeTab: ActiveTab
  focusedIncidentId: string | null
  typingIncidentId: string | null
  cursor: { x: number; y: number; board: string } | null
  joinedAt: number
}

export interface RemoteCursor {
  peerId: string
  name: string
  color: string
  x: number
  y: number
  board: string
  updatedAt: number
}

export interface WatchdogEvent {
  type: 'incident_opened' | 'monitor_recovered'
  monitorId: string
  monitorName: string
  message: string
  ts: number
}

interface WarRoomContextValue {
  connected: boolean
  self: {
    peerId: string
    name: string
    color: string
    setName: (next: string) => void
  }
  peers: PeerPresence[]
  remoteCursors: RemoteCursor[]
  ticks: Record<string, MarketTick>
  recentEvents: WatchdogEvent[]
  updatePresence: (patch: {
    activeTab?: ActiveTab
    focusedIncidentId?: string | null
    typingIncidentId?: string | null
  }) => void
  sendCursor: (cursor: { x: number; y: number; board: string } | null) => void
}

const CALLSIGNS = [
  'Desk-Alpha',
  'Quant-Nova',
  'SRE-Vanguard',
  'Risk-Delta',
  'Trader-Zero',
  'Ops-Helios',
]

const PEER_COLORS = [
  '#34d399', // emerald
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#f59e0b', // amber
  '#fb7185', // rose
  '#2dd4bf', // teal
]

function createTabIdentity() {
  const existingId = sessionStorage.getItem('aegis_peer_id')
  const existingName = sessionStorage.getItem('aegis_peer_name')
  const existingColor = sessionStorage.getItem('aegis_peer_color')

  if (existingId && existingName && existingColor) {
    return { peerId: existingId, name: existingName, color: existingColor }
  }

  const peerId = `peer-${crypto.randomUUID().slice(0, 6)}`
  const idx = Math.floor(Math.random() * CALLSIGNS.length)
  const suffix = Math.floor(10 + Math.random() * 89)
  const name = `${CALLSIGNS[idx]}-${suffix}`
  const color = PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)]

  sessionStorage.setItem('aegis_peer_id', peerId)
  sessionStorage.setItem('aegis_peer_name', name)
  sessionStorage.setItem('aegis_peer_color', color)

  return { peerId, name, color }
}

const WarRoomContext = createContext<WarRoomContextValue | null>(null)

export function WarRoomProvider({ children }: { children: React.ReactNode }) {
  const identityRef = useRef(createTabIdentity())
  const [name, setNameState] = useState(identityRef.current.name)
  const [connected, setConnected] = useState(false)
  const [peers, setPeers] = useState<PeerPresence[]>([])
  const [cursorMap, setCursorMap] = useState<Record<string, RemoteCursor>>({})
  const [ticks, setTicks] = useState<Record<string, MarketTick>>({})
  const [recentEvents, setRecentEvents] = useState<WatchdogEvent[]>([])

  const wsRef = useRef<WebSocket | null>(null)
  const lastCursorSentRef = useRef(0)
  const currentTabRef = useRef<ActiveTab>('watchdog')

  const sendRaw = useCallback((payload: unknown) => {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload))
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      if (disposed) return
      const ws = new WebSocket(`${WS_BASE_URL}/ws/war-room`)
      wsRef.current = ws

      ws.onopen = () => {
        if (disposed) return
        setConnected(true)
        ws.send(
          JSON.stringify({
            type: 'join',
            peerId: identityRef.current.peerId,
            name: identityRef.current.name,
            color: identityRef.current.color,
            activeTab: currentTabRef.current,
          })
        )
      }

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type: string
            peers?: PeerPresence[]
            ticks?: Record<string, MarketTick>
            event?: WatchdogEvent
            peerId?: string
            name?: string
            color?: string
            cursor?: { x: number; y: number; board: string } | null
          }

          if (msg.type === 'presence:snapshot' && msg.peers) {
            setPeers(msg.peers)
            const activeIds = new Set(msg.peers.map((p) => p.peerId))
            setCursorMap((prev) => {
              const next: Record<string, RemoteCursor> = {}
              for (const [id, c] of Object.entries(prev)) {
                if (activeIds.has(id)) next[id] = c
              }
              return next
            })
          } else if (msg.type === 'market:ticks' && msg.ticks) {
            setTicks(msg.ticks)
          } else if (msg.type === 'cursor:update' && msg.peerId) {
            if (msg.peerId === identityRef.current.peerId) return
            setCursorMap((prev) => {
              if (!msg.cursor) {
                const clone = { ...prev }
                delete clone[msg.peerId!]
                return clone
              }
              return {
                ...prev,
                [msg.peerId!]: {
                  peerId: msg.peerId!,
                  name: msg.name ?? 'Peer',
                  color: msg.color ?? '#38bdf8',
                  x: msg.cursor.x,
                  y: msg.cursor.y,
                  board: msg.cursor.board,
                  updatedAt: Date.now(),
                },
              }
            })
          } else if (msg.type === 'watchdog:event' && msg.event) {
            setRecentEvents((prev) => [msg.event!, ...prev].slice(0, 6))
          }
        } catch {
          // Ignore invalid JSON frames
        }
      }

      ws.onclose = () => {
        if (disposed) return
        setConnected(false)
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

  const setName = useCallback(
    (next: string) => {
      const trimmed = next.trim()
      if (!trimmed) return
      identityRef.current.name = trimmed
      sessionStorage.setItem('aegis_peer_name', trimmed)
      setNameState(trimmed)
      sendRaw({ type: 'presence', name: trimmed })
    },
    [sendRaw]
  )

  const updatePresence = useCallback(
    (patch: {
      activeTab?: ActiveTab
      focusedIncidentId?: string | null
      typingIncidentId?: string | null
    }) => {
      if (patch.activeTab) {
        currentTabRef.current = patch.activeTab
      }
      sendRaw({ type: 'presence', ...patch })
    },
    [sendRaw]
  )

  const sendCursor = useCallback(
    (cursor: { x: number; y: number; board: string } | null) => {
      const now = performance.now()
      if (cursor !== null && now - lastCursorSentRef.current < 32) {
        return
      }
      lastCursorSentRef.current = now
      sendRaw({ type: 'cursor', cursor })
    },
    [sendRaw]
  )

  const remoteCursors = useMemo(() => Object.values(cursorMap), [cursorMap])

  const value = useMemo<WarRoomContextValue>(
    () => ({
      connected,
      self: {
        peerId: identityRef.current.peerId,
        name,
        color: identityRef.current.color,
        setName,
      },
      peers,
      remoteCursors,
      ticks,
      recentEvents,
      updatePresence,
      sendCursor,
    }),
    [connected, name, setName, peers, remoteCursors, ticks, recentEvents, updatePresence, sendCursor]
  )

  return <WarRoomContext.Provider value={value}>{children}</WarRoomContext.Provider>
}

export function useWarRoom() {
  const ctx = useContext(WarRoomContext)
  if (!ctx) throw new Error('useWarRoom must be used within WarRoomProvider')
  return ctx
}
