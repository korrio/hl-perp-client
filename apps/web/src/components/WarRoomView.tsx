import { eq, useLiveQuery } from '@tanstack/react-db'
import {
  CheckCircle2,
  Eye,
  Flame,
  Link2,
  MessageSquarePlus,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  type Incident,
  type WarRoomNote,
  incidentsCollection,
  monitorsCollection,
  notesCollection,
  strategiesCollection,
} from '../lib/collections'
import { useWarRoom } from '../lib/war-room-ws'

interface WarRoomViewProps {
  selectedIncidentId: string | null
  onSelectIncident: (id: string | null) => void
  onDraftStrategyForIncident: (incident: Incident) => void
}

const STATUS_FLOW: Incident['status'][] = [
  'open',
  'investigating',
  'mitigated',
  'resolved',
]

export function WarRoomView({
  selectedIncidentId,
  onSelectIncident,
  onDraftStrategyForIncident,
}: WarRoomViewProps) {
  const { self, peers, ticks, updatePresence } = useWarRoom()
  const [statusFilter, setStatusFilter] = useState<'all' | Incident['status']>('all')
  const [noteText, setNoteText] = useState('')
  const [noteKind, setNoteKind] = useState<WarRoomNote['kind']>('update')
  const createDialogRef = useRef<HTMLDialogElement>(null)
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [newTitle, setNewTitle] = useState('')
  const [newSummary, setNewSummary] = useState('')
  const [newSeverity, setNewSeverity] = useState<Incident['severity']>('high')
  const [newSymbol, setNewSymbol] = useState('BTCUSDT')

  // Cross-collection Live Join in TanStack DB: incidents LEFT JOIN monitors!
  const { data: joinedIncidents = [] } = useLiveQuery((q) =>
    q
      .from({ inc: incidentsCollection })
      .leftJoin({ mon: monitorsCollection }, ({ inc, mon }) =>
        eq(inc.monitor_id, mon.id)
      )
      .select(({ inc, mon }) => ({
        id: inc.id,
        monitor_id: inc.monitor_id,
        title: inc.title,
        summary: inc.summary,
        severity: inc.severity,
        status: inc.status,
        symbol: inc.symbol,
        trigger_value: inc.trigger_value,
        assignee: inc.assignee,
        created_at: inc.created_at,
        updated_at: inc.updated_at,
        monitorName: mon?.name,
        monitorStatus: mon?.status,
      }))
  )

  const sortedIncidents = useMemo(() => {
    const filtered =
      statusFilter === 'all'
        ? joinedIncidents
        : joinedIncidents.filter((i) => i.status === statusFilter)
    return [...filtered].sort((a, b) => b.created_at.localeCompare(a.created_at))
  }, [joinedIncidents, statusFilter])

  const activeIncident = useMemo(() => {
    if (!sortedIncidents.length) return null
    if (selectedIncidentId) {
      const match = sortedIncidents.find((i) => i.id === selectedIncidentId)
      if (match) return match
    }
    return sortedIncidents[0]
  }, [sortedIncidents, selectedIncidentId])

  const activeIncidentId = activeIncident?.id ?? null

  // Broadcast which incident we're currently focused on (Live Presence!)
  useEffect(() => {
    updatePresence({ focusedIncidentId: activeIncidentId })
    return () => {
      updatePresence({ focusedIncidentId: null, typingIncidentId: null })
    }
  }, [activeIncidentId, updatePresence])

  // Live Query: War Room Notes for the selected incident
  const { data: incidentNotes = [] } = useLiveQuery({
    query: (q) => {
      if (!activeIncidentId) return undefined
      return q
        .from({ n: notesCollection })
        .where(({ n }) => eq(n.incident_id, activeIncidentId))
    },
  })

  const sortedNotes = useMemo(
    () => [...incidentNotes].sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [incidentNotes]
  )

  // Live Query: Strategies linked to this incident
  const { data: linkedStrategies = [] } = useLiveQuery({
    query: (q) => {
      if (!activeIncidentId) return undefined
      return q
        .from({ s: strategiesCollection })
        .where(({ s }) => eq(s.incident_id, activeIncidentId))
    },
  })

  // Live Presence: peers viewing or typing in this incident
  const viewers = useMemo(
    () => peers.filter((p) => p.focusedIncidentId === activeIncidentId),
    [peers, activeIncidentId]
  )

  const typingPeers = useMemo(
    () =>
      peers.filter(
        (p) =>
          p.typingIncidentId === activeIncidentId && p.peerId !== self.peerId
      ),
    [peers, activeIncidentId, self.peerId]
  )

  const handleStatusChange = (id: string, nextStatus: Incident['status']) => {
    incidentsCollection.update(id, (draft) => {
      draft.status = nextStatus
      draft.updated_at = new Date().toISOString()
    })
  }

  const handleClaim = (id: string) => {
    incidentsCollection.update(id, (draft) => {
      draft.assignee = self.name
      if (draft.status === 'open') {
        draft.status = 'investigating'
      }
      draft.updated_at = new Date().toISOString()
    })
  }

  const handleTypingChange = (val: string) => {
    setNoteText(val)
    if (!activeIncidentId) return
    updatePresence({ typingIncidentId: val.trim() ? activeIncidentId : null })
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
    typingTimeoutRef.current = setTimeout(() => {
      updatePresence({ typingIncidentId: null })
    }, 2200)
  }

  const handlePostNote = (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeIncidentId || !noteText.trim()) return

    // Optimistic insert via TanStack DB -> Postgres + ElectricSQL
    notesCollection.insert({
      id: `note-${crypto.randomUUID().slice(0, 8)}`,
      incident_id: activeIncidentId,
      author: self.name,
      author_color: self.color,
      kind: noteKind,
      content: noteText.trim(),
      created_at: new Date().toISOString(),
    })

    setNoteText('')
    updatePresence({ typingIncidentId: null })
  }

  const handleCreateManualIncident = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTitle.trim()) return
    const id = `inc-${crypto.randomUUID().slice(0, 8)}`
    const now = new Date().toISOString()
    const sym = newSymbol || null

    incidentsCollection.insert({
      id,
      monitor_id: null,
      title: newTitle.trim(),
      summary: newSummary.trim() || 'Manual incident opened from War Room console.',
      severity: newSeverity,
      status: 'open',
      symbol: sym,
      trigger_value: sym ? (ticks[sym]?.price ?? null) : null,
      assignee: self.name,
      created_at: now,
      updated_at: now,
    })

    onSelectIncident(id)
    setNewTitle('')
    setNewSummary('')
    createDialogRef.current?.close()
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Column: Synced Incident Feed */}
      <aside className="space-y-3 lg:col-span-5 xl:col-span-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-white">Live Incidents</h2>
          <button
            type="button"
            onClick={() => createDialogRef.current?.showModal()}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Declare Incident
          </button>
        </div>

        {/* Status filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {(['all', ...STATUS_FLOW] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] capitalize transition ${
                statusFilter === s
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#0c121e] text-slate-400 hover:text-slate-200'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        {/* Incident List */}
        <div className="space-y-2.5">
          {sortedIncidents.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-[#0c121e] p-6 text-center text-xs text-slate-400">
              No incidents match this filter.
            </div>
          ) : (
            sortedIncidents.map((inc) => {
              const selected = inc.id === activeIncidentId
              const peerCount = peers.filter(
                (p) => p.focusedIncidentId === inc.id
              ).length

              return (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => onSelectIncident(inc.id)}
                  className={`w-full rounded-xl border p-3.5 text-left transition ${
                    selected
                      ? 'border-emerald-500/60 bg-[#101929] shadow-[0_0_24px_rgba(16,185,129,0.08)]'
                      : 'border-slate-800/90 bg-[#0c121e] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <SeverityPill severity={inc.severity} />
                    <IncidentStatusPill status={inc.status} />
                  </div>
                  <h3 className="mt-2 text-sm font-semibold text-white">
                    {inc.title}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-xs text-slate-400">
                    {inc.summary}
                  </p>
                  <div className="mt-3 flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span className="truncate">
                      {inc.monitorName ? `Probe: ${inc.monitorName}` : `Owner: ${inc.assignee}`}
                    </span>
                    <div className="flex items-center gap-2">
                      {inc.symbol ? (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                          {inc.symbol}
                        </span>
                      ) : null}
                      {peerCount > 0 ? (
                        <span className="inline-flex items-center gap-1 text-sky-400">
                          <Eye className="h-3 w-3" /> {peerCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              )
            })
          )}
        </div>
      </aside>

      {/* Right Column: Collaborative War Room Command Center */}
      <section className="lg:col-span-7 xl:col-span-8">
        {!activeIncident ? (
          <div className="flex h-96 flex-col items-center justify-center rounded-2xl border border-slate-800 bg-[#0c121e] p-8 text-center">
            <ShieldCheck className="h-10 w-10 text-emerald-400" />
            <h3 className="mt-3 text-base font-semibold text-white">
              War Room Clear
            </h3>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              No active incident selected. Simulate a breach in the Watchdog Console
              or declare a manual incident to coordinate response.
            </p>
          </div>
        ) : (
          <div className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0c121e] p-5">
            {/* Top Incident Header + Live Viewers */}
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityPill severity={activeIncident.severity} />
                  <IncidentStatusPill status={activeIncident.status} />
                  {activeIncident.symbol ? (
                    <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      {activeIncident.symbol}{' '}
                      {ticks[activeIncident.symbol]
                        ? `· Live $${ticks[activeIncident.symbol].price.toLocaleString()}`
                        : ''}
                    </span>
                  ) : null}
                </div>
                <h2 className="text-lg font-bold text-white">
                  {activeIncident.title}
                </h2>
                <p className="text-xs leading-relaxed text-slate-300">
                  {activeIncident.summary}
                </p>
              </div>

              {/* Live Viewers Presence */}
              <div className="flex flex-col items-end gap-2">
                <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-[#070b12] px-3 py-1">
                  <Eye className="h-3.5 w-3.5 text-sky-400" />
                  <span className="font-mono text-[11px] text-slate-300">
                    {Math.max(viewers.length, 1)} in room
                  </span>
                  <div className="flex -space-x-1.5">
                    {viewers.map((v) => (
                      <span
                        key={v.peerId}
                        title={v.name}
                        style={{
                          borderColor: v.color,
                          color: v.color,
                          backgroundColor: `${v.color}20`,
                        }}
                        className="flex h-5 w-5 items-center justify-center rounded-full border text-[9px] font-bold uppercase"
                      >
                        {v.name.slice(0, 2)}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleClaim(activeIncident.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    {activeIncident.assignee === self.name
                      ? 'Assigned to You'
                      : `Claim (${activeIncident.assignee})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDraftStrategyForIncident(activeIncident)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Link2 className="h-3.5 w-3.5" />
                    Draft Hedge Play
                  </button>
                  <button
                    type="button"
                    onClick={() => incidentsCollection.delete(activeIncident.id)}
                    className="rounded-md border border-slate-800 p-1.5 text-slate-500 hover:border-rose-500/40 hover:text-rose-400"
                    title="Delete incident"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Optimistic Lifecycle Status Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#070b12]/80 px-3.5 py-2.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                Lifecycle State (Optimistic Sync)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {STATUS_FLOW.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => handleStatusChange(activeIncident.id, st)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold capitalize transition ${
                      activeIncident.status === st
                        ? st === 'resolved'
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                          : 'border-amber-400 bg-amber-500/20 text-amber-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st === 'resolved' ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <Flame className="h-3 w-3" />
                    )}
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {/* Linked Strategies (Cross-collection reactive link) */}
            {linkedStrategies.length > 0 ? (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/10 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                    Linked Hedge / Trade Playbooks ({linkedStrategies.length})
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {linkedStrategies.map((st) => (
                    <div
                      key={st.id}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#070b12] px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-white">{st.title}</div>
                        <div className="font-mono text-[11px] text-slate-400">
                          {st.bias} {st.symbol} @ ${st.entry_price.toLocaleString()}
                        </div>
                      </div>
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] uppercase text-emerald-300">
                        {st.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Collaborative Timeline & Post-Mortem Feed */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                  <MessageSquarePlus className="h-4 w-4 text-sky-400" />
                  Collaborative Timeline &amp; Post-Mortem ({sortedNotes.length})
                </h3>
                {typingPeers.length > 0 ? (
                  <span className="animate-pulse font-mono text-[11px] text-sky-300">
                    {typingPeers.map((p) => p.name).join(', ')} typing...
                  </span>
                ) : null}
              </div>

              <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                {sortedNotes.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                    No timeline entries yet. Post an investigation update or post-mortem note below.
                  </div>
                ) : (
                  sortedNotes.map((note) => (
                    <div
                      key={note.id}
                      className="group flex items-start justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#070b12]/90 p-3"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            style={{ color: note.author_color }}
                            className="font-mono text-xs font-semibold"
                          >
                            {note.author}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                              note.kind === 'postmortem'
                                ? 'bg-violet-500/20 text-violet-300'
                                : note.kind === 'action'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-sky-500/15 text-sky-300'
                            }`}
                          >
                            {note.kind}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {new Date(note.created_at).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-slate-200">
                          {note.content}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => notesCollection.delete(note.id)}
                        className="opacity-0 transition group-hover:opacity-100 text-slate-500 hover:text-rose-400"
                        aria-label="Delete note"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Post Note Composer */}
              <form
                onSubmit={handlePostNote}
                className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-[#070b12] p-2.5 sm:flex-row sm:items-center"
              >
                <select
                  value={noteKind}
                  onChange={(e) => setNoteKind(e.target.value as WarRoomNote['kind'])}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="update">Update</option>
                  <option value="action">Action</option>
                  <option value="postmortem">Post-Mortem</option>
                </select>
                <input
                  value={noteText}
                  onChange={(e) => handleTypingChange(e.target.value)}
                  placeholder="Share findings, mitigation steps, or root cause analysis..."
                  className="flex-1 bg-transparent px-2 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!noteText.trim()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Post
                </button>
              </form>
            </div>
          </div>
        )}
      </section>

      {/* Declare Manual Incident Modal */}
      <dialog
        ref={createDialogRef}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-700/90 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        <form onSubmit={handleCreateManualIncident} className="space-y-4 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-sm font-bold text-white">Declare War Room Incident</h3>
            <button
              type="button"
              onClick={() => createDialogRef.current?.close()}
              className="text-xs text-slate-400 hover:text-white"
            >
              Esc
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Incident Title</span>
            <input
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="e.g. Funding Rate Inversion on ETH Perps"
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Severity</span>
              <select
                value={newSeverity}
                onChange={(e) =>
                  setNewSeverity(e.target.value as Incident['severity'])
                }
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-sm text-white"
              >
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-300">Related Pair</span>
              <select
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 font-mono text-sm text-white"
              >
                <option value="BTCUSDT">BTCUSDT</option>
                <option value="ETHUSDT">ETHUSDT</option>
                <option value="SOLUSDT">SOLUSDT</option>
                <option value="BNBUSDT">BNBUSDT</option>
                <option value="">Infra / General</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Summary</span>
            <textarea
              rows={3}
              value={newSummary}
              onChange={(e) => setNewSummary(e.target.value)}
              placeholder="Describe impact, venues affected, or immediate risk..."
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => createDialogRef.current?.close()}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
            >
              Open Incident
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}

function SeverityPill({ severity }: { severity: Incident['severity'] }) {
  const styles = {
    critical: 'border-rose-500/50 bg-rose-500/20 text-rose-200',
    high: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
    medium: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
  }[severity]

  return (
    <span
      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${styles}`}
    >
      {severity}
    </span>
  )
}

function IncidentStatusPill({ status }: { status: Incident['status'] }) {
  const styles = {
    open: 'text-rose-300 bg-rose-500/10 border-rose-500/30',
    investigating: 'text-amber-300 bg-amber-500/10 border-amber-500/30',
    mitigated: 'text-sky-300 bg-sky-500/10 border-sky-500/30',
    resolved: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30',
  }[status]

  return (
    <span
      className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${styles}`}
    >
      {status}
    </span>
  )
}
