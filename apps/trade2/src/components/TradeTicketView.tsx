import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookMarked, CheckCircle2, Info, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { hlJournalCollection } from '../lib/collections'
import type { HlClientInstance, HlResponseStatus } from '../lib/hl.d'
import { type HlAssetCtx, type HlNetwork, type HlUniverseAsset } from '../lib/hl-ws'
import {
  type Coin,
  LEV_DANGER,
  LEV_WARN,
  MIN_NOTIONAL,
  TAKER_FEE,
  calcLiqPx,
  fmtPct,
  fmtPx,
  fmtUsd,
  levTone,
  resolveTpsl,
  signedUsd,
} from '../lib/math'
import { TwoSidedGapMeter } from './LiquidationMeters'
import { PriceFlash } from './PriceFlash'

const JOURNAL_TAGS = ['Breakout', 'MeanRev', 'Funding', 'Hedge', 'FOMO', 'Rule'] as const

interface TradeTicketViewProps {
  network: HlNetwork
  userAddress: string
  readOnly: boolean
  coin: Coin
  midPrice: number
  assetMeta?: HlUniverseAsset
  assetCtx?: HlAssetCtx
  accountValue: number
  freeUsd: number
  crossBacking: number
  hlClient: HlClientInstance | null
  onOrderComplete: (results: HlResponseStatus[], jumpedToPos: boolean) => void
}

export function TradeTicketView({
  network,
  userAddress,
  readOnly,
  coin,
  midPrice,
  assetMeta,
  assetCtx,
  accountValue,
  freeUsd,
  crossBacking,
  hlClient,
  onOrderComplete,
}: TradeTicketViewProps) {
  const queryClient = useQueryClient()
  const confirmDialogRef = useRef<HTMLDialogElement>(null)

  const [marginStr, setMarginStr] = useState('25')
  const [lev, setLev] = useState(3)
  const [mode, setMode] = useState<'isolated' | 'cross'>('isolated')
  const [tpslMode, setTpslMode] = useState<'pct' | 'px'>('pct')
  const [tpRaw, setTpRaw] = useState('')
  const [slRaw, setSlRaw] = useState('')
  const [slipStr, setSlipStr] = useState('1')

  // Pre-Trade Journal Thesis (synced straight into ElectricSQL + TanStack DB!)
  const [thesis, setThesis] = useState('')
  const [tag, setTag] = useState<string>('Breakout')
  const [pendingSide, setPendingSide] = useState<'long' | 'short' | null>(null)
  const [lastResults, setLastResults] = useState<{
    title: string
    items: HlResponseStatus[]
  } | null>(null)

  const maxLev = assetMeta?.maxLeverage ?? (coin === 'BTC' ? 40 : coin === 'ETH' ? 25 : 20)
  const szDecimals = assetMeta?.szDecimals ?? 4
  const clampedLev = Math.min(maxLev, Math.max(1, lev))
  const margin = Number.parseFloat(marginStr)
  const slip = Math.min(5, Math.max(0.1, Number.parseFloat(slipStr) || 1))

  const quote = useMemo(() => {
    if (!Number.isFinite(midPrice) || midPrice <= 0 || !(margin > 0) || !window.HL) {
      return null
    }
    const sz = window.HL.roundSzDown((margin * clampedLev) / midPrice, szDecimals)
    const notional = sz * midPrice
    return {
      sz,
      notional,
      fee: notional * TAKER_FEE,
    }
  }, [midPrice, margin, clampedLev, szDecimals])

  const liqLong = quote
    ? calcLiqPx({
        entry: midPrice,
        isLong: true,
        lev: clampedLev,
        mode,
        maxLev,
        notional: quote.notional,
        margin,
        crossBacking,
      })
    : NaN

  const liqShort = quote
    ? calcLiqPx({
        entry: midPrice,
        isLong: false,
        lev: clampedLev,
        mode,
        maxLev,
        notional: quote.notional,
        margin,
        crossBacking,
      })
    : NaN

  const distLongPct =
    Number.isFinite(liqLong) && midPrice > 0
      ? ((midPrice - liqLong) / midPrice) * 100
      : NaN
  const distShortPct =
    Number.isFinite(liqShort) && midPrice > 0
      ? ((liqShort - midPrice) / midPrice) * 100
      : NaN

  const nearDist = Math.min(
    Number.isFinite(distLongPct) ? distLongPct : Infinity,
    Number.isFinite(distShortPct) ? distShortPct : Infinity
  )

  const change24h =
    assetCtx && assetCtx.prevDayPx > 0 && midPrice > 0
      ? ((midPrice / assetCtx.prevDayPx) - 1) * 100
      : NaN

  const fundingApr = assetCtx ? assetCtx.funding * 24 * 365 * 100 : NaN

  // Client-side signed order execution using byte-identical window.HL!
  const executeOrder = useMutation({
    mutationFn: async (isLong: boolean) => {
      if (!hlClient || !hlClient.signer) {
        throw new Error('โหมด Watch-Only ไม่สามารถเซ็นคำสั่งได้ — ใส่กุญแจ Agent ที่หน้าตั้งค่า')
      }
      if (!assetMeta || !quote || !quote.sz) {
        throw new Error('ขนาดโพซิชันไม่ถูกต้อง')
      }
      const tpsl = resolveTpsl({
        isLong,
        entry: midPrice,
        szDecimals,
        tpRaw,
        slRaw,
        mode: tpslMode,
      })
      if (tpsl.err) throw new Error(tpsl.err)

      const out: HlResponseStatus[] = []

      // 1. Update leverage on Hyperliquid (client-signed)
      const levRes = await hlClient.exchange(
        window.HL.updateLeverageAction(assetMeta.assetIndex, mode === 'cross', clampedLev)
      )
      const levDesc = window.HL.describeResponse(levRes)
      out.push(
        ...levDesc.map((x) => ({
          ...x,
          th: `ตั้งเลเวอเรจ ${clampedLev}x: ${x.th}`,
        }))
      )
      if (!levDesc.every((x) => x.ok)) {
        return { out, ok: false }
      }

      // 2. Submit Market IOC + optional TP/SL (client-signed via hl.js)
      const action = window.HL.buildOpen({
        asset: assetMeta.assetIndex,
        isBuy: isLong,
        sz: quote.sz,
        mid: midPrice,
        slippage: slip / 100,
        szDecimals,
        tpPx: tpsl.tp,
        slPx: tpsl.sl,
      })
      const ordRes = await hlClient.exchange(action)
      const labels = ['เปิดโพซิชัน', tpsl.tp ? 'TP' : null, tpsl.sl ? 'SL' : null].filter(
        Boolean
      )
      const ordDesc = window.HL.describeResponse(ordRes)
      out.push(
        ...ordDesc.map((x, i) => ({
          ...x,
          th: `${labels[i] ? labels[i] + ': ' : ''}${x.th}`,
        }))
      )

      const filledOk = ordDesc.length > 0 && ordDesc[0].ok

      // 3. If user wrote a pre-trade thesis, save it optimistically to TanStack DB -> ElectricSQL!
      if (filledOk && thesis.trim()) {
        const now = new Date().toISOString()
        hlJournalCollection.insert({
          id: `jrn-${crypto.randomUUID().slice(0, 8)}`,
          network,
          user_address: userAddress.toLowerCase(),
          coin,
          target_kind: 'position',
          target_key: coin,
          tag,
          mood: 'calm',
          thesis: thesis.trim(),
          postmortem: '',
          rating: 3,
          created_at: now,
          updated_at: now,
        })
        setThesis('')
      }

      return { out, ok: filledOk }
    },
    onSuccess: (res, isLong) => {
      confirmDialogRef.current?.close()
      setPendingSide(null)
      setLastResults({
        title: `${isLong ? 'Long' : 'Short'} ${coin}`,
        items: res.out,
      })
      void queryClient.invalidateQueries({ queryKey: ['hl-account'] })
      onOrderComplete(res.out, res.ok)
    },
    onError: (err, isLong) => {
      confirmDialogRef.current?.close()
      setPendingSide(null)
      setLastResults({
        title: `${isLong ? 'Long' : 'Short'} ${coin} ไม่สำเร็จ`,
        items: [
          {
            ok: false,
            kind: 'error',
            th: err instanceof Error ? err.message : 'ส่งคำสั่งไม่สำเร็จ',
            en: String(err),
          },
        ],
      })
    },
  })

  const openConfirm = (side: 'long' | 'short') => {
    setPendingSide(side)
    confirmDialogRef.current?.showModal()
  }

  const pendingIsLong = pendingSide === 'long'
  const pendingTpsl =
    pendingSide && quote
      ? resolveTpsl({
          isLong: pendingIsLong,
          entry: midPrice,
          szDecimals,
          tpRaw,
          slRaw,
          mode: tpslMode,
        })
      : null

  const minWarn = !quote
    ? ''
    : quote.notional < MIN_NOTIONAL
      ? `มูลค่าโพซิชันขั้นต่ำ $${MIN_NOTIONAL} (ตอนนี้ ${fmtUsd(quote.notional)})`
      : Number.isFinite(freeUsd) && margin > freeUsd && !readOnly
        ? `เงินที่ใช้ได้มี ${fmtUsd(freeUsd)} น้อยกว่ามาร์จิ้นที่เลือก`
        : ''

  const currentTone = levTone(clampedLev)

  return (
    <div className="space-y-4 pb-24 md:pb-8">
      {/* Result Toast Banner */}
      {lastResults ? (
        <div className="rounded-xl border border-slate-700 bg-[#0d1524] p-3.5 text-xs">
          <div className="flex items-center justify-between">
            <strong className="text-white">{lastResults.title}</strong>
            <button
              type="button"
              onClick={() => setLastResults(null)}
              className="text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2 space-y-1">
            {lastResults.items.map((item, idx) => (
              <div
                key={idx}
                className={`flex items-start gap-1.5 ${
                  item.ok ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {item.ok ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <div>
                  <div>{item.th}</div>
                  <div className="font-mono text-[10px] opacity-70">{item.en}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Hero Live Price + Account Card */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
        <div className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 sm:col-span-7">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-semibold text-slate-400">
              {coin}-PERP ราคากลาง (Live WS)
            </span>
            {Number.isFinite(fundingApr) ? (
              <span
                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  fundingApr > 0
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                Funding {fundingApr > 0 ? '+' : ''}
                {fundingApr.toFixed(1)}%/ปี
              </span>
            ) : null}
          </div>
          <div className="mt-1 font-mono text-3xl font-bold tracking-tight text-white">
            <PriceFlash price={midPrice} prefix="$" />
          </div>
          <div className="mt-1 font-mono text-xs">
            {Number.isFinite(change24h) ? (
              <span className={change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {change24h >= 0 ? '▲ +' : '▼ '}
                {change24h.toFixed(2)}% ใน 24 ชม.
              </span>
            ) : (
              <span className="text-slate-500">กำลังโหลดข้อมูล 24 ชม.…</span>
            )}
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 sm:col-span-5">
          <div className="text-xs text-slate-400">
            {readOnly ? 'โหมด Watch-Only (ดูราคา + Journal)' : 'เงินในบัญชี Perp'}
          </div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
            {readOnly && !Number.isFinite(accountValue) ? 'Demo' : fmtUsd(accountValue)}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            ใช้ได้{' '}
            <strong className="font-mono tabular-nums text-emerald-300">
              {Number.isFinite(freeUsd) ? fmtUsd(freeUsd) : '—'}
            </strong>
          </div>
        </div>
      </div>

      {/* Main Ticket Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Controls */}
        <div className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 sm:p-5 lg:col-span-7">
          {/* Margin USD */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-300" htmlFor="marginUsd">
              เงินที่ใช้ (มาร์จิ้น)
            </label>
            <div className="flex items-center rounded-xl border border-slate-700 bg-[#070b12] px-3.5 py-2.5 focus-within:border-emerald-500">
              <span className="font-mono text-sm text-slate-400">$</span>
              <input
                id="marginUsd"
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                value={marginStr}
                onChange={(e) => setMarginStr(e.target.value)}
                className="w-full bg-transparent px-2 font-mono text-lg font-bold tabular-nums text-white focus:outline-none"
              />
              <span className="font-mono text-xs text-slate-500">USD</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {['10', '25', '50', '100'].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setMarginStr(v)}
                  className={`rounded-lg border py-1.5 font-mono text-xs font-semibold transition ${
                    marginStr === v
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#080d16] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  ${v}
                </button>
              ))}
            </div>
          </div>

          {/* Leverage & Isolated/Cross */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-300">เลเวอเรจ</span>
                <span
                  className={`rounded-md px-2 py-0.5 font-mono text-xs font-bold ${
                    currentTone === 'danger'
                      ? 'bg-rose-500/20 text-rose-300'
                      : currentTone === 'warn'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {clampedLev}x
                </span>
              </div>

              <div className="flex rounded-lg border border-slate-800 bg-[#070b12] p-0.5 text-xs">
                {(['isolated', 'cross'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded-md px-2.5 py-1 font-medium capitalize transition ${
                      mode === m
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setLev((v) => Math.max(1, v - 1))}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 font-mono text-base font-bold text-white hover:bg-slate-800"
              >
                −
              </button>
              <div className="flex-1">
                <input
                  type="range"
                  min={1}
                  max={maxLev}
                  step={1}
                  value={clampedLev}
                  onChange={(e) => setLev(Number(e.target.value))}
                  className="w-full accent-emerald-400"
                />
                <div className="flex justify-between font-mono text-[10px] text-slate-500">
                  <span>1x</span>
                  <span>{Math.round(maxLev / 2)}x</span>
                  <span>{maxLev}x</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLev((v) => Math.min(maxLev, v + 1))}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 font-mono text-base font-bold text-white hover:bg-slate-800"
              >
                +
              </button>
            </div>

            <p className="text-[11px] text-slate-400">
              {mode === 'cross'
                ? 'Cross: ใช้เงินทั้งบัญชีค้ำโพซิชัน ถ้าโดนล้างอาจเสียเงินทั้งบัญชี'
                : 'Isolated: เสียได้มากสุดเท่ามาร์จิ้นของโพซิชันนี้'}
            </p>
          </div>

          {/* Two-Sided Liquidation Gap Meter */}
          <TwoSidedGapMeter
            liqLong={liqLong}
            liqShort={liqShort}
            distLongPct={distLongPct}
            distShortPct={distShortPct}
          />

          {clampedLev >= LEV_WARN && Number.isFinite(nearDist) ? (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                clampedLev >= LEV_DANGER
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              }`}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {clampedLev}x {mode === 'cross' ? 'Cross' : 'Isolated'}: ราคาสวนราว{' '}
                <strong>{fmtPct(nearDist)}</strong> ถึงจุดล้างพอร์ต — ตั้ง SL ให้ใกล้กว่านั้นเสมอ
              </span>
            </div>
          ) : null}

          {/* TP / SL + Slippage */}
          <details className="rounded-xl border border-slate-800 bg-[#080d16] p-3">
            <summary className="cursor-pointer text-xs font-semibold text-slate-200">
              ตั้ง TP / SL และ Slippage ({slip}%)
            </summary>
            <div className="mt-3 space-y-3">
              <div className="flex gap-1.5">
                {(['pct', 'px'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setTpslMode(m)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                      tpslMode === m
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-800 text-slate-400'
                    }`}
                  >
                    {m === 'pct' ? '% ราคาเปลี่ยน' : 'ระบุราคา'}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="text-[11px] text-emerald-400">TP</span>
                  <input
                    type="number"
                    step="any"
                    value={tpRaw}
                    onChange={(e) => setTpRaw(e.target.value)}
                    placeholder={tpslMode === 'pct' ? 'เช่น 5' : 'ราคา TP'}
                    className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-1.5 font-mono text-xs text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-rose-400">SL</span>
                  <input
                    type="number"
                    step="any"
                    value={slRaw}
                    onChange={(e) => setSlRaw(e.target.value)}
                    placeholder={tpslMode === 'pct' ? 'เช่น 3' : 'ราคา SL'}
                    className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-1.5 font-mono text-xs text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400">Slippage %</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="5"
                    value={slipStr}
                    onChange={(e) => setSlipStr(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-1.5 font-mono text-xs text-white"
                  />
                </label>
              </div>
            </div>
          </details>
        </div>

        {/* Right: Order Summary + Pre-Trade Journal Thesis + Action Buttons */}
        <div className="space-y-4 lg:col-span-5">
          {/* Quote Summary */}
          <div className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              สรุปคำสั่ง
            </h3>
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-400">มูลค่าโพซิชัน</dt>
                <dd className="font-mono font-bold tabular-nums text-white">
                  {quote ? fmtUsd(quote.notional) : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">ขนาด</dt>
                <dd className="font-mono tabular-nums text-slate-200">
                  {quote && quote.sz
                    ? `${window.HL.floatToWire(quote.sz)} ${coin}`
                    : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-400">ค่าธรรมเนียมเปิด ~</dt>
                <dd className="font-mono tabular-nums text-slate-300">
                  {quote ? fmtUsd(quote.fee, 3) : '—'}
                </dd>
              </div>
            </dl>
            {minWarn ? (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                {minWarn}
              </p>
            ) : null}
          </div>

          {/* Pre-Trade Journal Card (Syncs directly to ElectricSQL + TanStack DB!) */}
          <div className="rounded-2xl border border-emerald-500/25 bg-[#0c1420] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <BookMarked className="h-4 w-4" />
                <span>Pre-Trade Thesis (ซิงก์ลง Journal อัตโนมัติ)</span>
              </div>
              <span className="font-mono text-[10px] text-slate-500">ElectricSQL</span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {JOURNAL_TAGS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTag(t)}
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold transition ${
                    tag === t
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  #{t}
                </button>
              ))}
            </div>

            <textarea
              rows={2}
              value={thesis}
              onChange={(e) => setThesis(e.target.value)}
              placeholder={`เหตุผลที่เข้า ${coin} ไม้นี้ & กฎห้ามฝ่าฝืน (จะแปะอยู่บนการ์ดโพซิชันทันที)...`}
              className="w-full rounded-xl border border-slate-700/80 bg-[#070b12] px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Long / Short Buttons */}
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              disabled={!quote || quote.notional < MIN_NOTIONAL}
              onClick={() => openConfirm('long')}
              className="rounded-xl bg-emerald-500 py-3.5 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(16,185,129,0.2)] transition hover:bg-emerald-400 disabled:opacity-40"
            >
              LONG {coin}
            </button>
            <button
              type="button"
              disabled={!quote || quote.notional < MIN_NOTIONAL}
              onClick={() => openConfirm('short')}
              className="rounded-xl bg-rose-500 py-3.5 text-sm font-bold text-white shadow-[0_0_24px_rgba(244,63,94,0.2)] transition hover:bg-rose-400 disabled:opacity-40"
            >
              SHORT {coin}
            </button>
          </div>

          {readOnly ? (
            <p className="flex items-center gap-1.5 text-[11px] text-sky-300/90">
              <Info className="h-3.5 w-3.5 shrink-0" />
              ตอนนี้เป็นโหมด Watch-Only กด Long/Short เพื่อดูแผ่นยืนยันได้ แต่จะยังไม่ส่งคำสั่งจริงจนกว่าจะใส่กุญแจ Agent
            </p>
          ) : null}
        </div>
      </div>

      {/* Confirm Order Bottom Sheet Dialog */}
      <dialog
        ref={confirmDialogRef}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-700 bg-[#0d1422] p-0 text-slate-100 shadow-2xl"
      >
        {pendingSide && quote ? (
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white">
                {pendingIsLong ? 'LONG' : 'SHORT'} {coin} {clampedLev}x
              </h3>
              <button
                type="button"
                onClick={() => confirmDialogRef.current?.close()}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <dl className="space-y-1.5 rounded-xl border border-slate-800 bg-[#070b12] p-3 text-xs">
              <Row label="เครือข่าย" value={network.toUpperCase()} />
              <Row label="ราคาประมาณ" value={`$${fmtPx(midPrice)}`} />
              <Row
                label="ราคาแย่สุดที่ยอม"
                value={`$${fmtPx(
                  window.HL.marketPx(midPrice, pendingIsLong, slip / 100, szDecimals)
                )} (±${slip}%)`}
              />
              <Row
                label="ขนาด"
                value={`${window.HL.floatToWire(quote.sz)} ${coin}`}
              />
              <Row label="มูลค่าโพซิชัน" value={fmtUsd(quote.notional)} />
              <Row
                label="ราคาล้างพอร์ต ~"
                value={`$${fmtPx(pendingIsLong ? liqLong : liqShort)}`}
                tone="rose"
              />
              {pendingTpsl?.tp ? (
                <Row
                  label="TP"
                  value={`$${fmtPx(pendingTpsl.tp)} (${signedUsd(
                    quote.sz * (pendingTpsl.tp - midPrice) * (pendingIsLong ? 1 : -1)
                  )})`}
                  tone="emerald"
                />
              ) : null}
              {pendingTpsl?.sl ? (
                <Row
                  label="SL"
                  value={`$${fmtPx(pendingTpsl.sl)} (${signedUsd(
                    quote.sz * (pendingTpsl.sl - midPrice) * (pendingIsLong ? 1 : -1)
                  )})`}
                  tone="rose"
                />
              ) : null}
            </dl>

            {pendingTpsl?.err ? (
              <p className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                {pendingTpsl.err}
              </p>
            ) : null}

            {!pendingTpsl?.sl ? (
              <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                ไม่มี Stop-Loss — ถ้าราคาวิ่งสวนอาจเสีย{mode === 'cross' ? 'เงินทั้งบัญชี' : 'มาร์จิ้นทั้งก้อน'}
              </p>
            ) : null}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => confirmDialogRef.current?.close()}
                className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={
                  readOnly || Boolean(pendingTpsl?.err) || executeOrder.isPending
                }
                onClick={() => executeOrder.mutate(pendingIsLong)}
                className={`rounded-xl px-4 py-2 text-xs font-bold transition disabled:opacity-40 ${
                  pendingIsLong
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-rose-500 text-white hover:bg-rose-400'
                }`}
              >
                {readOnly
                  ? 'ใส่กุญแจก่อนส่งจริง'
                  : executeOrder.isPending
                    ? 'กำลังเซ็นและส่ง…'
                    : `ยืนยัน ${pendingIsLong ? 'Long' : 'Short'}`}
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </div>
  )
}

function Row({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone?: 'emerald' | 'rose'
}) {
  const cls =
    tone === 'emerald'
      ? 'text-emerald-300'
      : tone === 'rose'
        ? 'text-rose-300'
        : 'text-white'
  return (
    <div className="flex items-center justify-between">
      <dt className="text-slate-400">{label}</dt>
      <dd className={`font-mono font-semibold tabular-nums ${cls}`}>{value}</dd>
    </div>
  )
}
