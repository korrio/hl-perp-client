import { useLiveQuery } from '@tanstack/react-db'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  Globe,
  Pause,
  Play,
  Plus,
  Trash2,
  TrendingUp,
  Zap,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import {
  type Monitor,
  incidentsCollection,
  monitorsCollection,
} from '../lib/collections'
import { useWarRoom } from '../lib/war-room-ws'
import { Sparkline } from './Sparkline'

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] as const

interface WatchdogViewProps {
  onJumpToWarRoom: (incidentId?: string) => void
}

export function WatchdogView({ onJumpToWarRoom }: WatchdogViewProps) {
  const { ticks, recentEvents } = useWarRoom()
  const dialogRef = useRef<HTMLDialogElement>(null)

  const [kindFilter, setKindFilter] = useState<'all' | 'price' | 'http'>('all')
  const [formKind, setFormKind] = useState<'price' | 'http'>('price')
  const [formName, setFormName] = useState('')
  const [formTarget, setFormTarget] = useState('BTCUSDT')
  const [formCondition, setFormCondition] = useState<'above' | 'below' | 'status_ok'>('above')
  const [formThreshold, setFormThreshold] = useState('100000')

  // TanStack DB Live Queries (synced continuously via ElectricSQL)
  const { data: monitors = [], isLoading } = useLiveQuery((q) =>
    q.from({ m: monitorsCollection })
  )

  const { data: incidents = [] } = useLiveQuery((q) =>
    q.from({ inc: incidentsCollection })
  )

  // TanStack Query for historical sparkline series from Elysia via Eden
  const historyQuery = useQuery({
    queryKey: ['market-history'],
    queryFn: async () => {
      const { data, error } = await api.api.market.history.get()
      if (error || !data) throw new Error('Failed to load market history')
      return data
    },
    refetchInterval: 4000,
  })

  // Eden mutation to trigger a real simulated breach in Postgres -> ElectricSQL pushes alert + incident!
  const simulateBreach = useMutation({
    mutationFn: async (monitorId: string) => {
      const { data, error } = await api.api
        .monitors({ id: monitorId })
        ['simulate-breach'].post()
      if (error || !data || !('incident' in data)) {
        throw new Error('Failed to simulate breach')
      }
      return data.incident
    },
    onSuccess: (incident) => {
      if (incident && typeof incident.id === 'string') {
        onJumpToWarRoom(incident.id)
      }
    },
  })

  const filteredMonitors = useMemo(() => {
    const list =
      kindFilter === 'all'
        ? monitors
        : monitors.filter((m) => m.kind === kindFilter)
    return [...list].sort((a, b) => {
      const weight = (s: Monitor['status']) =>
        s === 'alerting' ? 0 : s === 'degraded' ? 1 : s === 'healthy' ? 2 : 3
      return weight(a.status) - weight(b.status)
    })
  }, [monitors, kindFilter])

  const stats = useMemo(() => {
    const enabledCount = monitors.filter((m) => m.enabled).length
    const alertingCount = monitors.filter((m) => m.status === 'alerting').length
    const latencies = monitors
      .map((m) => m.latency_ms)
      .filter((v): v is number => typeof v === 'number' && v > 0)
    const avgLatency = latencies.length
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : 0
    const openIncidents = incidents.filter(
      (i) => i.status === 'open' || i.status === 'investigating'
    ).length
    return { enabledCount, alertingCount, avgLatency, openIncidents }
  }, [monitors, incidents])

  const handleOpenCreate = () => {
    setFormKind('price')
    setFormName('')
    setFormTarget('BTCUSDT')
    setFormCondition('above')
    setFormThreshold(String(Math.round((ticks.BTCUSDT?.price ?? 96500) * 1.02)))
    dialogRef.current?.showModal()
  }

  const handleCreateMonitor = (e: React.FormEvent) => {
    e.preventDefault()
    if (!formName.trim() || !formTarget.trim()) return

    const now = new Date().toISOString()
    // Optimistic insert via TanStack DB -> synced via Eden + ElectricSQL txid!
    monitorsCollection.insert({
      id: `mon-${crypto.randomUUID().slice(0, 8)}`,
      name: formName.trim(),
      kind: formKind,
      target: formKind === 'price' ? formTarget.toUpperCase() : formTarget.trim(),
      condition: formKind === 'http' ? 'status_ok' : formCondition,
      threshold: Number(formThreshold) || 0,
      status: 'healthy',
      last_value: formKind === 'price' ? (ticks[formTarget.toUpperCase()]?.price ?? null) : null,
      latency_ms: null,
      enabled: true,
      last_checked_at: now,
      created_at: now,
    })

    dialogRef.current?.close()
  }

  const handleToggleEnabled = (m: Monitor) => {
    monitorsCollection.update(m.id, (draft) => {
      draft.enabled = !m.enabled
      draft.status = !m.enabled ? 'healthy' : 'paused'
    })
  }

  const handleDelete = (m: Monitor) => {
    monitorsCollection.delete(m.id)
  }

  return (
    <div className="space-y-6">
      {/* KPI Overview */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label="Armed Watchdogs"
          value={`${stats.enabledCount} / ${monitors.length}`}
          sub="Synced via ElectricSQL"
          accent="emerald"
        />
        <KpiCard
          label="Alerting Monitors"
          value={String(stats.alertingCount)}
          sub={stats.alertingCount > 0 ? 'Breach detected' : 'All thresholds nominal'}
          accent={stats.alertingCount > 0 ? 'rose' : 'slate'}
        />
        <KpiCard
          label="Active Incidents"
          value={String(stats.openIncidents)}
          sub="Open or investigating"
          accent={stats.openIncidents > 0 ? 'amber' : 'slate'}
        />
        <KpiCard
          label="Avg Probe Latency"
          value={`${stats.avgLatency} ms`}
          sub="5s Watchdog eval cycle"
          accent="sky"
        />
      </section>

      {/* Live Crypto Market Cards (TanStack Query History + WS Ticks) */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {SYMBOLS.map((sym) => {
          const tick = ticks[sym]
          const series = historyQuery.data?.history?.[sym] ?? []
          const positive = (tick?.changePct24h ?? 0) >= 0
          return (
            <div
              key={sym}
              className="flex items-center justify-between rounded-xl border border-slate-800/90 bg-[#0c121e] p-4 transition hover:border-slate-700"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold text-slate-200">
                    {sym.replace('USDT', '/USDT')}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                      positive
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {positive ? '+' : ''}
                    {(tick?.changePct24h ?? 0).toFixed(2)}%
                  </span>
                </div>
                <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-white">
                  {tick
                    ? `$${tick.price.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`
                    : 'Loading...'}
                </div>
                <div className="mt-0.5 font-mono text-[10px] uppercase text-slate-500">
                  {tick?.source === 'binance' ? 'Binance Spot WS' : 'Realtime Stream'}
                </div>
              </div>
              <Sparkline points={series} positive={positive} width={110} height={38} />
            </div>
          )
        })}
      </section>

      {/* Live Watchdog Event Banner (if any real-time events arrived via WS) */}
      {recentEvents.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            <span className="font-semibold">{recentEvents[0].monitorName}:</span>
            <span>{recentEvents[0].message}</span>
          </div>
          <button
            type="button"
            onClick={() => onJumpToWarRoom()}
            className="rounded-md bg-amber-400/20 px-2.5 py-1 font-semibold text-amber-200 hover:bg-amber-400/30"
          >
            Open War Room →
          </button>
        </div>
      ) : null}

      {/* Monitors Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-white">Watchdog Probes</h2>
          <div className="flex rounded-lg border border-slate-800 bg-[#0c121e] p-0.5 text-xs">
            {(['all', 'price', 'http'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKindFilter(k)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize transition ${
                  kindFilter === k
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {k === 'all' ? 'All' : k === 'price' ? 'Crypto Price' : 'HTTP / RPC'}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={handleOpenCreate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.2)] transition hover:bg-emerald-400"
        >
          <Plus className="h-4 w-4" />
          Add Watchdog Monitor
        </button>
      </div>

      {/* Monitors Grid */}
      {isLoading ? (
        <div className="rounded-xl border border-slate-800 bg-[#0c121e] p-10 text-center text-sm text-slate-400">
          Syncing monitors from ElectricSQL shape stream...
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {filteredMonitors.map((m) => {
            const livePrice =
              m.kind === 'price' ? ticks[m.target.toUpperCase()]?.price : null
            const displayVal = livePrice ?? m.last_value
            const distancePct =
              m.kind === 'price' && displayVal && m.threshold > 0
                ? ((displayVal - m.threshold) / m.threshold) * 100
                : null

            return (
              <article
                key={m.id}
                className={`group flex flex-col justify-between rounded-xl border p-4 transition ${
                  m.status === 'alerting'
                    ? 'border-rose-500/50 bg-rose-950/20 shadow-[0_0_24px_rgba(244,63,94,0.08)]'
                    : m.status === 'degraded'
                      ? 'border-amber-500/40 bg-amber-950/15'
                      : 'border-slate-800/90 bg-[#0c121e] hover:border-slate-700'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900/90 text-slate-300">
                        {m.kind === 'price' ? (
                          <TrendingUp className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <Globe className="h-4 w-4 text-sky-400" />
                        )}
                      </span>
                      <div>
                        <h3 className="text-sm font-semibold text-white">{m.name}</h3>
                        <p className="max-w-[230px] truncate font-mono text-[11px] text-slate-400">
                          {m.target}
                        </p>
                      </div>
                    </div>

                    <StatusBadge status={m.status} />
                  </div>

                  {/* Live Metric Strip */}
                  <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg border border-slate-800/80 bg-[#070b12]/80 p-3 font-mono">
                    <div>
                      <div className="text-[10px] uppercase text-slate-500">
                        {m.kind === 'price' ? 'Live Price' : 'HTTP Status'}
                      </div>
                      <div className="mt-0.5 text-sm font-bold tabular-nums text-white">
                        {displayVal !== null
                          ? m.kind === 'price'
                            ? `$${displayVal.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}`
                            : `HTTP ${displayVal}`
                          : 'Pending'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-slate-500">
                        {m.kind === 'price'
                          ? `Trigger (${m.condition})`
                          : 'Latency SLA'}
                      </div>
                      <div className="mt-0.5 text-sm font-semibold tabular-nums text-slate-200">
                        {m.kind === 'price'
                          ? `$${m.threshold.toLocaleString()}`
                          : `≤ ${m.threshold}ms`}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-slate-400">
                    <span>
                      Latency:{' '}
                      <strong className="tabular-nums text-slate-200">
                        {m.latency_ms !== null ? `${m.latency_ms}ms` : '—'}
                      </strong>
                    </span>
                    {distancePct !== null ? (
                      <span
                        className={`tabular-nums ${
                          Math.abs(distancePct) < 2
                            ? 'text-amber-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {distancePct >= 0 ? '+' : ''}
                        {distancePct.toFixed(2)}% vs trigger
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Actions */}
                <div className="mt-4 flex items-center justify-between border-t border-slate-800/70 pt-3">
                  <button
                    type="button"
                    disabled={simulateBreach.isPending}
                    onClick={() => simulateBreach.mutate(m.id)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
                    title="Trigger a real Postgres incident & ElectricSQL sync broadcast"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    Simulate Breach
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleEnabled(m)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/60 px-2 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                      title={m.enabled ? 'Pause watchdog' : 'Resume watchdog'}
                    >
                      {m.enabled ? (
                        <>
                          <Pause className="h-3.5 w-3.5" /> Pause
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" /> Arm
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(m)}
                      className="rounded-md border border-slate-800 p-1.5 text-slate-500 transition hover:border-rose-500/40 hover:text-rose-400"
                      aria-label={`Delete ${m.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {/* Native Accessible Modal Dialog for Creating a Monitor */}
      <dialog
        ref={dialogRef}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-700/90 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        <form onSubmit={handleCreateMonitor} className="space-y-4 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-sm font-bold text-white">New Watchdog Monitor</h3>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="text-xs text-slate-400 hover:text-white"
            >
              Esc
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setFormKind('price')
                setFormTarget('BTCUSDT')
                setFormCondition('above')
                setFormThreshold(String(Math.round((ticks.BTCUSDT?.price ?? 96500) * 1.02)))
              }}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                formKind === 'price'
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-slate-900/70 text-slate-400'
              }`}
            >
              Crypto Price Alert
            </button>
            <button
              type="button"
              onClick={() => {
                setFormKind('http')
                setFormTarget('https://api.binance.com/api/v3/time')
                setFormCondition('status_ok')
                setFormThreshold('900')
              }}
              className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                formKind === 'http'
                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                  : 'border-slate-800 bg-slate-900/70 text-slate-400'
              }`}
            >
              HTTP / RPC Probe
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Monitor Name</span>
            <input
              required
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder={
                formKind === 'price'
                  ? 'e.g. BTC Liquidation Trigger'
                  : 'e.g. Arbitrum Mainnet RPC'
              }
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          {formKind === 'price' ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-300">Pair</span>
                <select
                  value={formTarget}
                  onChange={(e) => {
                    const sym = e.target.value
                    setFormTarget(sym)
                    const live = ticks[sym]?.price
                    if (live) setFormThreshold(String(Number((live * 1.01).toFixed(2))))
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-sm text-white focus:border-emerald-500 focus:outline-none"
                >
                  {SYMBOLS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-300">Condition</span>
                <select
                  value={formCondition}
                  onChange={(e) =>
                    setFormCondition(e.target.value as 'above' | 'below')
                  }
                  className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                >
                  <option value="above">Price Above ≥</option>
                  <option value="below">Price Below ≤</option>
                </select>
              </label>
            </div>
          ) : (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Endpoint URL</span>
              <input
                required
                type="url"
                value={formTarget}
                onChange={(e) => setFormTarget(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
              />
            </label>
          )}

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">
              {formKind === 'price'
                ? 'Trigger Price (USD)'
                : 'Max Healthy Latency (ms)'}
            </span>
            <input
              required
              type="number"
              step="any"
              value={formThreshold}
              onChange={(e) => setFormThreshold(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              Deploy Watchdog
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}

function KpiCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string
  value: string
  sub: string
  accent: 'emerald' | 'rose' | 'amber' | 'sky' | 'slate'
}) {
  const valueColors = {
    emerald: 'text-emerald-400',
    rose: 'text-rose-400',
    amber: 'text-amber-400',
    sky: 'text-sky-400',
    slate: 'text-white',
  }[accent]

  return (
    <div className="rounded-xl border border-slate-800/90 bg-[#0c121e] p-4">
      <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
        {label}
      </div>
      <div className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${valueColors}`}>
        {value}
      </div>
      <div className="mt-1 text-[11px] text-slate-500">{sub}</div>
    </div>
  )
}

function StatusBadge({ status }: { status: Monitor['status'] }) {
  const styles = {
    healthy: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    alerting: 'border-rose-500/50 bg-rose-500/20 text-rose-200 animate-pulse',
    degraded: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    paused: 'border-slate-700 bg-slate-800/70 text-slate-400',
  }[status]

  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${styles}`}
    >
      {status}
    </span>
  )
}
