// Ambient TypeScript declarations for the vendored byte-identical hl.js + ethers@6.17.0

export interface HlResponseStatus {
  ok: boolean
  kind: string
  th: string
  en: string
}

export interface HlWallet {
  address: string
  privateKey: string
  signingKey: unknown
}

export interface HlClientInstance {
  isMainnet: boolean
  base: string
  signer: HlWallet | null
  info: (body: Record<string, unknown>) => Promise<unknown>
  exchange: (action: Record<string, unknown>) => Promise<unknown>
}

export interface HlGlobal {
  API: { mainnet: string; testnet: string }
  TRIGGER_SLIPPAGE: number
  floatToWire: (x: number) => string
  roundPx: (px: number, szDecimals: number) => number
  roundSz: (sz: number, szDecimals: number) => number
  roundSzDown: (sz: number, szDecimals: number) => number
  marketPx: (mid: number, isBuy: boolean, slippage: number, szDecimals: number) => number
  updateLeverageAction: (asset: number, isCross: boolean, leverage: number) => Record<string, unknown>
  cancelAction: (cancels: { asset: number; oid: number }[]) => Record<string, unknown>
  buildOpen: (p: {
    asset: number
    isBuy: boolean
    sz: number
    mid: number
    slippage: number
    szDecimals: number
    tpPx?: number | null
    slPx?: number | null
  }) => Record<string, unknown>
  buildPositionTpsl: (p: {
    asset: number
    posIsLong: boolean
    sz: number
    szDecimals: number
    tpPx?: number | null
    slPx?: number | null
  }) => Record<string, unknown>
  buildClose: (p: {
    asset: number
    posIsLong: boolean
    sz: number
    mid: number
    slippage: number
    szDecimals: number
  }) => Record<string, unknown>
  describeResponse: (resp: unknown) => HlResponseStatus[]
  thaiFor: (msg: string) => string
  Client: new (opts: { network: 'testnet' | 'mainnet'; signer?: HlWallet | null }) => HlClientInstance
}

declare global {
  interface Window {
    HL: HlGlobal
    ethers: {
      Wallet: new (key: string) => HlWallet
      isAddress: (addr: string) => boolean
      getAddress: (addr: string) => string
    }
  }
}

export {}
