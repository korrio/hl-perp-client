import { useLiveQuery } from '@tanstack/react-db'
import {
  ArrowDownRight,
  ArrowUpRight,
  Flame,
  MousePointer2,
  Plus,
  Shield,
  ThumbsUp,
  Trash2,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  type Incident,
  type Strategy,
  incidentsCollection,
  strategiesCollection,
} from '../lib/collections'
import { useWarRoom } from '../lib/war-room-ws'

const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] as const

interface StrategyBoardViewProps {
  draftIncident: Incident | null
  onClearDraftIncident: () => void
  onOpenIncident: (incidentId: string) => void
}

export function StrategyBoardView({
  draftIncident,
  onClearDraftIncident,
  onOpenIncident,
}: StrategyBoardViewProps) {
  const { self, remoteCursors, ticks, sendCursor } = useWarRoom()
  const boardRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)

  const [biasFilter, setBiasFilter] = useState<'ALL' | Strategy['bias']>('ALL')
  const [formTitle, setFormTitle] = useState('')
  const [formSymbol, setFormSymbol] = useState('BTCUSDT')
  const [formBias, setFormBias] = useState<Strategy['bias']>('LONG')
  const [formEntry, setFormEntry] = useState('96000')
  const [formTarget, setFormTarget] = useState('102000')
  const [formStop, setFormStop] = useState('93500')
  const [formThesis, setFormThesis] = useState('')
  const [formIncidentId, setFormIncidentId] = useState<string>('')

  // Live Queries via TanStack DB (synced from Postgres via ElectricSQL)
  const { data: strategies = [] } = useLiveQuery((q) =>
    q.from({ s: strategiesCollection })
  )

  const { data: incidents = [] } = useLiveQuery((q) =>
    q.from({ inc: incidentsCollection })
  )

  const incidentById = useMemo(() => {
    const map = new Map<string, Incident>()
    for (const inc of incidents) map.set(inc.id, inc)
    return map
  }, [incidents])

  // Auto-open modal pre-filled when jumping from an Incident in War Room
  useEffect(() => {
    if (!draftIncident) return
    const sym = draftIncident.symbol ?? 'BTCUSDT'
    const live = ticks[sym]?.price ?? draftIncident.trigger_value ?? 96000
    setFormTitle(`Hedge Plan: ${draftIncident.title.slice(0, 42)}`)
    setFormSymbol(sym)
    setFormBias('HEDGE')
    setFormEntry(String(Number(live.toFixed(2))))
    setFormTarget(String(Number((live * 0.94).toFixed(2))))
    setFormStop(String(Number((live * 1.03).toFixed(2))))
    setFormThesis(`Protective hedge playbook linked to incident "${draftIncident.title}".`)
    setFormIncidentId(draftIncident.id)
    dialogRef.current?.showModal()
    onClearDraftIncident()
  }, [draftIncident, ticks, onClearDraftIncident])

  const filteredStrategies = useMemo(() => {
    const list =
      biasFilter === 'ALL'
        ? strategies
        : strategies.filter((s) => s.bias === biasFilter)
    return [...list].sort((a, b) => b.votes - a.votes || b.created_at.localeCompare(a.created_at))
  }, [strategies, biasFilter])

  // Track pointer over the Strategy Whiteboard and broadcast normalized coordinates (0..100%)
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = boardRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * 100
    const y = ((e.clientY - rect.top) / rect.height) * 100
    sendCursor({
      x: Math.max(0, Math.min(100, Number(x.toFixed(2)))),
      y: Math.max(0, Math.min(100, Number(y.toFixed(2)))),
      board: 'strategies',
    })
  }

  const handlePointerLeave = () => {
    sendCursor(null)
  }

  const openNewStrategyModal = () => {
    const sym = 'BTCUSDT'
    const live = ticks[sym]?.price ?? 96400
    setFormTitle('')
    setFormSymbol(sym)
    setFormBias('LONG')
    setFormEntry(String(Number(live.toFixed(2))))
    setFormTarget(String(Number((live * 1.05).toFixed(2))))
    setFormStop(String(Number((live * 0.97).toFixed(2))))
    setFormThesis('')
    setFormIncidentId('')
    dialogRef.current?.showModal()
  }

  const handleSymbolChange = (sym: string) => {
    setFormSymbol(sym)
    const live = ticks[sym]?.price
    if (!live) return
    setFormEntry(String(Number(live.toFixed(2))))
    if (formBias === 'LONG') {
      setFormTarget(String(Number((live * 1.05).toFixed(2))))
      setFormStop(String(Number((live * 0.97).toFixed(2))))
    } else {
      setFormTarget(String(Number((live * 0.95).toFixed(2))))
      setFormStop(String(Number((live * 1.03).toFixed(2))))
    }
  }

  const handleCreateStrategy = (e: React.FormEvent) => {
    e.preventDefault()
    if (!formTitle.trim()) return

    const now = new Date().toISOString()
    strategiesCollection.insert({
      id: `strat-${crypto.randomUUID().slice(0, 8)}`,
      incident_id: formIncidentId || null,
      title: formTitle.trim(),
      symbol: formSymbol,
      bias: formBias,
      entry_price: Number(formEntry) || 0,
      target_price: Number(formTarget) || 0,
      stop_loss: Number(formStop) || 0,
      thesis: formThesis.trim() || 'Team strategy card shared in AegisRoom.',
      status: 'active',
      votes: 1,
      author: self.name,
      created_at: now,
      updated_at: now,
    })

    dialogRef.current?.close()
  }

  const handleUpvote = (s: Strategy) => {
    strategiesCollection.update(s.id, (draft) => {
      draft.votes = s.votes + 1
      draft.updated_at = new Date().toISOString()
    })
  }

  const handleStatusChange = (s: Strategy, status: Strategy['status']) => {
    strategiesCollection.update(s.id, (draft) => {
      draft.status = status
      draft.updated_at = new Date().toISOString()
    })
  }

  const activeBoardCursors = useMemo(
    () => remoteCursors.filter((c) => c.board === 'strategies'),
    [remoteCursors]
  )

  return (
    <div
      ref={boardRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="war-room-grid relative min-h-[640px] rounded-2xl border border-slate-800/90 bg-[#080d16] p-5"
    >
      {/* Multiplayer Cursors Overlay (Elysia WS Presence) */}
      <div className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-2xl">
        {activeBoardCursors.map((c) => (
          <div
            key={c.peerId}
            style={{
              left: `${c.x}%`,
              top: `${c.y}%`,
              transition: 'left 70ms linear, top 70ms linear',
            }}
            className="absolute -translate-x-1 -translate-y-1"
          >
            <MousePointer2
              className="h-4 w-4 drop-shadow"
              style={{ color: c.color, fill: c.color }}
            />
            <span
              style={{ backgroundColor: c.color }}
              className="ml-3 -mt-1 inline-block rounded-full px-2 py-0.5 font-mono text-[10px] font-bold text-slate-950 shadow"
            >
              {c.name}
            </span>
          </div>
        ))}
      </div>

      {/* Board Toolbar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">
              Collaborative Strategy Whiteboard
            </h2>
            <p className="text-xs text-slate-400">
              Live crypto R:R evaluation · Optimistic team voting · Multiplayer cursors
            </p>
          </div>

          <div className="flex rounded-lg border border-slate-800 bg-[#0c121e] p-0.5 text-xs">
            {(['ALL', 'LONG', 'SHORT', 'HEDGE'] as const).map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setBiasFilter(b)}
                className={`rounded-md px-2.5 py-1 font-mono text-[11px] font-semibold transition ${
                  biasFilter === b
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {b}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={openNewStrategyModal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.2)] transition hover:bg-emerald-400"
        >
          <Plus className="h-4 w-4" />
          New Strategy Card
        </button>
      </div>

      {/* Strategy Cards Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filteredStrategies.map((s) => {
          const liveTick = ticks[s.symbol]
          const livePrice = liveTick?.price ?? null
          const isLong = s.bias === 'LONG'

          // Compute Risk:Reward and Live Unrealized % from Entry
          const reward = Math.abs(s.target_price - s.entry_price)
          const risk = Math.abs(s.entry_price - s.stop_loss)
          const rr = risk > 0 ? reward / risk : 0

          const livePnlPct =
            livePrice && s.entry_price > 0
              ? ((isLong ? livePrice - s.entry_price : s.entry_price - livePrice) /
                  s.entry_price) *
                100
              : null

          const linkedIncident = s.incident_id
            ? incidentById.get(s.incident_id)
            : null

          return (
            <article
              key={s.id}
              className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#0c121e]/95 p-4 shadow-lg backdrop-blur-sm transition hover:border-slate-700"
            >
              <div>
                {/* Header */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <BiasBadge bias={s.bias} />
                    <span className="rounded border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                      {s.symbol}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      R:R {rr.toFixed(2)}x
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleUpvote(s)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20 active:scale-95"
                    title="Optimistic upvote synced to Postgres via ElectricSQL"
                  >
                    <ThumbsUp className="h-3.5 w-3.5" />
                    <span className="tabular-nums">{s.votes}</span>
                  </button>
                </div>

                <h3 className="mt-2.5 text-sm font-bold text-white">{s.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                  {s.thesis}
                </p>

                {/* Live Price vs Plan Levels */}
                <div className="mt-3.5 rounded-lg border border-slate-800 bg-[#070b12] p-3 font-mono">
                  <div className="mb-2 flex items-center justify-between border-b border-slate-800/80 pb-2 text-[11px]">
                    <span className="text-slate-400">Live Market</span>
                    <div className="flex items-center gap-2">
                      <span className="font-bold tabular-nums text-white">
                        {livePrice ? `$${livePrice.toLocaleString()}` : '—'}
                      </span>
                      {livePnlPct !== null ? (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                            livePnlPct >= 0
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {livePnlPct >= 0 ? '+' : ''}
                          {livePnlPct.toFixed(2)}% vs entry
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div>
                      <div className="text-[10px] uppercase text-slate-500">Entry</div>
                      <div className="mt-0.5 text-xs font-semibold tabular-nums text-slate-200">
                        ${s.entry_price.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-emerald-500">
                        Target
                      </div>
                      <div className="mt-0.5 text-xs font-semibold tabular-nums text-emerald-300">
                        ${s.target_price.toLocaleString()}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase text-rose-500">Stop</div>
                      <div className="mt-0.5 text-xs font-semibold tabular-nums text-rose-300">
                        ${s.stop_loss.toLocaleString()}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Linked Incident Chip */}
                {linkedIncident ? (
                  <button
                    type="button"
                    onClick={() => onOpenIncident(linkedIncident.id)}
                    className="mt-3 flex w-full items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-left text-[11px] text-amber-200 hover:bg-amber-500/20"
                  >
                    <Flame className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <span className="truncate">
                      Linked Incident: {linkedIncident.title}
                    </span>
                  </button>
                ) : null}
              </div>

              {/* Footer: Author + Status Switcher + Delete */}
              <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-3">
                <span className="font-mono text-[11px] text-slate-400">
                  by <strong className="text-slate-200">{s.author}</strong>
                </span>

                <div className="flex items-center gap-1.5">
                  <select
                    value={s.status}
                    onChange={(e) =>
                      handleStatusChange(s, e.target.value as Strategy['status'])
                    }
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="draft">draft</option>
                    <option value="active">active</option>
                    <option value="executed">executed</option>
                    <option value="invalidated">invalidated</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => strategiesCollection.delete(s.id)}
                    className="rounded-md border border-slate-800 p-1.5 text-slate-500 hover:border-rose-500/40 hover:text-rose-400"
                    aria-label={`Delete ${s.title}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </article>
          )
        })}
      </div>

      {/* Create Strategy Dialog */}
      <dialog
        ref={dialogRef}
        className="m-auto w-full max-w-lg rounded-2xl border border-slate-700/90 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        <form onSubmit={handleCreateStrategy} className="space-y-4 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-sm font-bold text-white">
              New Collaborative Strategy Card
            </h3>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="text-xs text-slate-400 hover:text-white"
            >
              Esc
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Setup Title</span>
            <input
              required
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="e.g. BTC Post-CPI Range Reclaim"
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Symbol</span>
              <select
                value={formSymbol}
                onChange={(e) => handleSymbolChange(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-sm text-white"
              >
                {SYMBOLS.map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Bias</span>
              <select
                value={formBias}
                onChange={(e) => setFormBias(e.target.value as Strategy['bias'])}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-sm text-white"
              >
                <option value="LONG">LONG</option>
                <option value="SHORT">SHORT</option>
                <option value="HEDGE">HEDGE</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Entry ($)</span>
              <input
                required
                type="number"
                step="any"
                value={formEntry}
                onChange={(e) => setFormEntry(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-emerald-300">Target ($)</span>
              <input
                required
                type="number"
                step="any"
                value={formTarget}
                onChange={(e) => setFormTarget(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-rose-300">Stop Loss ($)</span>
              <input
                required
                type="number"
                step="any"
                value={formStop}
                onChange={(e) => setFormStop(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">
              Link to Incident (optional)
            </span>
            <select
              value={formIncidentId}
              onChange={(e) => setFormIncidentId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-xs text-white"
            >
              <option value="">None (Standalone Setup)</option>
              {incidents.map((inc) => (
                <option key={inc.id} value={inc.id}>
                  [{inc.status.toUpperCase()}] {inc.title}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">
              Thesis &amp; Execution Plan
            </span>
            <textarea
              rows={3}
              value={formThesis}
              onChange={(e) => setFormThesis(e.target.value)}
              placeholder="Outline entry trigger, invalidation level, and risk sizing..."
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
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
              Publish to Board
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}

function BiasBadge({ bias }: { bias: Strategy['bias'] }) {
  if (bias === 'LONG') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
        <ArrowUpRight className="h-3 w-3" /> LONG
      </span>
    )
  }
  if (bias === 'SHORT') {
    return (
      <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-300">
        <ArrowDownRight className="h-3 w-3" /> SHORT
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-violet-300">
      <Shield className="h-3 w-3" /> HEDGE
    </span>
  )
}
