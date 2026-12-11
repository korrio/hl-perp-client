import { cors } from '@elysiajs/cors'
import { Elysia, t } from 'elysia'
import { ELECTRIC_URL, sql, withTxid } from './db'
import { hlRoutes } from './routes/hl'
import { hlStreamService } from './services/hl-stream'
import { marketFeed } from './services/market-feed'
import { type ClientWsMessage, warRoomHub } from './services/war-room-hub'
import { watchdogEngine } from './services/watchdog'

const ALLOWED_SHAPE_TABLES = new Set([
  'monitors',
  'incidents',
  'strategies',
  'war_room_notes',
  'hl_trade_trips',
  'hl_journal_entries',
  'hl_alert_rules',
])

const PORT = Number(process.env.PORT ?? 4000)

const app = new Elysia()
  .use(
    cors({
      origin: true,
      allowedHeaders: ['Content-Type', 'Authorization'],
      exposeHeaders: [
        'electric-offset',
        'electric-handle',
        'electric-schema',
        'electric-cursor',
        'electric-up-to-date',
        'electric-chunk-last-offset',
      ],
    })
  )
  .use(hlRoutes)

  // ---------------------------------------------------------------------------
  // Health & Market Diagnostics (Consumed via TanStack Query + Eden)
  // ---------------------------------------------------------------------------
  .get('/api/health', async () => {
    let postgresOk = false
    let electricOk = false

    try {
      await sql`SELECT 1`
      postgresOk = true
    } catch {
      postgresOk = false
    }

    try {
      const res = await fetch(`${ELECTRIC_URL}/v1/health`, {
        signal: AbortSignal.timeout(2000),
      })
      electricOk = res.ok
    } catch {
      electricOk = false
    }

    return {
      status: postgresOk && electricOk ? 'healthy' : 'degraded',
      postgresOk,
      electricOk,
      marketSource: marketFeed.getSource(),
      onlinePeers: warRoomHub.getPeers().length,
      timestamp: Date.now(),
    }
  })

  .get('/api/market/snapshot', () => ({
    source: marketFeed.getSource(),
    ticks: marketFeed.getSnapshot(),
    timestamp: Date.now(),
  }))

  .get('/api/market/history', () => ({
    source: marketFeed.getSource(),
    history: marketFeed.getHistory(),
    timestamp: Date.now(),
  }))

  // ---------------------------------------------------------------------------
  // ElectricSQL Shape Proxy
  // Allows TanStack DB electricCollectionOptions to sync through Elysia
  // (where auth / tenant filtering can be added cleanly)
  // ---------------------------------------------------------------------------
  .get('/api/shapes/:table', async ({ params, request, set }) => {
    const table = params.table
    if (!ALLOWED_SHAPE_TABLES.has(table)) {
      set.status = 400
      return { error: `Table "${table}" is not exposed for Electric sync` }
    }

    const incomingUrl = new URL(request.url)
    const upstreamUrl = new URL('/v1/shape', ELECTRIC_URL)

    incomingUrl.searchParams.forEach((value, key) => {
      upstreamUrl.searchParams.set(key, value)
    })
    upstreamUrl.searchParams.set('table', table)

    const upstreamRes = await fetch(upstreamUrl.toString(), {
      method: 'GET',
      signal: request.signal,
    })

    const headers = new Headers()
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      // Strip encoding/length headers since Bun fetch transparently decompresses
      if (
        lower === 'content-encoding' ||
        lower === 'content-length' ||
        lower === 'transfer-encoding' ||
        lower === 'access-control-allow-origin'
      ) {
        return
      }
      headers.set(key, value)
    })
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set(
      'Access-Control-Expose-Headers',
      'electric-offset, electric-handle, electric-schema, electric-cursor, electric-up-to-date, electric-chunk-last-offset'
    )

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers,
    })
  })

  // ---------------------------------------------------------------------------
  // Monitors CRUD (Returns txid for ElectricSQL + TanStack DB optimistic sync)
  // ---------------------------------------------------------------------------
  .get('/api/monitors', async () => {
    const rows = await sql`SELECT * FROM monitors ORDER BY created_at DESC`
    return { items: rows }
  })

  .post(
    '/api/monitors',
    async ({ body }) => {
      const id = body.id ?? `mon-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO monitors (id, name, kind, target, condition, threshold, status, enabled, last_checked_at)
          VALUES (
            ${id},
            ${body.name},
            ${body.kind},
            ${body.target},
            ${body.condition},
            ${body.threshold},
            ${body.enabled === false ? 'paused' : 'healthy'},
            ${body.enabled ?? true},
            NOW()
          )
          RETURNING *
        `
        return row
      })

      // Trigger immediate check in background
      void watchdogEngine.tick()
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        name: t.String({ minLength: 1 }),
        kind: t.Union([t.Literal('price'), t.Literal('http')]),
        target: t.String({ minLength: 1 }),
        condition: t.Union([
          t.Literal('above'),
          t.Literal('below'),
          t.Literal('status_ok'),
        ]),
        threshold: t.Number(),
        enabled: t.Optional(t.Boolean()),
      }),
    }
  )

  .patch(
    '/api/monitors/:id',
    async ({ params, body, set }) => {
      const { data, txid } = await withTxid(async (tx) => {
        const [existing] = await tx`SELECT * FROM monitors WHERE id = ${params.id}`
        if (!existing) return null

        const nextEnabled = body.enabled ?? existing.enabled
        const nextStatus =
          body.status ?? (nextEnabled ? (existing.status === 'paused' ? 'healthy' : existing.status) : 'paused')

        const [row] = await tx`
          UPDATE monitors
          SET
            name = ${body.name ?? existing.name},
            threshold = ${body.threshold ?? existing.threshold},
            condition = ${body.condition ?? existing.condition},
            enabled = ${nextEnabled},
            status = ${nextStatus}
          WHERE id = ${params.id}
          RETURNING *
        `
        return row
      })

      if (!data) {
        set.status = 404
        return { error: 'Monitor not found' }
      }
      return { item: data, txid }
    },
    {
      body: t.Object({
        name: t.Optional(t.String()),
        threshold: t.Optional(t.Number()),
        condition: t.Optional(
          t.Union([t.Literal('above'), t.Literal('below'), t.Literal('status_ok')])
        ),
        enabled: t.Optional(t.Boolean()),
        status: t.Optional(
          t.Union([
            t.Literal('healthy'),
            t.Literal('alerting'),
            t.Literal('degraded'),
            t.Literal('paused'),
          ])
        ),
      }),
    }
  )

  .post('/api/monitors/:id/simulate-breach', async ({ params, set }) => {
    const { data, txid } = await withTxid(async (tx) => {
      const [monitor] = await tx`SELECT * FROM monitors WHERE id = ${params.id}`
      if (!monitor) return null

      const liveVal =
        monitor.kind === 'price'
          ? marketFeed.getPrice(monitor.target) ?? monitor.threshold
          : 503

      await tx`
        UPDATE monitors
        SET status = 'alerting', last_value = ${liveVal}, last_checked_at = NOW()
        WHERE id = ${params.id}
      `

      const incidentId = `inc-${crypto.randomUUID().slice(0, 8)}`
      const [incident] = await tx`
        INSERT INTO incidents (id, monitor_id, title, summary, severity, status, symbol, trigger_value, assignee)
        VALUES (
          ${incidentId},
          ${monitor.id},
          ${`[SIMULATED] ${monitor.name} Breach`},
          ${`Simulated watchdog breach triggered on ${monitor.target} (value: ${liveVal}). War room alerted in real time via ElectricSQL.`},
          ${monitor.kind === 'http' ? 'critical' : 'high'},
          'open',
          ${monitor.kind === 'price' ? String(monitor.target).toUpperCase() : null},
          ${liveVal},
          'OnCall-Lead'
        )
        RETURNING *
      `
      return incident
    })

    if (!data) {
      set.status = 404
      return { error: 'Monitor not found' }
    }
    return { incident: data, txid }
  })

  .delete('/api/monitors/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM monitors WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // Incidents CRUD
  // ---------------------------------------------------------------------------
  .get('/api/incidents', async () => {
    const rows = await sql`SELECT * FROM incidents ORDER BY created_at DESC`
    return { items: rows }
  })

  .post(
    '/api/incidents',
    async ({ body }) => {
      const id = body.id ?? `inc-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO incidents (id, monitor_id, title, summary, severity, status, symbol, trigger_value, assignee)
          VALUES (
            ${id},
            ${body.monitor_id ?? null},
            ${body.title},
            ${body.summary ?? ''},
            ${body.severity ?? 'high'},
            ${body.status ?? 'open'},
            ${body.symbol ?? null},
            ${body.trigger_value ?? null},
            ${body.assignee ?? 'Unassigned'}
          )
          RETURNING *
        `
        return row
      })
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        monitor_id: t.Optional(t.Nullable(t.String())),
        title: t.String({ minLength: 1 }),
        summary: t.Optional(t.String()),
        severity: t.Optional(
          t.Union([t.Literal('critical'), t.Literal('high'), t.Literal('medium')])
        ),
        status: t.Optional(
          t.Union([
            t.Literal('open'),
            t.Literal('investigating'),
            t.Literal('mitigated'),
            t.Literal('resolved'),
          ])
        ),
        symbol: t.Optional(t.Nullable(t.String())),
        trigger_value: t.Optional(t.Nullable(t.Number())),
        assignee: t.Optional(t.String()),
      }),
    }
  )

  .patch(
    '/api/incidents/:id',
    async ({ params, body, set }) => {
      const { data, txid } = await withTxid(async (tx) => {
        const [existing] = await tx`SELECT * FROM incidents WHERE id = ${params.id}`
        if (!existing) return null

        const [row] = await tx`
          UPDATE incidents
          SET
            title = ${body.title ?? existing.title},
            summary = ${body.summary ?? existing.summary},
            severity = ${body.severity ?? existing.severity},
            status = ${body.status ?? existing.status},
            assignee = ${body.assignee ?? existing.assignee},
            updated_at = NOW()
          WHERE id = ${params.id}
          RETURNING *
        `
        return row
      })

      if (!data) {
        set.status = 404
        return { error: 'Incident not found' }
      }
      return { item: data, txid }
    },
    {
      body: t.Object({
        title: t.Optional(t.String()),
        summary: t.Optional(t.String()),
        severity: t.Optional(
          t.Union([t.Literal('critical'), t.Literal('high'), t.Literal('medium')])
        ),
        status: t.Optional(
          t.Union([
            t.Literal('open'),
            t.Literal('investigating'),
            t.Literal('mitigated'),
            t.Literal('resolved'),
          ])
        ),
        assignee: t.Optional(t.String()),
      }),
    }
  )

  .delete('/api/incidents/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM incidents WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // Collaborative Trading Strategies CRUD (Idea #4)
  // ---------------------------------------------------------------------------
  .get('/api/strategies', async () => {
    const rows = await sql`SELECT * FROM strategies ORDER BY votes DESC, created_at DESC`
    return { items: rows }
  })

  .post(
    '/api/strategies',
    async ({ body }) => {
      const id = body.id ?? `strat-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO strategies (
            id, incident_id, title, symbol, bias, entry_price, target_price, stop_loss, thesis, status, votes, author
          )
          VALUES (
            ${id},
            ${body.incident_id ?? null},
            ${body.title},
            ${body.symbol.toUpperCase()},
            ${body.bias},
            ${body.entry_price},
            ${body.target_price},
            ${body.stop_loss},
            ${body.thesis ?? ''},
            ${body.status ?? 'active'},
            ${body.votes ?? 1},
            ${body.author}
          )
          RETURNING *
        `
        return row
      })
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        incident_id: t.Optional(t.Nullable(t.String())),
        title: t.String({ minLength: 1 }),
        symbol: t.String({ minLength: 1 }),
        bias: t.Union([t.Literal('LONG'), t.Literal('SHORT'), t.Literal('HEDGE')]),
        entry_price: t.Number(),
        target_price: t.Number(),
        stop_loss: t.Number(),
        thesis: t.Optional(t.String()),
        status: t.Optional(
          t.Union([
            t.Literal('draft'),
            t.Literal('active'),
            t.Literal('executed'),
            t.Literal('invalidated'),
          ])
        ),
        votes: t.Optional(t.Number()),
        author: t.String({ minLength: 1 }),
      }),
    }
  )

  .patch(
    '/api/strategies/:id',
    async ({ params, body, set }) => {
      const { data, txid } = await withTxid(async (tx) => {
        const [existing] = await tx`SELECT * FROM strategies WHERE id = ${params.id}`
        if (!existing) return null

        const [row] = await tx`
          UPDATE strategies
          SET
            title = ${body.title ?? existing.title},
            bias = ${body.bias ?? existing.bias},
            entry_price = ${body.entry_price ?? existing.entry_price},
            target_price = ${body.target_price ?? existing.target_price},
            stop_loss = ${body.stop_loss ?? existing.stop_loss},
            thesis = ${body.thesis ?? existing.thesis},
            status = ${body.status ?? existing.status},
            votes = ${body.votes ?? existing.votes},
            updated_at = NOW()
          WHERE id = ${params.id}
          RETURNING *
        `
        return row
      })

      if (!data) {
        set.status = 404
        return { error: 'Strategy not found' }
      }
      return { item: data, txid }
    },
    {
      body: t.Object({
        title: t.Optional(t.String()),
        bias: t.Optional(
          t.Union([t.Literal('LONG'), t.Literal('SHORT'), t.Literal('HEDGE')])
        ),
        entry_price: t.Optional(t.Number()),
        target_price: t.Optional(t.Number()),
        stop_loss: t.Optional(t.Number()),
        thesis: t.Optional(t.String()),
        status: t.Optional(
          t.Union([
            t.Literal('draft'),
            t.Literal('active'),
            t.Literal('executed'),
            t.Literal('invalidated'),
          ])
        ),
        votes: t.Optional(t.Number()),
      }),
    }
  )

  .delete('/api/strategies/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM strategies WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // War Room Post-Mortem & Timeline Notes CRUD
  // ---------------------------------------------------------------------------
  .post(
    '/api/notes',
    async ({ body }) => {
      const id = body.id ?? `note-${crypto.randomUUID().slice(0, 8)}`
      const { data, txid } = await withTxid(async (tx) => {
        const [row] = await tx`
          INSERT INTO war_room_notes (id, incident_id, author, author_color, kind, content)
          VALUES (
            ${id},
            ${body.incident_id},
            ${body.author},
            ${body.author_color ?? '#38bdf8'},
            ${body.kind ?? 'update'},
            ${body.content}
          )
          RETURNING *
        `
        return row
      })
      return { item: data, txid }
    },
    {
      body: t.Object({
        id: t.Optional(t.String()),
        incident_id: t.String({ minLength: 1 }),
        author: t.String({ minLength: 1 }),
        author_color: t.Optional(t.String()),
        kind: t.Optional(
          t.Union([
            t.Literal('update'),
            t.Literal('action'),
            t.Literal('postmortem'),
          ])
        ),
        content: t.String({ minLength: 1 }),
      }),
    }
  )

  .delete('/api/notes/:id', async ({ params }) => {
    const { txid } = await withTxid(async (tx) => {
      await tx`DELETE FROM war_room_notes WHERE id = ${params.id}`
      return true
    })
    return { deletedId: params.id, txid }
  })

  // ---------------------------------------------------------------------------
  // Real-time War Room WebSocket (Presence, Multiplayer Cursors, Live Ticks)
  // Designed with a clean message protocol so Liveblocks can replace/augment it
  // ---------------------------------------------------------------------------
  .ws('/ws/war-room', {
    open(ws) {
      ws.subscribe('war-room')
      ws.send(
        JSON.stringify({
          type: 'market:ticks',
          ticks: marketFeed.getSnapshot(),
        })
      )
      ws.send(
        JSON.stringify({
          type: 'presence:snapshot',
          peers: warRoomHub.getPeers(),
        })
      )
    },
    message(ws, raw) {
      let msg: ClientWsMessage
      try {
        msg = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ClientWsMessage
      } catch {
        return
      }

      if (msg.type === 'join') {
        warRoomHub.upsertPeer(ws.id, {
          peerId: msg.peerId,
          name: msg.name,
          color: msg.color,
          activeTab: msg.activeTab,
          focusedIncidentId: null,
          typingIncidentId: null,
          cursor: null,
          joinedAt: Date.now(),
        })
        const payload = JSON.stringify({
          type: 'presence:snapshot',
          peers: warRoomHub.getPeers(),
        })
        ws.send(payload)
        ws.publish('war-room', payload)
        return
      }

      if (msg.type === 'presence') {
        const updated = warRoomHub.updatePeer(ws.id, {
          ...(msg.activeTab !== undefined ? { activeTab: msg.activeTab } : {}),
          ...(msg.focusedIncidentId !== undefined
            ? { focusedIncidentId: msg.focusedIncidentId }
            : {}),
          ...(msg.typingIncidentId !== undefined
            ? { typingIncidentId: msg.typingIncidentId }
            : {}),
          ...(msg.name !== undefined ? { name: msg.name } : {}),
        })
        if (updated) {
          const payload = JSON.stringify({
            type: 'presence:snapshot',
            peers: warRoomHub.getPeers(),
          })
          ws.send(payload)
          ws.publish('war-room', payload)
        }
        return
      }

      if (msg.type === 'cursor') {
        const peer = warRoomHub.updatePeer(ws.id, { cursor: msg.cursor })
        if (peer) {
          ws.publish(
            'war-room',
            JSON.stringify({
              type: 'cursor:update',
              peerId: peer.peerId,
              name: peer.name,
              color: peer.color,
              cursor: msg.cursor,
            })
          )
        }
      }
    },
    close(ws) {
      warRoomHub.removePeer(ws.id)
      ws.publish(
        'war-room',
        JSON.stringify({
          type: 'presence:snapshot',
          peers: warRoomHub.getPeers(),
        })
      )
    },
  })

export type App = typeof app

// Start background services and HTTP/WS server when executed as entrypoint
if (import.meta.main) {
  app.listen(PORT)

  marketFeed.start()
  watchdogEngine.start()
  hlStreamService.start()

  marketFeed.subscribe((ticks) => {
    app.server?.publish(
      'war-room',
      JSON.stringify({ type: 'market:ticks', ticks })
    )
  })

  hlStreamService.subscribe((payload) => {
    app.server?.publish(`hl:${payload.network}`, JSON.stringify(payload))
  })

  watchdogEngine.subscribe((event) => {
    app.server?.publish(
      'war-room',
      JSON.stringify({ type: 'watchdog:event', event })
    )
  })

  console.log(
    `[aegis-api] Listening on http://localhost:${PORT} (Electric proxy -> ${ELECTRIC_URL})`
  )
}
