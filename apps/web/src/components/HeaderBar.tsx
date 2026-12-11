import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  Flame,
  LayoutGrid,
  Radio,
  ShieldAlert,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { useState } from 'react'
import { api } from '../lib/api'
import { type ActiveTab, useWarRoom } from '../lib/war-room-ws'

interface HeaderBarProps {
  activeTab: ActiveTab
  onSelectTab: (tab: ActiveTab) => void
  openIncidentsCount: number
  alertingMonitorsCount: number
  activeStrategiesCount: number
}

const TICKER_ORDER = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] as const

export function HeaderBar({
  activeTab,
  onSelectTab,
  openIncidentsCount,
  alertingMonitorsCount,
  activeStrategiesCount,
}: HeaderBarProps) {
  const { connected, self, peers, ticks } = useWarRoom()
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(self.name)

  // TanStack Query polls backend diagnostics (Postgres + ElectricSQL + Market Feed)
  const healthQuery = useQuery({
    queryKey: ['system-health'],
    queryFn: async () => {
      const { data, error } = await api.api.health.get()
      if (error || !data) throw new Error('Health check failed')
      return data
    },
    refetchInterval: 8000,
  })

  const health = healthQuery.data

  const handleSaveName = (e: React.FormEvent) => {
    e.preventDefault()
    self.setName(draftName)
    setEditingName(false)
  }

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#090e18]/95 backdrop-blur-md">
      {/* Top Row: Brand + Live Ticker + Sync Health + Presence */}
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.12)]">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold tracking-tight text-white">
                AEGIS<span className="text-emerald-400">ROOM</span>
              </span>
              <span className="rounded border border-slate-700/80 bg-slate-800/70 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-slate-300">
                Electric + TanStack DB
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Crypto Watchdog &amp; Multiplayer Trading War Room
            </p>
          </div>
        </div>

        {/* Live Market Ticker Strip */}
        <div className="hidden items-center gap-2 xl:flex">
          {TICKER_ORDER.map((sym) => {
            const tick = ticks[sym]
            const positive = (tick?.changePct24h ?? 0) >= 0
            return (
              <div
                key={sym}
                className="flex items-center gap-2 rounded-md border border-slate-800/90 bg-[#0d1422] px-2.5 py-1 font-mono text-xs"
              >
                <span className="font-semibold text-slate-300">
                  {sym.replace('USDT', '')}
                </span>
                <span className="tabular-nums text-white">
                  {tick
                    ? `$${tick.price.toLocaleString(undefined, {
                        minimumFractionDigits: tick.price < 1000 ? 2 : 1,
                        maximumFractionDigits: 2,
                      })}`
                    : '—'}
                </span>
                {tick ? (
                  <span
                    className={`tabular-nums text-[11px] ${
                      positive ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {positive ? '+' : ''}
                    {tick.changePct24h.toFixed(2)}%
                  </span>
                ) : null}
              </div>
            )
          })}
        </div>

        {/* Right Controls: Sync Status + Online Peers */}
        <div className="flex items-center gap-3">
          {/* Infra Status Pill */}
          <div className="hidden items-center gap-2 rounded-full border border-slate-800 bg-[#0d1422] px-3 py-1 text-[11px] sm:flex">
            <span className="flex items-center gap-1.5 font-mono">
              <span
                className={`h-2 w-2 rounded-full ${
                  health?.electricOk
                    ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                    : 'bg-amber-400'
                }`}
              />
              <span className="text-slate-300">Electric</span>
            </span>
            <span className="text-slate-700">|</span>
            <span className="flex items-center gap-1 font-mono">
              {connected ? (
                <Wifi className="h-3.5 w-3.5 text-sky-400" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 text-rose-400" />
              )}
              <span className="text-slate-300">
                {health?.marketSource === 'binance' ? 'Binance WS' : 'Live Sim'}
              </span>
            </span>
          </div>

          {/* Live Presence Avatars */}
          <div className="relative flex items-center gap-2 rounded-full border border-slate-800 bg-[#0d1422] px-2.5 py-1">
            <Users className="h-3.5 w-3.5 text-slate-400" />
            <div className="flex -space-x-1.5">
              {peers.slice(0, 5).map((peer) => (
                <span
                  key={peer.peerId}
                  title={`${peer.name} (${peer.activeTab})`}
                  style={{
                    backgroundColor: `${peer.color}22`,
                    borderColor: peer.color,
                    color: peer.color,
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-full border text-[10px] font-bold uppercase ring-2 ring-[#090e18]"
                >
                  {peer.name.slice(0, 2)}
                </span>
              ))}
            </div>
            <span className="font-mono text-[11px] text-slate-300">
              {Math.max(peers.length, 1)} online
            </span>

            {editingName ? (
              <form onSubmit={handleSaveName} className="ml-1 flex items-center gap-1">
                <input
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  className="w-28 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
                  autoFocus
                  maxLength={24}
                />
                <button
                  type="submit"
                  className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/30"
                >
                  Save
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setDraftName(self.name)
                  setEditingName(true)
                }}
                className="ml-1 rounded border border-slate-700/70 bg-slate-800/60 px-2 py-0.5 font-mono text-[11px] text-slate-200 transition hover:border-slate-500"
                title="Click to rename your War Room callsign"
              >
                {self.name}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="mx-auto flex max-w-[1440px] items-center justify-between border-t border-slate-800/60 px-4 lg:px-6">
        <nav className="flex items-center gap-1" aria-label="Workspace views">
          <TabButton
            active={activeTab === 'watchdog'}
            onClick={() => onSelectTab('watchdog')}
            icon={<Radio className="h-4 w-4" />}
            label="Watchdog Console"
            badge={
              alertingMonitorsCount > 0 ? `${alertingMonitorsCount} alert` : undefined
            }
            badgeTone="rose"
          />
          <TabButton
            active={activeTab === 'war-room'}
            onClick={() => onSelectTab('war-room')}
            icon={<Flame className="h-4 w-4" />}
            label="Incident War Room"
            badge={openIncidentsCount > 0 ? `${openIncidentsCount} active` : undefined}
            badgeTone="amber"
          />
          <TabButton
            active={activeTab === 'strategies'}
            onClick={() => onSelectTab('strategies')}
            icon={<LayoutGrid className="h-4 w-4" />}
            label="Strategy Whiteboard"
            badge={`${activeStrategiesCount}`}
            badgeTone="emerald"
          />
        </nav>

        <div className="hidden items-center gap-2 py-2 text-[11px] text-slate-400 md:flex">
          <Activity className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            Tip: Open a second tab to see ElectricSQL DB sync + live multiplayer cursors
          </span>
        </div>
      </div>
    </header>
  )
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  badge,
  badgeTone,
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  badge?: string
  badgeTone: 'rose' | 'amber' | 'emerald'
}) {
  const toneClasses = {
    rose: 'bg-rose-500/20 text-rose-300 border-rose-500/30',
    amber: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
    emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  }[badgeTone]

  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition sm:text-sm ${
        active
          ? 'border-emerald-400 text-white'
          : 'border-transparent text-slate-400 hover:text-slate-200'
      }`}
    >
      {icon}
      <span>{label}</span>
      {badge ? (
        <span
          className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] leading-none ${toneClasses}`}
        >
          {badge}
        </span>
      ) : null}
    </button>
  )
}
