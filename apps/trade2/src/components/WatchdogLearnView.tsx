import { eq, useLiveQuery } from '@tanstack/react-db'
import {
  BellRing,
  Calculator,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { type HlAlertRule, hlAlertsCollection } from '../lib/collections'
import type { HlAssetCtx, HlNetwork, HlUniverseAsset } from '../lib/hl-ws'
import { COINS, type Coin, fmtPx, fmtUsd } from '../lib/math'

interface WatchdogLearnViewProps {
  network: HlNetwork
  userAddress: string
  selectedCoin: Coin
  mids: Record<string, number>
  ctxByCoin: Record<string, HlAssetCtx>
  universeByCoin: Record<string, HlUniverseAsset>
  freeUsd: number
}

const RULE_LABELS: Record<HlAlertRule['rule_type'], string> = {
  liq_dist_pct: 'ระยะล้างพอร์ต ≤ (%)',
  missing_sl: 'ลืมตั้ง Stop-Loss',
  price_above: 'ราคาทะลุขึ้น ≥ ($)',
  price_below: 'ราคาหลุดลง ≤ ($)',
  funding_apr: 'Funding APR ≥ (%/ปี)',
}

export function WatchdogLearnView({
  network,
  userAddress,
  selectedCoin,
  mids,
  ctxByCoin,
  universeByCoin,
  freeUsd,
}: WatchdogLearnViewProps) {
  const normUser = userAddress.toLowerCase()

  // New Watchdog Rule form
  const [ruleType, setRuleType] = useState<HlAlertRule['rule_type']>('price_above')
  const [ruleCoin, setRuleCoin] = useState<string>(selectedCoin)
  const [ruleThreshold, setRuleThreshold] = useState('100000')

  // Interactive Isolated vs Cross Calculator state (upgraded from hltrade2 Learn tab)
  const [calcSide, setCalcSide] = useState<'long' | 'short'>('long')
  const [calcMargin, setCalcMargin] = useState('25')
  const [calcLev, setCalcLev] = useState('5')
  const [calcAcct, setCalcAcct] = useState(() =>
    Number.isFinite(freeUsd) && freeUsd > 0 ? String(Math.floor(freeUsd)) : '200'
  )
  const [calcMove, setCalcMove] = useState('5')

  // TanStack DB Live Query: 24/7 Watchdog Guard Rules (ElectricSQL synced!)
  const { data: allRules = [] } = useLiveQuery({
    query: (q) =>
      q
        .from({ r: hlAlertsCollection })
        .where(({ r }) => eq(r.user_address, normUser)),
  })

  const rules = useMemo(
    () =>
      allRules
        .filter((r) => r.network === network)
        .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    [allRules, network]
  )

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault()
    const threshold = ruleType === 'missing_sl' ? 1 : Number(ruleThreshold) || 0
    const coinVal =
      ruleType === 'liq_dist_pct' || ruleType === 'missing_sl' ? 'ALL' : ruleCoin

    hlAlertsCollection.insert({
      id: `alrt-${crypto.randomUUID().slice(0, 8)}`,
      network,
      user_address: normUser,
      coin: coinVal,
      rule_type: ruleType,
      threshold,
      enabled: true,
      status: 'armed',
      last_message: `${RULE_LABELS[ruleType]} (${coinVal})`,
      triggered_at: null,
      created_at: new Date().toISOString(),
    })
  }

  // Live Calculator Math (exact hltrade2 formula)
  const calc = useMemo(() => {
    const px = mids[selectedCoin] ?? 0
    const ml = universeByCoin[selectedCoin]?.maxLeverage ?? 25
    const mmr = 1 / (2 * ml)
    const isLong = calcSide === 'long'
    const margin = Number.parseFloat(calcMargin) || 0
    const lev = Math.min(ml, Math.max(1, Number.parseFloat(calcLev) || 1))
    const acct = Math.max(Number.parseFloat(calcAcct) || 0, margin)
    const move = Math.max(0, Number.parseFloat(calcMove) || 0) / 100
    const notional = margin * lev

    const dist = (avail: number) => avail / (isLong ? 1 - mmr : 1 + mmr)
    const iso = dist(1 / lev - mmr)
    const cro = notional > 0 ? dist(acct / notional - mmr) : 0
    const liqPrice = (d: number) =>
      d >= 1 && isLong ? NaN : isLong ? px * (1 - d) : px * (1 + d)

    const fee = notional * 0.00045 * 2
    const winPnl = notional * move - fee
    const ctx = ctxByCoin[selectedCoin]
    const fundingHourly = ctx ? ctx.funding : NaN
    const fundingUsdHour =
      Number.isFinite(fundingHourly) ? Math.abs(notional * fundingHourly) : NaN

    return {
      px,
      ml,
      mmr,
      margin,
      lev,
      acct,
      notional,
      iso,
      cro,
      isoLiq: liqPrice(iso),
      croLiq: liqPrice(cro),
      winPnl,
      fee,
      fundingHourly,
      fundingUsdHour,
      premium: ctx ? ctx.premium : NaN,
    }
  }, [
    mids,
    selectedCoin,
    universeByCoin,
    calcSide,
    calcMargin,
    calcLev,
    calcAcct,
    calcMove,
    ctxByCoin,
  ])

  return (
    <div className="space-y-6 pb-20 md:pb-8">
      {/* Section 1: 24/7 Server-Side Watchdog Guard */}
      <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <ShieldAlert className="h-4 w-4 text-emerald-400" />
              24/7 Watchdog Guard (รันบน Elysia แม้ล็อกจอมือถือ)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Elysia เช็กกฎทุก 10 วินาทีผ่าน Hyperliquid WS + /info แล้วซิงก์สถานะกลับมาผ่าน ElectricSQL
            </p>
          </div>
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
            {rules.filter((r) => r.enabled).length} armed
          </span>
        </div>

        {/* Add Rule Bar */}
        <form
          onSubmit={handleAddRule}
          className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800 bg-[#070b12] p-3 sm:grid-cols-12"
        >
          <select
            value={ruleType}
            onChange={(e) => {
              const next = e.target.value as HlAlertRule['rule_type']
              setRuleType(next)
              if (next === 'liq_dist_pct') setRuleThreshold('10')
              else if (next === 'funding_apr') setRuleThreshold('30')
              else if (next === 'price_above' || next === 'price_below') {
                const live = mids[ruleCoin] ?? 3000
                setRuleThreshold(
                  String(Number((live * (next === 'price_above' ? 1.03 : 0.97)).toFixed(2)))
                )
              }
            }}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white sm:col-span-5"
          >
            {Object.entries(RULE_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </select>

          <select
            value={ruleCoin}
            disabled={ruleType === 'liq_dist_pct' || ruleType === 'missing_sl'}
            onChange={(e) => setRuleCoin(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white disabled:opacity-40 sm:col-span-2"
          >
            {COINS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <input
            type="number"
            step="any"
            disabled={ruleType === 'missing_sl'}
            value={ruleThreshold}
            onChange={(e) => setRuleThreshold(e.target.value)}
            placeholder="เกณฑ์"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-xs text-white disabled:opacity-40 sm:col-span-3"
          />

          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 sm:col-span-2"
          >
            <Plus className="h-3.5 w-3.5" />
            เพิ่มกฎ
          </button>
        </form>

        {/* Synced Rules List */}
        <div className="space-y-2">
          {rules.map((r) => (
            <div
              key={r.id}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                r.status === 'triggered'
                  ? 'border-rose-500/50 bg-rose-950/25'
                  : 'border-slate-800 bg-[#080d16]'
              }`}
            >
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 font-mono">
                  <BellRing
                    className={`h-3.5 w-3.5 ${
                      r.status === 'triggered'
                        ? 'animate-bounce text-rose-400'
                        : r.enabled
                          ? 'text-emerald-400'
                          : 'text-slate-500'
                    }`}
                  />
                  <span className="font-bold text-white">{r.coin}</span>
                  <span className="text-slate-300">{RULE_LABELS[r.rule_type]}</span>
                  {r.rule_type !== 'missing_sl' ? (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                      {r.threshold.toLocaleString()}
                    </span>
                  ) : null}
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] uppercase ${
                      r.status === 'triggered'
                        ? 'bg-rose-500/20 text-rose-200'
                        : r.status === 'armed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
                {r.last_message ? (
                  <p className="text-[11px] text-slate-400">{r.last_message}</p>
                ) : null}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    hlAlertsCollection.update(r.id, (draft) => {
                      draft.enabled = !r.enabled
                      draft.status = !r.enabled ? 'armed' : 'paused'
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                >
                  {r.enabled ? (
                    <>
                      <Pause className="h-3 w-3" /> พัก
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" /> เปิด
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => hlAlertsCollection.delete(r.id)}
                  className="rounded-lg border border-slate-800 p-1.5 text-slate-500 hover:text-rose-400"
                  aria-label="ลบกฎ"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 2: Interactive Isolated vs Cross + Live Funding Calculator */}
      <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0d1422] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Calculator className="h-4 w-4 text-sky-400" />
              เครื่องคิดเลข Isolated vs Cross + Live Funding ({selectedCoin})
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">
              ราคาสด ${fmtPx(calc.px)} · สูงสุด {calc.ml}x · maintenance{' '}
              {(calc.mmr * 100).toFixed(2)}%
            </p>
          </div>

          <div className="flex rounded-lg border border-slate-800 bg-[#070b12] p-0.5 text-xs">
            {(['long', 'short'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setCalcSide(s)}
                className={`rounded-md px-3 py-1 font-mono font-bold uppercase ${
                  calcSide === s
                    ? s === 'long'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-rose-500/20 text-rose-300'
                    : 'text-slate-400'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <Input label="Margin ($)" value={calcMargin} onChange={setCalcMargin} />
          <Input label={`Leverage (1–${calc.ml}x)`} value={calcLev} onChange={setCalcLev} />
          <Input label="เงินทั้งบัญชี ($)" value={calcAcct} onChange={setCalcAcct} />
          <Input label="ราคาขยับถ้าชนะ (%)" value={calcMove} onChange={setCalcMove} />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-[#070b12] p-3.5">
            <div className="text-[11px] text-slate-400">Isolated · ราคาสวนได้</div>
            <div className="mt-1 font-mono text-xl font-bold text-white">
              {calc.iso <= 0
                ? 'ล้างทันที'
                : calcSide === 'long' && calc.iso >= 1
                  ? 'ไม่โดนล้าง'
                  : `${(calc.iso * 100).toFixed(1)}%`}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              จุดล้าง ≈ {Number.isFinite(calc.isoLiq) ? `$${fmtPx(calc.isoLiq)}` : '—'} · เสียสุด{' '}
              <strong className="text-rose-300">{fmtUsd(calc.margin)}</strong>
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#070b12] p-3.5">
            <div className="text-[11px] text-slate-400">Cross · ราคาสวนได้</div>
            <div className="mt-1 font-mono text-xl font-bold text-white">
              {calc.cro <= 0
                ? 'ล้างทันที'
                : calcSide === 'long' && calc.cro >= 1
                  ? 'ไม่โดนล้าง'
                  : `${(calc.cro * 100).toFixed(1)}%`}
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              จุดล้าง ≈ {Number.isFinite(calc.croLiq) ? `$${fmtPx(calc.croLiq)}` : '—'} · เสี่ยงทั้งบัญชี{' '}
              <strong className="text-amber-300">{fmtUsd(calc.acct)}</strong>
            </p>
          </div>

          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3.5">
            <div className="text-[11px] text-emerald-300">
              ถ้าชนะ (+{calcMove}%) หลังหัก Fee
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-400">
              {calc.winPnl >= 0 ? '+' : ''}
              {fmtUsd(calc.winPnl)}
            </div>
            <p className="mt-1 text-[11px] text-slate-300">
              โพซิชัน {fmtUsd(calc.notional)} · ROE{' '}
              {calc.margin > 0 ? ((calc.winPnl / calc.margin) * 100).toFixed(1) : '0'}%
            </p>
          </div>
        </div>

        {/* Live Funding Rate Panel */}
        {Number.isFinite(calc.fundingHourly) ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#070b12] px-4 py-3 font-mono text-xs">
            <div>
              <span className="text-slate-400">{selectedCoin} Funding สด: </span>
              <strong
                className={
                  calc.fundingHourly >= 0 ? 'text-amber-300' : 'text-emerald-300'
                }
              >
                {calc.fundingHourly >= 0 ? '+' : ''}
                {(calc.fundingHourly * 100).toFixed(4)}%/ชม. (
                {(calc.fundingHourly * 24 * 365 * 100).toFixed(1)}%/ปี)
              </strong>
              <span className="ml-2 text-slate-400">
                · {calc.fundingHourly > 0 ? 'Long จ่าย Short' : 'Short จ่าย Long'}
              </span>
            </div>
            {Number.isFinite(calc.fundingUsdHour) ? (
              <span className="text-slate-300">
                ≈ {fmtUsd(calc.fundingUsdHour, 4)}/ชม. ({fmtUsd(calc.fundingUsdHour * 24)}/วัน)
              </span>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  )
}

function Input({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="space-y-1">
      <span className="text-[11px] text-slate-400">{label}</span>
      <input
        type="number"
        step="any"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-slate-700 bg-[#070b12] px-2.5 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
      />
    </label>
  )
}
