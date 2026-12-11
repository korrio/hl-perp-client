import { useLiveQuery } from '@tanstack/react-db'
import { useQuery } from '@tanstack/react-query'
import {
  BookMarked,
  Layers,
  Settings2,
  ShieldAlert,
  TrendingUp,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { JournalView } from './components/JournalView'
import {
  type HlRawOrder,
  type HlRawPosition,
  PositionsView,
} from './components/PositionsView'
import { PriceFlash } from './components/PriceFlash'
import { LS_KEYS, SetupSheet } from './components/SetupSheet'
import { TradeTicketView } from './components/TradeTicketView'
import { WatchdogLearnView } from './components/WatchdogLearnView'
import { api } from './lib/api'
import { hlAlertsCollection } from './lib/collections'
import type { HlWallet } from './lib/hl.d'
import { type HlNetwork, useHlStream } from './lib/hl-ws'
import { COINS, type Coin, normKey, shortAddr } from './lib/math'

type Tab = 'trade' | 'pos' | 'journal' | 'watchdog'

function loadInitialSession() {
  const net: HlNetwork =
    localStorage.getItem(LS_KEYS.net) === 'mainnet' ? 'mainnet' : 'testnet'
  const savedMain = localStorage.getItem(LS_KEYS.main) ?? ''
  const savedKey = localStorage.getItem(LS_KEYS.key)
  let wallet: HlWallet | null = null
  if (savedKey && window.ethers) {
    const nk = normKey(savedKey)
    if (nk) {
      try {
        wallet = new window.ethers.Wallet(nk)
      } catch {
        wallet = null
      }
    }
  }
  return { net, savedMain, wallet }
}

export function App() {
  const initial = useMemo(() => loadInitialSession(), [])
  const [network, setNetwork] = useState<HlNetwork>(initial.net)
  const [userAddress, setUserAddress] = useState<string>(initial.savedMain || 'demo')
  const [wallet, setWallet] = useState<HlWallet | null>(initial.wallet)
  const [readOnly, setReadOnly] = useState<boolean>(!initial.wallet)
  const [screen, setScreen] = useState<'setup' | 'app'>(
    initial.wallet && initial.savedMain ? 'app' : 'app'
  )
  const [tab, setTab] = useState<Tab>('trade')
  const [coin, setCoin] = useState<Coin>('ETH')

  // Real-time sub-second Hyperliquid market data via Elysia /ws/hl
  const stream = useHlStream(network)

  // Client-side HL signing client (zero private keys ever leave browser!)
  const hlClient = useMemo(() => {
    if (!window.HL) return null
    return new window.HL.Client({ network, signer: wallet })
  }, [network, wallet])

  // TanStack Query: Account state + open orders (only for valid 0x address)
  const hasRealAddr = /^0x[0-9a-fA-F]{40}$/.test(userAddress)
  const accountQuery = useQuery({
    queryKey: ['hl-account', network, userAddress],
    enabled: screen === 'app' && hasRealAddr,
    refetchInterval: 6000,
    queryFn: async () => {
      const { data, error } = await api.api.hl.account.get({
        query: { network, user: userAddress },
      })
      if (error || !data || 'error' in data) {
        throw new Error('Failed to load Hyperliquid account')
      }
      return data
    },
  })

  // Reactive triggered Watchdog alerts count from TanStack DB
  const { data: alerts = [] } = useLiveQuery((q) =>
    q.from({ r: hlAlertsCollection })
  )
  const triggeredAlertsCount = alerts.filter(
    (a) =>
      a.network === network &&
      a.user_address === userAddress.toLowerCase() &&
      a.status === 'triggered'
  ).length

  const accountData = accountQuery.data
  const state = (accountData?.state ?? null) as {
    marginSummary?: { accountValue?: string; totalMarginUsed?: string }
    crossMarginSummary?: { accountValue?: string; totalMarginUsed?: string }
    crossMaintenanceMarginUsed?: string
    withdrawable?: string
    assetPositions?: { position?: HlRawPosition }[]
  } | null

  const positions: HlRawPosition[] = useMemo(() => {
    return (state?.assetPositions ?? [])
      .map((x) => x.position)
      .filter((p): p is HlRawPosition => !!p && Number(p.szi) !== 0)
  }, [state])

  const orders: HlRawOrder[] = useMemo(() => {
    return (accountData?.orders ?? []) as unknown as HlRawOrder[]
  }, [accountData])

  const accountValue = Number(state?.marginSummary?.accountValue ?? NaN)
  const freeUsd = useMemo(() => {
    if (!state) return NaN
    const ms = state.crossMarginSummary ?? state.marginSummary
    const byMargin =
      Number(ms?.accountValue ?? NaN) - Number(ms?.totalMarginUsed ?? NaN)
    const w = Number(state.withdrawable ?? NaN)
    const best = Math.max(
      Number.isFinite(w) ? w : 0,
      Number.isFinite(byMargin) ? byMargin : 0
    )
    return Number.isFinite(w) || Number.isFinite(byMargin) ? best : NaN
  }, [state])

  const crossBacking = useMemo(() => {
    if (!state) return NaN
    const ms = state.crossMarginSummary ?? state.marginSummary
    return (
      Number(ms?.accountValue ?? NaN) -
      (Number(state.crossMaintenanceMarginUsed ?? 0) || 0)
    )
  }, [state])

  const handleForgetKey = () => {
    setWallet(null)
    setReadOnly(true)
    localStorage.removeItem(LS_KEYS.key)
  }

  return (
    <div className="min-h-screen bg-[#080d16] text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#090f1b]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            <span className="font-mono text-sm font-bold tracking-tight text-white">
              HL<span className="text-emerald-400">TRADE</span>
              <span className="ml-1 text-[11px] font-normal text-slate-400">v3</span>
            </span>
            <button
              type="button"
              onClick={() =>
                setNetwork((n) => (n === 'testnet' ? 'mainnet' : 'testnet'))
              }
              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                network === 'mainnet'
                  ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              }`}
              title="แตะเพื่อสลับ Testnet / Mainnet"
            >
              {network}
            </button>
            <span className="hidden items-center gap-1 rounded-full border border-slate-800 bg-[#0d1422] px-2 py-0.5 font-mono text-[10px] text-slate-300 sm:inline-flex">
              {stream.relayConnected && stream.upstreamWsConnected ? (
                <Wifi className="h-3 w-3 text-emerald-400" />
              ) : (
                <WifiOff className="h-3 w-3 text-amber-400" />
              )}
              {stream.upstreamWsConnected ? 'HL WS Live' : 'Syncing'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden rounded-lg border border-slate-800 bg-[#0d1422] px-2.5 py-1 font-mono text-[11px] text-slate-300 sm:inline">
              {shortAddr(userAddress)}
              {readOnly ? ' · Watch' : ' · Signed'}
            </span>
            <button
              type="button"
              onClick={() => setScreen((s) => (s === 'setup' ? 'app' : 'setup'))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Settings2 className="h-3.5 w-3.5" />
              {screen === 'setup' ? 'กลับหน้าเทรด' : 'กุญแจ / ตั้งค่า'}
            </button>
          </div>
        </div>

        {/* Sticky Coin Strip (BTC / ETH / SOL / HYPE live prices from Hyperliquid WS) */}
        {screen === 'app' ? (
          <div className="mx-auto grid max-w-5xl grid-cols-4 gap-1.5 border-t border-slate-800/70 px-4 py-2">
            {COINS.map((c) => {
              const px = stream.mids[c] ?? NaN
              const ctx = stream.ctxByCoin[c]
              const chg =
                ctx && ctx.prevDayPx > 0 && px > 0
                  ? ((px / ctx.prevDayPx) - 1) * 100
                  : NaN
              const active = coin === c
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCoin(c)}
                  className={`flex flex-col items-start rounded-xl border px-2.5 py-1.5 text-left transition sm:flex-row sm:items-center sm:justify-between ${
                    active
                      ? 'border-emerald-500/60 bg-emerald-500/10'
                      : 'border-slate-800/80 bg-[#0b1220] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-xs font-bold text-white">{c}</span>
                    {Number.isFinite(chg) ? (
                      <span
                        className={`hidden font-mono text-[10px] sm:inline ${
                          chg >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {chg >= 0 ? '+' : ''}
                        {chg.toFixed(1)}%
                      </span>
                    ) : null}
                  </div>
                  <PriceFlash
                    price={px}
                    prefix="$"
                    className="font-mono text-xs font-semibold text-slate-200"
                  />
                </button>
              )
            })}
          </div>
        ) : null}

        {/* Desktop Nav Tabs */}
        {screen === 'app' ? (
          <nav className="mx-auto hidden max-w-5xl items-center gap-1 border-t border-slate-800/60 px-4 md:flex">
            <NavTab
              active={tab === 'trade'}
              onClick={() => setTab('trade')}
              icon={<TrendingUp className="h-4 w-4" />}
              label="ส่งคำสั่ง"
            />
            <NavTab
              active={tab === 'pos'}
              onClick={() => setTab('pos')}
              icon={<Layers className="h-4 w-4" />}
              label="โพซิชัน"
              badge={positions.length > 0 ? String(positions.length) : undefined}
            />
            <NavTab
              active={tab === 'journal'}
              onClick={() => setTab('journal')}
              icon={<BookMarked className="h-4 w-4" />}
              label="สมุดเทรด (Journal)"
            />
            <NavTab
              active={tab === 'watchdog'}
              onClick={() => setTab('watchdog')}
              icon={<ShieldAlert className="h-4 w-4" />}
              label="เฝ้าระวัง & ความรู้"
              badge={
                triggeredAlertsCount > 0 ? `${triggeredAlertsCount}!` : undefined
              }
              danger={triggeredAlertsCount > 0}
            />
          </nav>
        ) : null}
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-5xl px-4 py-5">
        {screen === 'setup' ? (
          <SetupSheet
            network={network}
            initialMain={userAddress === 'demo' ? '' : userAddress}
            existingWallet={wallet}
            onChangeNetwork={setNetwork}
            onConnect={({ network: n, main, wallet: w, readOnly: ro }) => {
              setNetwork(n)
              setUserAddress(main)
              setWallet(w)
              setReadOnly(ro)
              setScreen('app')
            }}
            onForgetKey={handleForgetKey}
          />
        ) : tab === 'trade' ? (
          <TradeTicketView
            network={network}
            userAddress={userAddress}
            readOnly={readOnly}
            coin={coin}
            midPrice={stream.mids[coin] ?? NaN}
            assetMeta={stream.universeByCoin[coin]}
            assetCtx={stream.ctxByCoin[coin]}
            accountValue={accountValue}
            freeUsd={freeUsd}
            crossBacking={crossBacking}
            hlClient={hlClient}
            onOrderComplete={(_, ok) => {
              if (ok) setTab('pos')
            }}
          />
        ) : tab === 'pos' ? (
          <PositionsView
            network={network}
            userAddress={userAddress}
            readOnly={readOnly}
            positions={positions}
            orders={orders}
            mids={stream.mids}
            ctxByCoin={stream.ctxByCoin}
            universeByCoin={stream.universeByCoin}
            accountValue={accountValue}
            freeUsd={freeUsd}
            hlClient={hlClient}
            isFetchingAccount={accountQuery.isFetching}
            onRefreshAccount={() => void accountQuery.refetch()}
            onOpenJournalTab={() => setTab('journal')}
          />
        ) : tab === 'journal' ? (
          <JournalView network={network} userAddress={userAddress} />
        ) : (
          <WatchdogLearnView
            network={network}
            userAddress={userAddress}
            selectedCoin={coin}
            mids={stream.mids}
            ctxByCoin={stream.ctxByCoin}
            universeByCoin={stream.universeByCoin}
            freeUsd={freeUsd}
          />
        )}
      </main>

      {/* Mobile Bottom Dock (Thumb-friendly like original hltrade2!) */}
      {screen === 'app' ? (
        <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-slate-800 bg-[#090f1b]/95 px-2 py-1.5 backdrop-blur-md md:hidden">
          <MobileTab
            active={tab === 'trade'}
            onClick={() => setTab('trade')}
            icon={<TrendingUp className="h-4 w-4" />}
            label="ส่งคำสั่ง"
          />
          <MobileTab
            active={tab === 'pos'}
            onClick={() => setTab('pos')}
            icon={<Layers className="h-4 w-4" />}
            label={`โพซิชัน${positions.length ? ` (${positions.length})` : ''}`}
          />
          <MobileTab
            active={tab === 'journal'}
            onClick={() => setTab('journal')}
            icon={<BookMarked className="h-4 w-4" />}
            label="สมุดเทรด"
          />
          <MobileTab
            active={tab === 'watchdog'}
            onClick={() => setTab('watchdog')}
            icon={<ShieldAlert className="h-4 w-4" />}
            label="เฝ้าระวัง"
          />
        </nav>
      ) : null}
    </div>
  )
}

function NavTab({
  active,
  onClick,
  icon,
  label,
  badge,
  danger,
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  badge?: string
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition ${
        active
          ? 'border-emerald-400 text-white'
          : 'border-transparent text-slate-400 hover:text-slate-200'
      }`}
    >
      {icon}
      <span>{label}</span>
      {badge ? (
        <span
          className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
            danger
              ? 'bg-rose-500/20 text-rose-300'
              : 'bg-emerald-500/15 text-emerald-300'
          }`}
        >
          {badge}
        </span>
      ) : null}
    </button>
  )
}

function MobileTab({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] font-medium ${
        active ? 'text-emerald-400' : 'text-slate-400'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

export default App
