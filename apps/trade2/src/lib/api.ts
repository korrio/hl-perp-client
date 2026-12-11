import type { App } from '@aegis/api'
import { treaty } from '@elysiajs/eden'

export const API_BASE_URL =
  import.meta.env.VITE_API_URL ??
  (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4000')

export const WS_BASE_URL =
  import.meta.env.VITE_WS_URL ??
  (typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
    : 'ws://localhost:4000')

export const api = treaty<App>(API_BASE_URL)
