import { Eye, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { HlWallet } from '../lib/hl.d'
import type { HlNetwork } from '../lib/hl-ws'
import { normKey } from '../lib/math'

export const LS_KEYS = {
  net: 'hltrade.net',
  main: 'hltrade.main',
  key: 'hltrade.key',
}

interface SetupSheetProps {
  network: HlNetwork
  initialMain: string
  existingWallet: HlWallet | null
  onChangeNetwork: (net: HlNetwork) => void
  onConnect: (opts: {
    network: HlNetwork
    main: string
    wallet: HlWallet | null
    readOnly: boolean
  }) => void
  onForgetKey: () => void
}

export function SetupSheet({
  network,
  initialMain,
  existingWallet,
  onChangeNetwork,
  onConnect,
  onForgetKey,
}: SetupSheetProps) {
  const [rawKey, setRawKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [mainInput, setMainInput] = useState(initialMain)
  const [remember, setRemember] = useState(() => Boolean(localStorage.getItem(LS_KEYS.key)))
  const [err, setErr] = useState('')

  const derivedWallet = useMemo(() => {
    if (!rawKey.trim()) return existingWallet
    const nk = normKey(rawKey)
    if (!nk || !window.ethers) return null
    try {
      return new window.ethers.Wallet(nk)
    } catch {
      return null
    }
  }, [rawKey, existingWallet])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')

    if (rawKey.trim() && !derivedWallet) {
      setErr('กุญแจไม่ถูกต้อง ต้องเป็น hex 64 ตัว (ขึ้นต้น 0x ได้)')
      return
    }
    if (!derivedWallet) {
      setErr('กรุณาใส่กุญแจ Agent หรือกดเข้าดูแบบ Watch-Only ด้านล่าง')
      return
    }
    const trimmedMain = mainInput.trim()
    if (!window.ethers?.isAddress(trimmedMain)) {
      setErr('ที่อยู่บัญชีหลักไม่ถูกต้อง (ต้องเป็น 0x + 40 ตัวอักษร)')
      return
    }

    const checksumMain = window.ethers.getAddress(trimmedMain)
    localStorage.setItem(LS_KEYS.net, network)
    localStorage.setItem(LS_KEYS.main, checksumMain)

    if (remember) {
      const nk = normKey(rawKey)
      if (nk) localStorage.setItem(LS_KEYS.key, nk)
    } else {
      localStorage.removeItem(LS_KEYS.key)
    }

    onConnect({
      network,
      main: checksumMain,
      wallet: derivedWallet,
      readOnly: false,
    })
  }

  const handleWatchOnly = () => {
    setErr('')
    const trimmedMain = mainInput.trim()
    if (trimmedMain && !window.ethers?.isAddress(trimmedMain)) {
      setErr('ที่อยู่บัญชีหลักไม่ถูกต้อง (หรือเว้นว่างเพื่อดูโหมด Demo)')
      return
    }
    const addr = trimmedMain ? window.ethers.getAddress(trimmedMain) : 'demo'
    localStorage.setItem(LS_KEYS.net, network)
    if (trimmedMain) localStorage.setItem(LS_KEYS.main, addr)

    onConnect({
      network,
      main: addr,
      wallet: null,
      readOnly: true,
    })
  }

  return (
    <div className="mx-auto max-w-lg py-6">
      <div className="rounded-2xl border border-slate-800/90 bg-[#0d1422] p-5 shadow-2xl sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white">
              เชื่อมกุญแจ Agent · HyperTradeJournal
            </h1>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
              เซ็นคำสั่งฝั่งเบราว์เซอร์ด้วย <code className="font-mono text-emerald-300">hl.js</code>{' '}
              ตัวเดิมทุกไบต์ — <strong className="text-slate-200">กุญแจไม่เคยส่งไป Elysia / Postgres</strong>
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {/* Network selector */}
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-300">เครือข่าย</span>
            <div className="grid grid-cols-2 gap-2">
              {(['testnet', 'mainnet'] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => onChangeNetwork(n)}
                  className={`rounded-xl border px-3 py-2.5 text-left transition ${
                    network === n
                      ? n === 'mainnet'
                        ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                        : 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#080d16] text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="font-mono text-xs font-bold uppercase">{n}</div>
                  <div className="text-[11px] opacity-80">
                    {n === 'testnet' ? 'เงินทดลอง (แนะนำ)' : 'เงินจริง Mainnet'}
                  </div>
                </button>
              ))}
            </div>
            {network === 'mainnet' ? (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                Mainnet ใช้เงินจริง — ควรทดสอบ flow ทั้งหมดบน Testnet ก่อนเสมอ
              </p>
            ) : null}
          </div>

          {/* Agent Private Key */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300" htmlFor="agentKey">
              กุญแจ Agent (Private Key)
            </label>
            <div className="flex gap-2">
              <input
                id="agentKey"
                type={showKey ? 'text' : 'password'}
                value={rawKey}
                onChange={(e) => setRawKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  existingWallet
                    ? 'ใช้กุญแจเดิมในหน่วยความจำ (ใส่ใหม่เพื่อเปลี่ยน)'
                    : '0x… hex 64 ตัว'
                }
                className="flex-1 rounded-xl border border-slate-700 bg-[#070b12] px-3 py-2.5 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                className="rounded-xl border border-slate-700 bg-slate-800/70 px-3 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                {showKey ? 'ซ่อน' : 'ดู'}
              </button>
            </div>
            {derivedWallet ? (
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 font-mono text-[11px] text-emerald-200">
                <div className="text-[10px] text-emerald-400">ที่อยู่ Agent จากกุญแจนี้</div>
                <div className="break-all">{derivedWallet.address}</div>
              </div>
            ) : null}
          </div>

          {/* Main Account Address */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300" htmlFor="mainAddr">
              ที่อยู่บัญชีหลัก (Main Account)
            </label>
            <input
              id="mainAddr"
              type="text"
              value={mainInput}
              onChange={(e) => setMainInput(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="0x… กระเป๋าที่ฝากเงินไว้ (ใช้เฉพาะอ่านข้อมูลและ sync journal)"
              className="w-full rounded-xl border border-slate-700 bg-[#070b12] px-3 py-2.5 font-mono text-xs text-white focus:border-emerald-500 focus:outline-none"
            />
          </div>

          {/* Remember Checkbox */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-[#080d16] p-3 text-xs">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="mt-0.5 accent-emerald-500"
            />
            <div>
              <span className="font-medium text-slate-200">จำไว้ในเครื่องนี้</span>
              <p className="text-[11px] text-slate-400">
                เก็บใน localStorage key เดียวกับ /trade2 เดิม (ไม่เข้ารหัส ใช้เฉพาะเครื่องส่วนตัว)
              </p>
            </div>
          </label>

          {err ? (
            <p className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
              {err}
            </p>
          ) : null}

          <div className="space-y-2 pt-1">
            <button
              type="submit"
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(16,185,129,0.2)] transition hover:bg-emerald-400"
            >
              <KeyRound className="h-4 w-4" />
              เริ่มเทรด (Sign ฝั่งเบราว์เซอร์)
            </button>

            <button
              type="button"
              onClick={handleWatchOnly}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-2.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20"
            >
              <Eye className="h-4 w-4" />
              เข้าดูแบบ Watch-Only / Demo (ไม่ต้องใส่กุญแจ — ลอง WS + ElectricSQL Journal ได้ทันที)
            </button>

            {existingWallet || localStorage.getItem(LS_KEYS.key) ? (
              <button
                type="button"
                onClick={() => {
                  setRawKey('')
                  setRemember(false)
                  onForgetKey()
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                ลบกุญแจออกจากเครื่องนี้
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </div>
  )
}
