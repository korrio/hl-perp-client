import { eq, useLiveQuery } from '@tanstack/react-db'
import { useMutation } from '@tanstack/react-query'
import {
  BookMarked,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import {
  type HlJournalEntry,
  hlJournalCollection,
  hlTripsCollection,
} from '../lib/collections'
import type { HlNetwork } from '../lib/hl-ws'
import { COINS, fmtPct, fmtPx, signedUsd } from '../lib/math'

const TAGS = ['Breakout', 'MeanRev', 'Funding', 'Hedge', 'FOMO', 'Revenge', 'Rule'] as const
const MOODS: { value: HlJournalEntry['mood']; label: string }[] = [
  { value: 'calm', label: 'นิ่ง / ตามแผน' },
  { value: 'confident', label: 'มั่นใจ' },
  { value: 'anxious', label: 'กังวล / รีบ' },
  { value: 'tilted', label: 'หัวร้อน / ไล่ราคา' },
]

interface JournalViewProps {
  network: HlNetwork
  userAddress: string
}

export function JournalView({ network, userAddress }: JournalViewProps) {
  const normUser = userAddress.toLowerCase()
  const [daysFilter, setDaysFilter] = useState<1 | 7 | 30 | 9999>(30)
  const [tagFilter, setTagFilter] = useState<string>('ALL')
  const editorRef = useRef<HTMLDialogElement>(null)

  // Modal state for creating/editing a Journal Entry
  const [editingId, setEditingId] = useState<string | null>(null)
  const [targetKind, setTargetKind] = useState<HlJournalEntry['target_kind']>('plan')
  const [targetKey, setTargetKey] = useState('')
  const [coin, setCoin] = useState('ETH')
  const [tag, setTag] = useState<string>('Breakout')
  const [mood, setMood] = useState<HlJournalEntry['mood']>('calm')
  const [thesis, setThesis] = useState('')
  const [postmortem, setPostmortem] = useState('')
  const [rating, setRating] = useState(4)

  // 1. TanStack DB Cross-Collection Live Join:
  //    hl_trade_trips LEFT JOIN hl_journal_entries (sub-ms in-memory reactive join!)
  //    Note: .select() takes symbolic column refs only (do Number() conversion outside!)
  const { data: joinedTrips = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ tr: hlTripsCollection })
        .leftJoin({ j: hlJournalCollection }, ({ tr, j }) =>
          eq(tr.id, j.target_key)
        )
        .select(({ tr, j }) => ({
          id: tr.id,
          network: tr.network,
          user_address: tr.user_address,
          coin: tr.coin,
          is_long: tr.is_long,
          t0: tr.t0,
          t1: tr.t1,
          max_sz: tr.max_sz,
          entry_px: tr.entry_px,
          exit_px: tr.exit_px,
          gross_pnl: tr.gross_pnl,
          fee: tr.fee,
          funding: tr.funding,
          net_pnl: tr.net_pnl,
          fills_count: tr.fills_count,
          journalId: j?.id,
          journalTag: j?.tag,
          journalMood: j?.mood,
          journalThesis: j?.thesis,
          journalPostmortem: j?.postmortem,
          journalRating: j?.rating,
        })),
  })

  // 2. Standalone / Position Journal Notes (ElectricSQL synced)
  const { data: allJournal = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ j: hlJournalCollection })
        .where(({ j }) => eq(j.user_address, normUser)),
  })

  // Sync Hyperliquid fills -> Postgres -> ElectricSQL via Eden!
  const syncTripsMutation = useMutation({
    mutationFn: async () => {
      if (!/^0x[0-9a-fA-F]{40}$/.test(userAddress)) {
        throw new Error('ใส่ที่อยู่กระเป๋าจริง (0x…) ในหน้าตั้งค่าเพื่อซิงก์ fills จาก Hyperliquid')
      }
      const { data, error } = await api.api.hl.trips.sync.post({
        network,
        user: userAddress,
        days: daysFilter === 9999 ? 180 : daysFilter,
      })
      if (error || !data || 'error' in data) {
        throw new Error('ซิงก์ประวัติไม่สำเร็จ')
      }
      await hlTripsCollection.utils.awaitTxId(data.txid)
      return data
    },
  })

  const filteredTrips = useMemo(() => {
    const cutoff = daysFilter === 9999 ? 0 : Date.now() - daysFilter * 86_400_000
    return joinedTrips
      .map((t) => ({
        ...t,
        t0Ms: Number(t.t0),
        t1Ms: Number(t.t1),
      }))
      .filter(
        (t) =>
          t.network === network &&
          t.user_address === normUser &&
          t.t1Ms >= cutoff &&
          (tagFilter === 'ALL' || t.journalTag === tagFilter)
      )
      .sort((a, b) => b.t1Ms - a.t1Ms)
  }, [joinedTrips, network, normUser, daysFilter, tagFilter])

  const standaloneNotes = useMemo(() => {
    return allJournal
      .filter(
        (j) =>
          j.network === network &&
          j.target_kind !== 'trip' &&
          (tagFilter === 'ALL' || j.tag === tagFilter)
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }, [allJournal, network, tagFilter])

  // Re-enabled & upgraded Analytics Summary (was `if (false)` in original hltrade2!)
  const summary = useMemo(() => {
    const n = filteredTrips.length
    const wins = filteredTrips.filter((t) => t.net_pnl > 0)
    const losses = filteredTrips.filter((t) => t.net_pnl <= 0)
    const sum = (fn: (t: (typeof filteredTrips)[number]) => number) =>
      filteredTrips.reduce((a, t) => a + fn(t), 0)
    const net = sum((t) => t.net_pnl)
    const gross = sum((t) => t.gross_pnl)
    const fee = sum((t) => t.fee)
    const funding = sum((t) => t.funding)
    const winRate = n > 0 ? (wins.length / n) * 100 : 0
    const avgWin = wins.length ? wins.reduce((a, t) => a + t.net_pnl, 0) / wins.length : 0
    const avgLoss = losses.length
      ? losses.reduce((a, t) => a + t.net_pnl, 0) / losses.length
      : 0
    return {
      n,
      wins: wins.length,
      losses: losses.length,
      net,
      gross,
      fee,
      funding,
      winRate,
      avgWin,
      avgLoss,
    }
  }, [filteredTrips])

  const openNewNote = () => {
    setEditingId(null)
    setTargetKind('position')
    setTargetKey('ETH')
    setCoin('ETH')
    setTag('Rule')
    setMood('calm')
    setThesis('')
    setPostmortem('')
    setRating(4)
    editorRef.current?.showModal()
  }

  const openTripJournal = (trip: (typeof filteredTrips)[number]) => {
    setEditingId(trip.journalId ?? null)
    setTargetKind('trip')
    setTargetKey(trip.id)
    setCoin(trip.coin)
    setTag(trip.journalTag ?? 'Breakout')
    setMood((trip.journalMood as HlJournalEntry['mood']) ?? 'calm')
    setThesis(trip.journalThesis ?? '')
    setPostmortem(trip.journalPostmortem ?? '')
    setRating(trip.journalRating ?? 4)
    editorRef.current?.showModal()
  }

  const handleSaveJournal = (e: React.FormEvent) => {
    e.preventDefault()
    if (!thesis.trim()) return

    const now = new Date().toISOString()
    if (editingId) {
      // Optimistic update via TanStack DB -> Eden + ElectricSQL txid
      hlJournalCollection.update(editingId, (draft) => {
        draft.tag = tag
        draft.mood = mood
        draft.thesis = thesis.trim()
        draft.postmortem = postmortem.trim()
        draft.rating = rating
        draft.updated_at = now
      })
    } else {
      // Optimistic insert via TanStack DB -> Eden + ElectricSQL txid
      hlJournalCollection.insert({
        id: `jrn-${crypto.randomUUID().slice(0, 8)}`,
        network,
        user_address: normUser,
        coin,
        target_kind: targetKind,
        target_key: targetKind === 'position' ? coin : targetKey || `plan-${Date.now()}`,
        tag,
        mood,
        thesis: thesis.trim(),
        postmortem: postmortem.trim(),
        rating,
        created_at: now,
        updated_at: now,
      })
    }

    editorRef.current?.close()
  }

  return (
    <div className="space-y-5 pb-20 md:pb-8">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">
            HyperTradeJournal · Local-First Sync
          </h2>
          <p className="text-xs text-slate-400">
            เก็บประวัติเทรดถาวรใน Postgres + ซิงก์โน้ตข้ามอุปกรณ์ทันทีผ่าน ElectricSQL &amp; TanStack DB
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncTripsMutation.isPending}
            onClick={() => syncTripsMutation.mutate()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncTripsMutation.isPending ? 'animate-spin' : ''}`}
            />
            ซิงก์ Fills จาก Hyperliquid
          </button>
          <button
            type="button"
            onClick={openNewNote}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            จดกฎ / แผนเทรด
          </button>
        </div>
      </div>

      {syncTripsMutation.isError ? (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {syncTripsMutation.error instanceof Error
            ? syncTripsMutation.error.message
            : 'ซิงก์ไม่สำเร็จ'}
        </p>
      ) : syncTripsMutation.isSuccess ? (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          ซิงก์สำเร็จ: พบ {syncTripsMutation.data.syncedCount} Round-Trips (จาก{' '}
          {syncTripsMutation.data.rawFillsCount} fills) — อัปเดตเข้า TanStack DB เรียบร้อย!
        </p>
      ) : null}

      {/* Period & Tag Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-slate-800 bg-[#0d1422] p-0.5 text-xs">
          {(
            [
              [1, '1 วัน'],
              [7, '7 วัน'],
              [30, '30 วัน'],
              [9999, 'ทั้งหมด'],
            ] as const
          ).map(([d, label]) => (
            <button
              key={d}
              type="button"
              onClick={() => setDaysFilter(d)}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                daysFilter === d
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1">
          {['ALL', ...TAGS].map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTagFilter(t)}
              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] transition ${
                tagFilter === t
                  ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#0d1422] text-slate-400 hover:text-slate-200'
              }`}
            >
              {t === 'ALL' ? 'ทุก Tag' : `#${t}`}
            </button>
          ))}
        </div>
      </div>

      {/* Re-Enabled Analytics Summary Card (Reactive TanStack DB Aggregation) */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <span className="text-xs font-semibold text-slate-400">
              สรุปผลงาน ({daysFilter === 9999 ? 'ทั้งหมด' : `${daysFilter} วันล่าสุด`})
            </span>
            <span className="ml-2 font-mono text-xs text-slate-500">
              {summary.n} เทรด
            </span>
          </div>
          <div
            className={`font-mono text-xl font-bold tabular-nums ${
              summary.net >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {signedUsd(summary.net)}
            <span className="ml-1.5 text-[11px] font-normal text-slate-400">
              สุทธิหลัง Fee + Funding
            </span>
          </div>
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-3 font-mono text-xs sm:grid-cols-4">
          <Stat label="ชนะ / แพ้" value={`${summary.wins} / ${summary.losses}`} />
          <Stat
            label="อัตราชนะ (Win Rate)"
            value={summary.n ? fmtPct(summary.winRate) : '—'}
            tone={summary.winRate >= 50 ? 'emerald' : 'amber'}
          />
          <Stat
            label="เฉลี่ยตอนชนะ"
            value={summary.wins ? signedUsd(summary.avgWin) : '—'}
            tone="emerald"
          />
          <Stat
            label="เฉลี่ยตอนแพ้"
            value={summary.losses ? signedUsd(summary.avgLoss) : '—'}
            tone="rose"
          />
          <Stat label="กำไรจากราคา (Gross)" value={signedUsd(summary.gross)} />
          <Stat label="ค่าธรรมเนียมรวม" value={signedUsd(-summary.fee)} tone="rose" />
          <Stat
            label="Funding รวม"
            value={signedUsd(summary.funding)}
            tone={summary.funding >= 0 ? 'emerald' : 'rose'}
          />
          <Stat
            label="เฉลี่ยต่อเทรด"
            value={summary.n ? signedUsd(summary.net / summary.n) : '—'}
            tone={summary.net >= 0 ? 'emerald' : 'rose'}
          />
        </dl>
      </section>

      {/* Active Rules & Position Notes */}
      {standaloneNotes.length > 0 ? (
        <section className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            กฎและแผนเทรดที่ปักหมุดไว้ ({standaloneNotes.length})
          </h3>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {standaloneNotes.map((note) => (
              <div
                key={note.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-emerald-500/25 bg-[#0c1420] p-3.5 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-bold text-white">
                      {note.coin}
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                      #{note.tag}
                    </span>
                    <span className="text-slate-500">{note.target_kind}</span>
                  </div>
                  <p className="text-slate-200 leading-relaxed">{note.thesis}</p>
                </div>
                <button
                  type="button"
                  onClick={() => hlJournalCollection.delete(note.id)}
                  className="text-slate-500 hover:text-rose-400"
                  aria-label="ลบโน้ต"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Closed Trips Joined with Journal Entries */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          ประวัติโพซิชันที่ปิดแล้ว + Post-Mortem ({filteredTrips.length})
        </h3>
        {filteredTrips.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-[#0d1422] p-6 text-center text-xs text-slate-400">
            ยังไม่มีประวัติเทรดในช่วงเวลานี้ — กดปุ่ม "ซิงก์ Fills จาก Hyperliquid" ด้านบนเพื่อดึงประวัติเข้า Postgres
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTrips.map((t) => {
              const durationMin = Math.max(1, Math.round((t.t1Ms - t.t0Ms) / 60_000))
              const durLabel =
                durationMin < 60
                  ? `${durationMin} นาที`
                  : durationMin < 1440
                    ? `${(durationMin / 60).toFixed(1)} ชม.`
                    : `${(durationMin / 1440).toFixed(1)} วัน`

              return (
                <article
                  key={t.id}
                  className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-white">
                        {t.coin}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          t.is_long
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {t.is_long ? 'LONG' : 'SHORT'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {new Date(t.t1Ms).toLocaleString('th-TH', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}{' '}
                        · ถือ {durLabel}
                      </span>
                    </div>

                    <div
                      className={`font-mono text-base font-bold tabular-nums ${
                        t.net_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {signedUsd(t.net_pnl)}
                    </div>
                  </div>

                  <dl className="grid grid-cols-3 gap-2 rounded-xl border border-slate-800/80 bg-[#070b12] p-2.5 font-mono text-[11px] sm:grid-cols-6">
                    <Stat label="ขนาด" value={`${t.max_sz} ${t.coin}`} />
                    <Stat label="เข้าเฉลี่ย" value={`$${fmtPx(t.entry_px)}`} />
                    <Stat label="ออกเฉลี่ย" value={`$${fmtPx(t.exit_px)}`} />
                    <Stat label="จากราคา" value={signedUsd(t.gross_pnl)} />
                    <Stat label="Fee" value={signedUsd(-t.fee)} tone="rose" />
                    <Stat label="Funding" value={signedUsd(t.funding)} />
                  </dl>

                  {/* Joined Journal Note */}
                  {t.journalId ? (
                    <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-800 bg-[#0a101b] p-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                            #{t.journalTag}
                          </span>
                          <span className="text-slate-400">อารมณ์: {t.journalMood}</span>
                          <span className="inline-flex items-center gap-0.5 text-amber-300">
                            {Array.from({ length: t.journalRating ?? 3 }).map((_, idx) => (
                              <Star key={idx} className="h-3 w-3 fill-amber-300" />
                            ))}
                          </span>
                        </div>
                        <p className="text-slate-200">
                          <strong className="text-slate-400">แผน:</strong> {t.journalThesis}
                        </p>
                        {t.journalPostmortem ? (
                          <p className="text-slate-300">
                            <strong className="text-violet-300">Post-mortem:</strong>{' '}
                            {t.journalPostmortem}
                          </p>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        onClick={() => openTripJournal(t)}
                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        แก้ไขโน้ต
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openTripJournal(t)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                    >
                      <BookMarked className="h-3.5 w-3.5" />
                      เขียน Post-Mortem / แปะ Tag ให้ไม้นี้
                    </button>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* Journal Editor Modal */}
      <dialog
        ref={editorRef}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        <form onSubmit={handleSaveJournal} className="space-y-4 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h3 className="text-sm font-bold text-white">
              {editingId ? 'แก้ไขบันทึกเทรด' : 'จดบันทึกใน HyperTradeJournal'}
            </h3>
            <button
              type="button"
              onClick={() => editorRef.current?.close()}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {targetKind !== 'trip' ? (
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className="text-xs text-slate-300">เหรียญ</span>
                <select
                  value={coin}
                  onChange={(e) => setCoin(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white"
                >
                  {COINS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs text-slate-300">ประเภท</span>
                <select
                  value={targetKind}
                  onChange={(e) =>
                    setTargetKind(e.target.value as HlJournalEntry['target_kind'])
                  }
                  className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 text-xs text-white"
                >
                  <option value="position">ปักหมุดบนการ์ดโพซิชัน</option>
                  <option value="plan">แผนเทรดทั่วไป</option>
                </select>
              </label>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="text-xs text-slate-300">Tag</span>
              <select
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white"
              >
                {TAGS.map((t) => (
                  <option key={t} value={t}>
                    #{t}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-xs text-slate-300">สภาพอารมณ์</span>
              <select
                value={mood}
                onChange={(e) => setMood(e.target.value as HlJournalEntry['mood'])}
                className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 text-xs text-white"
              >
                {MOODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs text-slate-300">เหตุผล / กฎของไม้นี้ (Thesis)</span>
            <textarea
              required
              rows={2}
              value={thesis}
              onChange={(e) => setThesis(e.target.value)}
              placeholder="เข้าเพราะอะไร? จุดยอมแพ้อยู่ตรงไหน?"
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs text-slate-300">บทเรียนหลังปิดไม้ (Post-Mortem)</span>
            <textarea
              rows={2}
              value={postmortem}
              onChange={(e) => setPostmortem(e.target.value)}
              placeholder="ทำตามแผนไหม? รอบหน้าควรปรับอะไร?"
              className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <div className="space-y-1">
            <span className="text-xs text-slate-300">คะแนนวินัย (1–5)</span>
            <div className="flex gap-1.5">
              {[1, 2, 3, 4, 5].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRating(r)}
                  className={`flex h-8 w-8 items-center justify-center rounded-lg border font-mono text-xs font-bold ${
                    rating >= r
                      ? 'border-amber-400 bg-amber-500/20 text-amber-300'
                      : 'border-slate-800 bg-slate-900 text-slate-500'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => editorRef.current?.close()}
              className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
            >
              บันทึก (Optimistic Sync)
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'emerald' | 'rose' | 'amber'
}) {
  const cls =
    tone === 'emerald'
      ? 'text-emerald-300'
      : tone === 'rose'
        ? 'text-rose-300'
        : tone === 'amber'
          ? 'text-amber-300'
          : 'text-slate-100'
  return (
    <div>
      <dt className="text-[10px] text-slate-500">{label}</dt>
      <dd className={`mt-0.5 font-semibold tabular-nums ${cls}`}>{value}</dd>
    </div>
  )
}
