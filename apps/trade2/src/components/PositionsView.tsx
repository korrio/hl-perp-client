import { eq, useLiveQuery } from '@tanstack/react-db'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BookOpen,
  RefreshCw,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { hlJournalCollection } from '../lib/collections'
import type { HlClientInstance, HlResponseStatus } from '../lib/hl.d'
import type { HlAssetCtx, HlNetwork, HlUniverseAsset } from '../lib/hl-ws'
import { fmtPx, fmtUsd, signedUsd } from '../lib/math'
import { PositionRoomMeter } from './LiquidationMeters'

export interface HlRawPosition {
  coin: string
  szi: string
  entryPx: string
  positionValue: string
  unrealizedPnl: string
  returnOnEquity: string
  marginUsed: string
  liquidationPx: string | null
  leverage?: { type: string; value: number }
  cumFunding?: { sinceOpen: string }
}

export interface HlRawOrder {
  oid: number
  coin: string
  side: string
  sz: string
  limitPx: string
  triggerPx?: string
  isTrigger?: boolean
  reduceOnly?: boolean
  orderType: string
}

interface PositionsViewProps {
  network: HlNetwork
  userAddress: string
  readOnly: boolean
  positions: HlRawPosition[]
  orders: HlRawOrder[]
  mids: Record<string, number>
  ctxByCoin: Record<string, HlAssetCtx>
  universeByCoin: Record<string, HlUniverseAsset>
  accountValue: number
  freeUsd: number
  hlClient: HlClientInstance | null
  isFetchingAccount: boolean
  onRefreshAccount: () => void
  onOpenJournalTab: () => void
}

export function PositionsView({
  network,
  userAddress,
  readOnly,
  positions,
  orders,
  mids,
  ctxByCoin,
  universeByCoin,
  accountValue,
  freeUsd,
  hlClient,
  isFetchingAccount,
  onRefreshAccount,
  onOpenJournalTab,
}: PositionsViewProps) {
  const queryClient = useQueryClient()
  const portfolioDialogRef = useRef<HTMLDialogElement>(null)
  const [portfolioOpen, setPortfolioOpen] = useState(false)
  const [statusBanner, setStatusBanner] = useState<HlResponseStatus[] | null>(null)

  const normUser = userAddress.toLowerCase()

  // TanStack DB Live Query: load synced position notes to join with live HL positions!
  const { data: positionNotes = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ j: hlJournalCollection })
        .where(({ j }) => eq(j.user_address, normUser)),
  })

  const notesByCoin = useMemo(() => {
    const map = new Map<string, (typeof positionNotes)[number]>()
    for (const n of positionNotes) {
      if (n.network === network && n.target_kind === 'position') {
        const existing = map.get(n.coin)
        if (!existing || n.created_at > existing.created_at) {
          map.set(n.coin, n)
        }
      }
    }
    return map
  }, [positionNotes, network])

  // Cached Portfolio Details (replaces hltrade2's 6 uncached fetches on every click!)
  const portfolioDetailsQuery = useQuery({
    queryKey: ['hl-portfolio-details', network, userAddress],
    enabled: portfolioOpen && /^0x[0-9a-fA-F]{40}$/.test(userAddress),
    staleTime: 20_000,
    queryFn: async () => {
      const { data, error } = await api.api.hl['portfolio-details'].get({
        query: { network, user: userAddress },
      })
      if (error || !data || 'error' in data) {
        throw new Error('โหลดรายละเอียดพอร์ตไม่สำเร็จ')
      }
      return data
    },
  })

  const closeMutation = useMutation({
    mutationFn: async ({ pos, frac }: { pos: HlRawPosition; frac: number }) => {
      if (!hlClient?.signer) throw new Error('ต้องใส่กุญแจ Agent ก่อนปิดโพซิชัน')
      const meta = universeByCoin[pos.coin]
      const liveMid = mids[pos.coin]
      if (!meta || !liveMid) throw new Error('ยังไม่มีราคากลางสำหรับ ' + pos.coin)

      const szi = Number(pos.szi)
      const isLong = szi > 0
      const sz =
        frac === 1
          ? Math.abs(szi)
          : window.HL.roundSz(Math.abs(szi) * frac, meta.szDecimals)
      const action = window.HL.buildClose({
        asset: meta.assetIndex,
        posIsLong: isLong,
        sz,
        mid: liveMid,
        slippage: 0.01,
        szDecimals: meta.szDecimals,
      })
      const res = await hlClient.exchange(action)
      return window.HL.describeResponse(res)
    },
    onSuccess: (res) => {
      setStatusBanner(res)
      void queryClient.invalidateQueries({ queryKey: ['hl-account'] })
    },
    onError: (err) => {
      setStatusBanner([
        { ok: false, kind: 'error', th: String(err instanceof Error ? err.message : err), en: '' },
      ])
    },
  })

  const cancelMutation = useMutation({
    mutationFn: async (order: HlRawOrder) => {
      if (!hlClient?.signer) throw new Error('ต้องใส่กุญแจ Agent ก่อนยกเลิกคำสั่ง')
      const meta = universeByCoin[order.coin]
      if (!meta) throw new Error('ไม่พบข้อมูลเหรียญ ' + order.coin)
      const res = await hlClient.exchange(
        window.HL.cancelAction([{ asset: meta.assetIndex, oid: order.oid }])
      )
      return window.HL.describeResponse(res)
    },
    onSuccess: (res) => {
      setStatusBanner(res)
      void queryClient.invalidateQueries({ queryKey: ['hl-account'] })
    },
  })

  // Compute live total Unrealized PnL using real-time WS mids
  const totalUpnl = useMemo(() => {
    return positions.reduce((sum, p) => {
      const szi = Number(p.szi)
      const entry = Number(p.entryPx)
      const liveMid = mids[p.coin]
      if (liveMid && Number.isFinite(entry)) {
        return sum + (liveMid - entry) * szi
      }
      return sum + (Number(p.unrealizedPnl) || 0)
    }, 0)
  }, [positions, mids])

  const openPortfolioSheet = () => {
    setPortfolioOpen(true)
    portfolioDialogRef.current?.showModal()
  }

  return (
    <div className="space-y-5 pb-20 md:pb-8">
      {/* Account Summary Strip */}
      <div className="grid grid-cols-3 gap-2.5">
        <button
          type="button"
          onClick={openPortfolioSheet}
          className="rounded-xl border border-slate-800 bg-[#0d1422] p-3.5 text-left transition hover:border-emerald-500/40"
        >
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>เงินในบัญชี</span>
            <Wallet className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-white sm:text-lg">
            {Number.isFinite(accountValue) ? fmtUsd(accountValue) : 'Watch'}
          </div>
          <div className="text-[10px] text-emerald-400/90">แตะดูรายละเอียด (Cached)</div>
        </button>

        <div className="rounded-xl border border-slate-800 bg-[#0d1422] p-3.5">
          <div className="text-[11px] text-slate-400">ใช้ได้ (Free)</div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-100 sm:text-lg">
            {Number.isFinite(freeUsd) ? fmtUsd(freeUsd) : '—'}
          </div>
          <div className="text-[10px] text-slate-500">Available to trade</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#0d1422] p-3.5">
          <div className="text-[11px] text-slate-400">PnL สด (WS)</div>
          <div
            className={`mt-1 font-mono text-base font-bold tabular-nums sm:text-lg ${
              totalUpnl > 0
                ? 'text-emerald-400'
                : totalUpnl < 0
                  ? 'text-rose-400'
                  : 'text-slate-300'
            }`}
          >
            {positions.length ? signedUsd(totalUpnl) : '—'}
          </div>
          <div className="text-[10px] text-slate-500">{positions.length} โพซิชัน</div>
        </div>
      </div>

      {statusBanner ? (
        <div className="flex items-start justify-between rounded-xl border border-slate-700 bg-[#0d1524] p-3 text-xs">
          <div className="space-y-1">
            {statusBanner.map((s, i) => (
              <div key={i} className={s.ok ? 'text-emerald-300' : 'text-rose-300'}>
                {s.ok ? '✓ ' : '✕ '}
                {s.th}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Open Positions Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white">
            โพซิชันที่เปิดอยู่ ({positions.length})
          </h2>
          <button
            type="button"
            onClick={onRefreshAccount}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0d1422] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isFetchingAccount ? 'animate-spin text-emerald-400' : ''}`}
            />
            รีเฟรช
          </button>
        </div>

        {positions.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0d1422] p-6 text-center space-y-2">
            <p className="text-sm text-slate-300">ยังไม่มีโพซิชันที่เปิดอยู่บน {network.toUpperCase()}</p>
            <p className="text-xs text-slate-500">
              {readOnly
                ? 'คุณสามารถดูตัวอย่างประวัติเทรด + โน้ต Journal + Watchdog ได้ในแท็บ "สมุดเทรด" และ "เฝ้าระวัง"'
                : 'เปิดโพซิชันได้ที่แท็บ "ส่งคำสั่ง" พร้อมจด Pre-Trade Thesis ให้แปะบนการ์ดอัตโนมัติ'}
            </p>
            {notesByCoin.size > 0 ? (
              <div className="mx-auto mt-3 max-w-md rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-3 text-left text-xs">
                <div className="flex items-center justify-between text-emerald-300 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <BookOpen className="h-3.5 w-3.5" /> กฎ/Thesis ที่บันทึกไว้ (TanStack DB)
                  </span>
                  <button
                    type="button"
                    onClick={onOpenJournalTab}
                    className="text-[11px] underline"
                  >
                    เปิดสมุดเทรด →
                  </button>
                </div>
                {Array.from(notesByCoin.values()).map((n) => (
                  <p key={n.id} className="mt-1.5 text-slate-300">
                    <span className="font-mono text-emerald-400">[{n.coin}]</span> {n.thesis}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            {positions.map((p) => {
              const szi = Number(p.szi)
              const isLong = szi > 0
              const absSz = Math.abs(szi)
              const entry = Number(p.entryPx)
              const mark = mids[p.coin] || Number(p.positionValue) / absSz
              const upnl = Number.isFinite(mark) ? (mark - entry) * szi : Number(p.unrealizedPnl)
              const marginUsed = Number(p.marginUsed) || 1
              const roe = (upnl / marginUsed) * 100
              const liq = p.liquidationPx ? Number(p.liquidationPx) : NaN

              const slOrder = orders.find(
                (o) =>
                  o.coin === p.coin &&
                  o.isTrigger &&
                  o.reduceOnly &&
                  /stop/i.test(o.orderType)
              )
              const tpOrder = orders.find(
                (o) =>
                  o.coin === p.coin &&
                  o.isTrigger &&
                  o.reduceOnly &&
                  /take profit/i.test(o.orderType)
              )

              const ctx = ctxByCoin[p.coin]
              const fundingApr = ctx ? ctx.funding * 24 * 365 * 100 : NaN
              const attachedNote = notesByCoin.get(p.coin)

              return (
                <article
                  key={p.coin}
                  className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 space-y-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-base font-bold text-white">
                        {p.coin}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                          isLong
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {isLong ? 'LONG' : 'SHORT'}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                        {p.leverage?.value ?? '?'}x{' '}
                        {p.leverage?.type === 'cross' ? 'Cross' : 'Isolated'}
                      </span>
                    </div>

                    <div className="text-right font-mono">
                      <div
                        className={`text-base font-bold tabular-nums ${
                          upnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {signedUsd(upnl)}
                      </div>
                      <div
                        className={`text-[11px] tabular-nums ${
                          roe >= 0 ? 'text-emerald-300/80' : 'text-rose-300/80'
                        }`}
                      >
                        {roe >= 0 ? '+' : ''}
                        {roe.toFixed(2)}% ROE
                      </div>
                    </div>
                  </div>

                  {/* Attached Pre-Trade Thesis from ElectricSQL + TanStack DB */}
                  {attachedNote ? (
                    <div className="flex items-start gap-2 rounded-xl border border-emerald-500/25 bg-emerald-950/15 px-3 py-2 text-xs">
                      <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <div>
                        <span className="font-mono text-[10px] font-semibold text-emerald-300">
                          #{attachedNote.tag} · Thesis:
                        </span>{' '}
                        <span className="text-slate-200">{attachedNote.thesis}</span>
                      </div>
                    </div>
                  ) : null}

                  {/* Missing SL Warning */}
                  {!slOrder ? (
                    <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>ยังไม่มี Stop-Loss สำหรับโพซิชันนี้</span>
                    </div>
                  ) : null}

                  <PositionRoomMeter
                    isLong={isLong}
                    liq={liq}
                    mark={mark}
                    entry={entry}
                    sl={slOrder?.triggerPx ? Number(slOrder.triggerPx) : undefined}
                  />

                  <dl className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800/80 bg-[#070b12] p-3 font-mono text-xs sm:grid-cols-4">
                    <Cell label="ขนาด" value={`${absSz} ${p.coin}`} />
                    <Cell label="ราคาเข้า" value={`$${fmtPx(entry)}`} />
                    <Cell label="ราคา Mark สด" value={`$${fmtPx(mark)}`} />
                    <Cell
                      label="Funding APR"
                      value={
                        Number.isFinite(fundingApr)
                          ? `${fundingApr > 0 ? '+' : ''}${fundingApr.toFixed(1)}%`
                          : '—'
                      }
                    />
                    <Cell label="มาร์จิ้น" value={fmtUsd(marginUsed)} />
                    <Cell
                      label="TP"
                      value={tpOrder?.triggerPx ? `$${fmtPx(Number(tpOrder.triggerPx))}` : 'ยังไม่ตั้ง'}
                    />
                    <Cell
                      label="SL"
                      value={slOrder?.triggerPx ? `$${fmtPx(Number(slOrder.triggerPx))}` : 'ยังไม่ตั้ง'}
                    />
                    <Cell
                      label="Funding จ่ายแล้ว"
                      value={
                        p.cumFunding
                          ? signedUsd(-Number(p.cumFunding.sinceOpen))
                          : '—'
                      }
                    />
                  </dl>

                  {!readOnly ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={closeMutation.isPending}
                        onClick={() => closeMutation.mutate({ pos: p, frac: 1 })}
                        className="flex-1 rounded-xl bg-rose-500/90 py-2 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        ปิด 100%
                      </button>
                      <button
                        type="button"
                        disabled={closeMutation.isPending}
                        onClick={() => closeMutation.mutate({ pos: p, frac: 0.5 })}
                        className="flex-1 rounded-xl border border-slate-700 bg-slate-800/80 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        ปิด 50%
                      </button>
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* Open Orders */}
      <section className="space-y-2.5">
        <h2 className="text-sm font-bold text-white">
          คำสั่งที่ค้างอยู่ ({orders.length})
        </h2>
        {orders.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-[#0d1422] p-4 text-center text-xs text-slate-500">
            ไม่มีคำสั่งค้าง
          </div>
        ) : (
          <div className="space-y-2">
            {orders.map((o) => {
              const isBuy = o.side === 'B'
              const kind = /take profit/i.test(o.orderType)
                ? 'TP'
                : /stop/i.test(o.orderType)
                  ? 'SL'
                  : o.orderType
              return (
                <div
                  key={o.oid}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0d1422] px-4 py-3 text-xs"
                >
                  <div>
                    <div className="font-mono font-bold text-white">
                      {o.coin} {kind}{' '}
                      <span className={isBuy ? 'text-emerald-400' : 'text-rose-400'}>
                        {isBuy ? 'ซื้อ' : 'ขาย'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                      {o.sz === '0.0' ? 'ทั้งโพซิชัน' : `${o.sz} ${o.coin}`} ·{' '}
                      {o.isTrigger
                        ? `Trigger $${fmtPx(Number(o.triggerPx))}`
                        : `Limit $${fmtPx(Number(o.limitPx))}`}
                      {o.reduceOnly ? ' (reduce-only)' : ''}
                    </div>
                  </div>
                  {!readOnly ? (
                    <button
                      type="button"
                      disabled={cancelMutation.isPending}
                      onClick={() => cancelMutation.mutate(o)}
                      className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-rose-500/40 hover:text-rose-300"
                    >
                      ยกเลิก
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Cached Portfolio Details Dialog (TanStack Query) */}
      <dialog
        ref={portfolioDialogRef}
        onClose={() => setPortfolioOpen(false)}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        <div className="space-y-3 p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div>
              <h3 className="text-sm font-bold text-white">ทรัพย์สินในบัญชี</h3>
              <p className="font-mono text-[10px] text-slate-400">
                Powered by TanStack Query + Elysia parallel /info cache
              </p>
            </div>
            <button
              type="button"
              onClick={() => portfolioDialogRef.current?.close()}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {!/^0x[0-9a-fA-F]{40}$/.test(userAddress) ? (
            <p className="text-xs text-slate-400">
              ใส่ที่อยู่กระเป๋าหลัก (0x…) ในหน้าตั้งค่าเพื่อดูรายละเอียดพอร์ต Spot + Perp + Ledger
            </p>
          ) : portfolioDetailsQuery.isLoading ? (
            <p className="py-6 text-center text-xs text-slate-400">
              กำลังดึงข้อมูล 6 endpoints แบบขนานผ่าน Elysia…
            </p>
          ) : portfolioDetailsQuery.data ? (
            <div className="space-y-2 text-xs">
              <div className="rounded-xl border border-slate-800 bg-[#070b12] p-3 font-mono space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">ประเภทบัญชี</span>
                  <span className="text-emerald-300">
                    {String(portfolioDetailsQuery.data.mode ?? 'Standard')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Perp Account Value</span>
                  <span className="text-white">{fmtUsd(accountValue)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Vaults</span>
                  <span className="text-white">
                    {Array.isArray(portfolioDetailsQuery.data.vaults)
                      ? portfolioDetailsQuery.data.vaults.length
                      : 0}{' '}
                    รายการ
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Cache 20 วินาที — แตะเปิดซ้ำได้ทันทีโดยไม่ยิง API ซ้ำ
              </p>
            </div>
          ) : (
            <p className="text-xs text-rose-300">โหลดข้อมูลไม่สำเร็จ</p>
          )}
        </div>
      </dialog>
    </div>
  )
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] text-slate-500">{label}</dt>
      <dd className="mt-0.5 tabular-nums text-slate-200">{value}</dd>
    </div>
  )
}
