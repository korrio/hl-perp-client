// Exact risk/formatting formulas ported cleanly from hltrade2/js/app.js

export const TAKER_FEE = 0.00045
export const MIN_NOTIONAL = 10
export const DIST_DANGER = 5
export const DIST_WARN = 15
export const LEV_WARN = 10
export const LEV_DANGER = 20

export const COINS = ['BTC', 'ETH', 'SOL', 'HYPE'] as const
export type Coin = (typeof COINS)[number]

export function fmtUsd(n: number, dp = 2): string {
  if (!Number.isFinite(n)) return '—'
  const s = Math.abs(n).toLocaleString('en-US', {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  })
  return (n < 0 ? '-$' : '$') + s
}

export function fmtPx(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  const dp = n >= 10000 ? 1 : n >= 100 ? 2 : n >= 1 ? 4 : 6
  return n.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: dp,
  })
}

export function fmtPct(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return (n >= 10 ? n.toFixed(1) : n.toFixed(2)) + '%'
}

export function signedUsd(n: number): string {
  if (!Number.isFinite(n)) return '—'
  return (n > 0 ? '+' : '') + fmtUsd(n)
}

export function shortAddr(a: string): string {
  if (!a || a === 'demo') return 'Demo Watch'
  return a.slice(0, 8) + '…' + a.slice(-6)
}

export function distTone(pct: number): 'calm' | 'warn' | 'danger' {
  if (!Number.isFinite(pct)) return 'calm'
  if (pct < DIST_DANGER) return 'danger'
  if (pct < DIST_WARN) return 'warn'
  return 'calm'
}

export function levTone(lev: number): 'calm' | 'warn' | 'danger' {
  if (lev >= LEV_DANGER) return 'danger'
  if (lev >= LEV_WARN) return 'warn'
  return 'calm'
}

// Square-root scale from hltrade2 so 2% vs 5% remains visibly distinct
export function roomScale(frac: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, frac) / 0.5))
}

export function calcLiqPx(params: {
  entry: number
  isLong: boolean
  lev: number
  mode: 'isolated' | 'cross'
  maxLev: number
  notional: number
  margin: number
  crossBacking?: number
}): number {
  const { entry, isLong, lev, mode, maxLev, notional, margin, crossBacking } = params
  if (!(entry > 0) || !(lev >= 1) || !(maxLev > 0) || !(notional > 0)) return NaN
  const mmr = 1 / (2 * maxLev)
  let avail: number
  if (mode === 'isolated') {
    avail = 1 / lev - mmr
  } else {
    const back =
      crossBacking !== undefined && Number.isFinite(crossBacking)
        ? Math.max(crossBacking, margin)
        : margin
    avail = back / notional - mmr
  }
  const p = isLong
    ? entry * (1 - avail / (1 - mmr))
    : entry * (1 + avail / (1 + mmr))
  return p > 0 ? p : NaN
}

export function resolveTpsl(params: {
  isLong: boolean
  entry: number
  szDecimals: number
  tpRaw: string
  slRaw: string
  mode: 'pct' | 'px'
}): { tp: number | null; sl: number | null; err: string } {
  const { isLong, entry, szDecimals, tpRaw, slRaw, mode } = params
  const out = { tp: null as number | null, sl: null as number | null, err: '' }
  const tpV = Number.parseFloat(tpRaw)
  const slV = Number.parseFloat(slRaw)

  if (Number.isFinite(tpV) && tpV > 0) {
    const rawPx = mode === 'pct' ? entry * (1 + (isLong ? 1 : -1) * (tpV / 100)) : tpV
    out.tp = window.HL.roundPx(rawPx, szDecimals)
  }
  if (Number.isFinite(slV) && slV > 0) {
    if (mode === 'pct' && slV >= 100) {
      out.err = 'SL % ต้องน้อยกว่า 100'
      return out
    }
    const rawPx = mode === 'pct' ? entry * (1 - (isLong ? 1 : -1) * (slV / 100)) : slV
    out.sl = window.HL.roundPx(rawPx, szDecimals)
  }
  if (out.tp && (isLong ? out.tp <= entry : out.tp >= entry)) {
    out.err = `TP ต้อง${isLong ? 'สูงกว่า' : 'ต่ำกว่า'}ราคาตอนนี้ (${fmtPx(entry)})`
  }
  if (out.sl && (isLong ? out.sl >= entry : out.sl <= entry)) {
    out.err = `SL ต้อง${isLong ? 'ต่ำกว่า' : 'สูงกว่า'}ราคาตอนนี้ (${fmtPx(entry)})`
  }
  return out
}

export function normKey(k: string): string | null {
  let trimmed = (k || '').trim()
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) trimmed = '0x' + trimmed
  return /^0x[0-9a-fA-F]{64}$/.test(trimmed) ? trimmed : null
}
