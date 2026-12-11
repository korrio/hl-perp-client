import { sql } from '../db'
import { marketFeed } from './market-feed'

interface MonitorRow {
  id: string
  name: string
  kind: 'price' | 'http'
  target: string
  condition: 'above' | 'below' | 'status_ok'
  threshold: number
  status: 'healthy' | 'alerting' | 'degraded' | 'paused'
  enabled: boolean
}

type WatchdogListener = (event: {
  type: 'incident_opened' | 'monitor_recovered'
  monitorId: string
  monitorName: string
  message: string
  ts: number
}) => void

class WatchdogEngine {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false
  private listeners = new Set<WatchdogListener>()

  start() {
    // Run shortly after boot, then every 5 seconds
    setTimeout(() => void this.tick(), 2500)
    this.timer = setInterval(() => void this.tick(), 5000)
  }

  subscribe(listener: WatchdogListener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(event: Parameters<WatchdogListener>[0]) {
    for (const listener of this.listeners) {
      listener(event)
    }
  }

  async tick() {
    if (this.running) return
    this.running = true
    try {
      const monitors = await sql<MonitorRow[]>`
        SELECT id, name, kind, target, condition, threshold, status, enabled
        FROM monitors
        WHERE enabled = true
      `

      await Promise.all(monitors.map((monitor) => this.evaluateMonitor(monitor)))
    } catch (err) {
      console.error('[watchdog] Tick failed:', err instanceof Error ? err.message : err)
    } finally {
      this.running = false
    }
  }

  private async evaluateMonitor(monitor: MonitorRow) {
    let lastValue: number | null = null
    let latencyMs: number | null = null
    let nextStatus: MonitorRow['status'] = 'healthy'
    let breachSummary = ''

    if (monitor.kind === 'price') {
      const price = marketFeed.getPrice(monitor.target)
      if (price === null) return
      lastValue = price
      latencyMs = Math.floor(8 + Math.random() * 14)

      if (monitor.condition === 'above' && price >= monitor.threshold) {
        nextStatus = 'alerting'
        breachSummary = `${monitor.target} crossed above $${monitor.threshold.toLocaleString()} (live: $${price.toLocaleString()}).`
      } else if (monitor.condition === 'below' && price <= monitor.threshold) {
        nextStatus = 'alerting'
        breachSummary = `${monitor.target} dropped below $${monitor.threshold.toLocaleString()} (live: $${price.toLocaleString()}).`
      }
    } else if (monitor.kind === 'http') {
      const started = performance.now()
      try {
        const res = await fetch(monitor.target, {
          method: 'GET',
          signal: AbortSignal.timeout(3500),
        })
        latencyMs = Math.round(performance.now() - started)
        lastValue = res.status

        if (!res.ok) {
          nextStatus = 'alerting'
          breachSummary = `HTTP probe returned status ${res.status} (${latencyMs}ms) for ${monitor.target}.`
        } else if (monitor.threshold > 0 && latencyMs > monitor.threshold) {
          nextStatus = 'degraded'
          breachSummary = `HTTP latency ${latencyMs}ms exceeded threshold ${monitor.threshold}ms on ${monitor.target}.`
        }
      } catch (err) {
        latencyMs = Math.round(performance.now() - started)
        lastValue = 0
        nextStatus = 'alerting'
        breachSummary = `HTTP probe unreachable (${err instanceof Error ? err.message : 'timeout'}) for ${monitor.target}.`
      }
    }

    await sql`
      UPDATE monitors
      SET
        last_value = ${lastValue},
        latency_ms = ${latencyMs},
        status = ${nextStatus},
        last_checked_at = NOW()
      WHERE id = ${monitor.id}
    `

    if (nextStatus === 'alerting') {
      await this.ensureIncident(monitor, lastValue, breachSummary)
    } else if (monitor.status === 'alerting' && nextStatus === 'healthy') {
      this.emit({
        type: 'monitor_recovered',
        monitorId: monitor.id,
        monitorName: monitor.name,
        message: `${monitor.name} recovered to healthy state`,
        ts: Date.now(),
      })
    }
  }

  private async ensureIncident(
    monitor: MonitorRow,
    triggerValue: number | null,
    summary: string
  ) {
    // Deduplicate: do not spam new incidents while one is already open/investigating for this monitor
    const existing = await sql<{ id: string }[]>`
      SELECT id FROM incidents
      WHERE monitor_id = ${monitor.id}
        AND status IN ('open', 'investigating')
      LIMIT 1
    `
    if (existing.length > 0) return

    const incidentId = `inc-${crypto.randomUUID().slice(0, 8)}`
    const title =
      monitor.kind === 'price'
        ? `Price Breach: ${monitor.name}`
        : `Endpoint Alert: ${monitor.name}`

    await sql`
      INSERT INTO incidents (id, monitor_id, title, summary, severity, status, symbol, trigger_value, assignee)
      VALUES (
        ${incidentId},
        ${monitor.id},
        ${title},
        ${summary},
        ${monitor.kind === 'http' ? 'critical' : 'high'},
        'open',
        ${monitor.kind === 'price' ? monitor.target.toUpperCase() : null},
        ${triggerValue},
        'Watchdog-Auto'
      )
    `

    this.emit({
      type: 'incident_opened',
      monitorId: monitor.id,
      monitorName: monitor.name,
      message: summary,
      ts: Date.now(),
    })
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }
}

export const watchdogEngine = new WatchdogEngine()
