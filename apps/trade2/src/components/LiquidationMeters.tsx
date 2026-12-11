import { distTone, fmtPct, fmtPx, roomScale } from '../lib/math'

interface TwoSidedGapMeterProps {
  liqLong: number
  liqShort: number
  distLongPct: number
  distShortPct: number
}

export function TwoSidedGapMeter({
  liqLong,
  liqShort,
  distLongPct,
  distShortPct,
}: TwoSidedGapMeterProps) {
  const near = Math.min(
    Number.isFinite(distLongPct) ? distLongPct : Infinity,
    Number.isFinite(distShortPct) ? distShortPct : Infinity
  )
  const tone = distTone(near)

  const wallWidth = (d: number) =>
    Number.isFinite(d) ? `${Math.max(0, 50 - roomScale(d / 100) * 46)}%` : '0%'

  const borderTone = {
    calm: 'border-slate-800 bg-[#0b1220]',
    warn: 'border-amber-500/40 bg-amber-950/15',
    danger: 'border-rose-500/50 bg-rose-950/20',
  }[tone]

  const textTone = {
    calm: 'text-emerald-300',
    warn: 'text-amber-300',
    danger: 'text-rose-300',
  }[tone]

  return (
    <div className={`rounded-xl border p-3.5 transition ${borderTone}`}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300">ราคาสวนได้อีกก่อนล้างพอร์ต</span>
        <strong className={`font-mono text-sm tabular-nums ${textTone}`}>
          {Number.isFinite(near) ? `≈ ${fmtPct(near)}` : '—'}
        </strong>
      </div>

      {/* Hatched two-sided walls + live centre line */}
      <div
        className="relative mt-2.5 h-6 overflow-hidden rounded-lg border border-slate-800 bg-[#070b12]"
        aria-hidden="true"
      >
        <div
          className="liq-wall absolute inset-y-0 left-0 border-r-2 border-rose-500/80 transition-all duration-200"
          style={{ width: wallWidth(distLongPct) }}
        />
        <div
          className="liq-wall absolute inset-y-0 right-0 border-l-2 border-rose-500/80 transition-all duration-200"
          style={{ width: wallWidth(distShortPct) }}
        />
        <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_8px_#fff]" />
      </div>

      <div className="mt-2.5 grid grid-cols-3 items-start text-[11px]">
        <div>
          <div className="text-slate-400">Long ล้างที่ ~</div>
          <div className="font-mono font-semibold tabular-nums text-white">
            {fmtPx(liqLong)}
          </div>
          <div className="font-mono text-[10px] tabular-nums text-rose-300">
            {Number.isFinite(distLongPct) ? `−${fmtPct(distLongPct)}` : 'ไม่ถึงจุดล้าง'}
          </div>
        </div>
        <div className="text-center font-mono text-[10px] text-slate-500 pt-2">
          ราคาตอนนี้
        </div>
        <div className="text-right">
          <div className="text-slate-400">Short ล้างที่ ~</div>
          <div className="font-mono font-semibold tabular-nums text-white">
            {fmtPx(liqShort)}
          </div>
          <div className="font-mono text-[10px] tabular-nums text-rose-300">
            {Number.isFinite(distShortPct) ? `+${fmtPct(distShortPct)}` : 'ไม่ถึงจุดล้าง'}
          </div>
        </div>
      </div>
    </div>
  )
}

interface PositionRoomMeterProps {
  isLong: boolean
  liq: number
  mark: number
  entry: number
  sl?: number
}

export function PositionRoomMeter({
  isLong,
  liq,
  mark,
  entry,
  sl,
}: PositionRoomMeterProps) {
  if (!Number.isFinite(liq) || liq <= 0 || !Number.isFinite(mark)) {
    return (
      <p className="rounded-lg border border-slate-800/80 bg-[#070b12] px-3 py-2 text-[11px] text-slate-400">
        ยังไม่มีราคาล้างพอร์ต (เงินค้ำเพียงพอ)
      </p>
    )
  }

  const dist = Math.max(0, (isLong ? mark - liq : liq - mark) / mark)
  const tone = distTone(dist * 100)
  const posPct = (p: number) =>
    Math.min(98, Math.max(10, 10 + 88 * roomScale((isLong ? p - liq : liq - p) / mark)))

  const markPos = posPct(mark)
  const entryPos = Number.isFinite(entry) ? posPct(entry) : null
  const slOk =
    sl !== undefined && Number.isFinite(sl) && (isLong ? sl > liq : sl < liq)
  const slPos = slOk && sl !== undefined ? posPct(sl) : null

  const fillColor = {
    calm: 'bg-emerald-500/25',
    warn: 'bg-amber-500/30',
    danger: 'bg-rose-500/35',
  }[tone]

  const distColor = {
    calm: 'text-emerald-300',
    warn: 'text-amber-300',
    danger: 'text-rose-300',
  }[tone]

  return (
    <div className="space-y-1.5">
      <div className="relative h-5 overflow-hidden rounded-md border border-slate-800 bg-[#070b12]">
        <div className="liq-wall absolute inset-y-0 left-0 w-[10%] border-r-2 border-rose-500" />
        <div
          className={`absolute inset-y-0 left-[10%] ${fillColor}`}
          style={{ width: `${Math.max(0, markPos - 10)}%` }}
        />
        {entryPos !== null ? (
          <div
            className="absolute inset-y-0 w-0.5 bg-slate-400/70"
            style={{ left: `${entryPos}%` }}
            title={`Entry ${fmtPx(entry)}`}
          />
        ) : null}
        {slPos !== null ? (
          <div
            className="absolute inset-y-0 w-0.5 bg-rose-400 shadow-[0_0_6px_#fb7185]"
            style={{ left: `${slPos}%` }}
            title={`SL ${fmtPx(sl!)}`}
          />
        ) : null}
        <div
          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-sky-400 shadow"
          style={{ left: `${markPos}%` }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[11px]">
        <span className="text-slate-400">
          ล้างพอร์ตที่ <strong className="text-rose-300">{fmtPx(liq)}</strong>
        </span>
        <span className={distColor}>
          ห่างอีก <strong className="tabular-nums">{fmtPct(dist * 100)}</strong>
        </span>
      </div>
      {slOk && sl !== undefined ? (
        <p className="text-[10px] text-rose-300/90">
          เส้นแดง = SL ที่ {fmtPx(sl)}
        </p>
      ) : null}
    </div>
  )
}
