<p align="center">
  <img src="./docs/cover.jpg" alt="HL Perp Client — Real-Time Crypto Watchdog & Local-First Hyperliquid Perp Terminal" width="100%" />
</p>

<h1 align="center">HL Perp Client · HyperTradeJournal &amp; AegisRoom</h1>

<p align="center">
  A local-first, real-time crypto perpetuals trading terminal, trading journal, and collaborative watchdog war room built to master the modern TypeScript real-time stack:
  <strong>Elysia + Eden</strong>, <strong>PostgreSQL + ElectricSQL</strong>, <strong>React 19</strong>, and <strong>TanStack DB + TanStack Query</strong>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Runtime-Bun-000000?logo=bun&logoColor=white" alt="Bun" />
  <img src="https://img.shields.io/badge/Backend-Elysia%20%2B%20Eden-6366f1" alt="Elysia + Eden" />
  <img src="https://img.shields.io/badge/Sync%20Engine-ElectricSQL%20%2B%20Postgres%2016-10b981" alt="ElectricSQL" />
  <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20Tailwind%20v4-38bdf8" alt="React 19" />
  <img src="https://img.shields.io/badge/State-TanStack%20DB%20%2B%20Query-f59e0b" alt="TanStack DB + Query" />
</p>

---

## What's Inside This Monorepo?

This repository contains **two complementary real-time applications** powered by one shared **Elysia + Postgres + ElectricSQL** backend:

| App | Local URL | Purpose |
| :--- | :--- | :--- |
| **HyperTradeJournal (`/trade2`)** (`apps/trade2`) | `http://localhost:5174/trade2/` | Mobile-first Hyperliquid Perp terminal (`BTC`, `ETH`, `SOL`, `HYPE`) with **zero-key client-side signing** (`hl.js`), sub-second Hyperliquid WS prices, liquidation gap & room meters, local-first trade journal & post-mortems, and 24/7 server-side watchdog rules. |
| **AegisRoom** (`apps/web`) | `http://localhost:5173/` | Real-time Crypto/HTTP Watchdog Console, Incident War Room (with live viewers & typing indicators), and Multiplayer Strategy Whiteboard (with live cursors & optimistic team voting). |
| **Elysia API & Sync Gateway** (`apps/api`) | `http://localhost:4000` | End-to-end type-safe REST API (exported for Eden Treaty), ElectricSQL Shape Proxy, Hyperliquid & Binance WebSocket multiplexers, and 24/7 watchdog workers. |

---

## Required Tech Stack & How Each Piece Works

Understanding **why** each tool is in this stack — and where its boundary starts and ends — is the core learning goal of this project:

### 1. Elysia + Eden Treaty (on Bun)
- **Role:** High-throughput TypeScript backend, WebSocket multiplexer, background watchdog evaluator, and ElectricSQL shape proxy.
- **End-to-End Type Safety:** `apps/api/src/index.ts` exports `export type App = typeof app`. Both frontends instantiate `treaty<App>(API_BASE_URL)` via `@elysiajs/eden` for full TypeScript autocomplete across params, query strings, bodies, and responses — with zero OpenAPI codegen step.
- **Zero-Key Security Boundary:** For Hyperliquid trading (`/trade2`), agent private keys **never leave the browser**. Elysia only sees public wallet addresses (`0x...`) for read-only `/info` queries, fill history folding, journal notes, and watchdog alerts.
- **Key files:**
  - `apps/api/src/index.ts` — Core Elysia server, ElectricSQL Shape Proxy (`/api/shapes/:table`), War Room WS (`/ws/war-room`)
  - `apps/api/src/routes/hl.ts` — Hyperliquid `/api/hl/*` endpoints, server-side round-trip fill folder (`POST /api/hl/trips/sync`), and `/ws/hl`
  - `apps/api/src/services/hl-stream.ts` — Shared upstream Hyperliquid Testnet & Mainnet WebSocket relay + 24/7 Watchdog evaluator
  - `apps/api/src/db.ts` — `withTxid()` helper returning Postgres `pg_current_xact_id()` for flicker-free optimistic sync

### 2. Sync Engine: PostgreSQL 16 + ElectricSQL
- **Role:** Real-time durable database replication from Postgres WAL (`wal_level=logical`) directly into client browsers via HTTP Shapes.
- **How it works:**
  1. Postgres runs with `wal_level=logical` and every synced table sets `REPLICA IDENTITY FULL` (`infra/init.sql`, `infra/hl-schema.sql`).
  2. ElectricSQL tails Postgres logical replication slots and serves incremental Shape streams on `http://localhost:3000/v1/shape`.
  3. Elysia proxies shapes at `/api/shapes/:table` (whitelisting exposed tables and forwarding `electric-*` headers so auth/tenant filters can be layered cleanly).
  4. When any browser, mobile tab, or server-side Watchdog writes to Postgres, **every connected client receives the exact row diff within milliseconds**.
- **Synced Tables:**
  - **HyperTradeJournal:** `hl_trade_trips`, `hl_journal_entries`, `hl_alert_rules`
  - **AegisRoom:** `monitors`, `incidents`, `strategies`, `war_room_notes`

### 3. React 19 + TanStack DB (`@tanstack/react-db` + `@tanstack/electric-db-collection`)
- **Role:** Client-side normalized reactive database with differential-dataflow live queries and transactional optimistic mutations.
- **Patterns demonstrated in this repo:**
  - **Electric Collections (`electricCollectionOptions`):** Connects each Electric Shape directly to a typed Zod-validated TanStack DB collection (`apps/trade2/src/lib/collections.ts`, `apps/web/src/lib/collections.ts`).
  - **Flicker-Free Optimistic Mutations (`awaitTxId`):** Clicking upvote, toggling a watchdog, or saving a journal post-mortem updates the UI in **0ms**, calls Eden Treaty in the background, and awaits `collection.utils.awaitTxId(data.txid)` before releasing optimistic state — guaranteeing zero UI jump or double-render.
  - **Sub-Millisecond Cross-Collection Joins (`useLiveQuery` + `.leftJoin()`):**
    - `apps/trade2/src/components/JournalView.tsx` joins `hlTripsCollection` with `hlJournalCollection` locally in-memory to render closed trades alongside their Thesis, Tags, Mood, and Post-Mortem.
    - `apps/web/src/components/WarRoomView.tsx` joins `incidentsCollection` with `monitorsCollection` reactively on the client.

### 4. TanStack Query (`@tanstack/react-query`)
- **Role:** Complements TanStack DB by handling **ephemeral / request-response server state** that does not belong in Postgres WAL sync:
  - Cached Hyperliquid account snapshots (`/api/hl/account`), 6-endpoint parallel portfolio details (`/api/hl/portfolio-details` with 20s `staleTime`), historical sparkline series (`/api/market/history`), and system health diagnostics (`/api/health`).
  - Mutations for client-side signed Hyperliquid `/exchange` actions (`doOpen`, `closePosition`, `cancelOrder`) and on-demand fill sync (`POST /api/hl/trips/sync`).

### 5. Ephemeral Real-Time Layer: WebSockets (Presence, Cursors & Market Ticks)
- **Role:** Separates **high-frequency / ephemeral state** (sub-second crypto price ticks, mouse cursors, online presence, typing indicators) from **durable DB state** (ElectricSQL):
  - **Hyperliquid Stream (`/ws/hl`):** Multiplexes `wss://api.hyperliquid*.xyz/ws` (`allMids`) and broadcasts throttled updates to all browser tabs.
  - **Multiplayer War Room (`/ws/war-room`):** Broadcasts online peers, active tabs, incident viewers, typing indicators, and live cursors (`apps/web/src/lib/war-room-ws.tsx`). Isolated behind a clean React context so **Liveblocks** can be swapped in cleanly whenever needed.

### 6. Client-Side Hyperliquid Signing (`hl.js`)
- **Role:** Signs Hyperliquid L1 actions (`order`, `cancel`, `updateLeverage`) 100% inside the browser using vendored `ethers@6.17.0` + `@msgpack/msgpack@3.1.3` (`apps/trade2/public/js/hl.js`).
- Compatible with Hyperliquid's official Python SDK signing specification; agent keys stay strictly in browser memory (or optional user-opted `localStorage`).

---

## System Architecture

```mermaid
flowchart LR
  subgraph External["External Exchanges"]
    HLWS["Hyperliquid WS & /info<br/>(Testnet + Mainnet)"]
    BNWS["Binance Spot WS"]
  end

  subgraph Backend["Elysia Backend (Bun :4000)"]
    RELAY["WS Multiplexer<br/>/ws/hl & /ws/war-room"]
    WD["24/7 Watchdog<br/>& Fill Folder"]
    API["Eden Type-Safe REST API<br/>(returns Postgres txid)"]
    PROXY["Electric Shape Proxy<br/>/api/shapes/:table"]
  end

  subgraph Storage["Sync Infrastructure (Docker)"]
    PG[("PostgreSQL 16<br/>wal_level=logical")]
    EL["ElectricSQL (:3000)<br/>HTTP Shape Replication"]
  end

  subgraph Browser["React 19 Browser Clients"]
    TDB["TanStack DB<br/>useLiveQuery + .leftJoin()"]
    TQ["TanStack Query<br/>Cached /info & Mutations"]
    WSCTX["WS Context<br/>Live Ticks, Presence, Cursors"]
    SIGN["hl.js Client Signer<br/>(Private Key Never Leaves Browser)"]
  end

  HLWS --> RELAY
  HLWS --> WD
  BNWS --> RELAY
  WD --> PG
  API --> PG
  PG -- "Logical WAL" --> EL
  EL --> PROXY
  PROXY -- "Live Shapes" --> TDB
  TDB -- "Optimistic Write + awaitTxId" --> API
  TQ -- "Eden Treaty" --> API
  RELAY -- "Sub-second Push" --> WSCTX
  SIGN -- "Signed L1 Action Only" --> HLWS
```

---

## Prerequisites

- **[Bun](https://bun.sh/)** `>= 1.2`
- **[Docker](https://www.docker.com/)** + **Docker Compose** (`docker-compose` or `docker compose`)
- Modern browser (Chrome / Safari / Arc / Firefox)

---

## Quick Start

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/korrio/hl-perp-client.git
cd hl-perp-client
bun install
```

### 2. Start PostgreSQL 16 & ElectricSQL (Docker)
```bash
bun run infra:up
```
This starts:
- **PostgreSQL 16** on `localhost:54321` (auto-applies `infra/init.sql` and `infra/hl-schema.sql` with seed data)
- **ElectricSQL** on `localhost:3000` (connected to Postgres logical replication)

### 3. Run All Services in Development
```bash
bun run dev
```
Or start each workspace individually:
```bash
bun run dev:api     # Elysia API & WS Relay -> http://localhost:4000
bun run dev:trade2  # HyperTradeJournal    -> http://localhost:5174/trade2/
bun run dev:web     # AegisRoom War Room   -> http://localhost:5173/
```

### 4. Typecheck & Production Build
```bash
bun run typecheck
bun --filter @aegis/trade2 build
bun --filter @aegis/web build
```

---

## Guided Walkthrough (Try These First!)

### A. HyperTradeJournal (`http://localhost:5174/trade2/`)
Starts immediately in **Demo / Watch-Only** mode on **Testnet** (no private key required):
1. **Live Hyperliquid WS:** Switch between `BTC`, `ETH`, `SOL`, `HYPE` at the top and toggle `TESTNET` / `MAINNET` to see live sub-second prices & funding APR.
2. **Liquidation Gap Meter:** Adjust margin & leverage slider (`1x` up to exchange max) and watch the two hatched red liquidation walls squeeze inward.
3. **Local-First Trade Journal:** Open **2 browser tabs** on the **สมุดเทรด (Journal)** tab. Edit a post-mortem or add a new rule in Tab 1 — watch it appear instantly in Tab 2 via ElectricSQL + TanStack DB!
4. **24/7 Watchdog Guard:** Open **เฝ้าระวัง & ความรู้**, add a price/liquidation/missing-SL guard rule, and explore the interactive Isolated vs Cross + Live Funding calculator.
5. **Real Testnet Trading (Optional):** Click **กุญแจ / ตั้งค่า**, paste a Hyperliquid **Testnet** Agent private key + Main account address, and click **ซิงก์ Fills จาก Hyperliquid** to pull your real fills into Postgres & ElectricSQL.

### B. AegisRoom (`http://localhost:5173/`)
Open **2 browser tabs** side-by-side:
1. **Watchdog Console:** Click **Simulate Breach** on any monitor to trigger a real Postgres transaction that ElectricSQL immediately syncs as a live Incident across both tabs.
2. **Incident War Room:** Select the incident in both tabs to see live viewer avatars, optimistic status transitions, and live *"typing..."* indicators in the post-mortem timeline.
3. **Strategy Whiteboard:** Move your mouse over the grid to see smooth **live multiplayer cursors**, upvote strategies optimistically, and watch live crypto prices calculate R:R and % distance from entry.

---

## Key Engineering Takeaways & Gotchas

- **Separate Ephemeral vs. Durable State:** Never write 10Hz market ticks or mouse coordinates into Postgres/ElectricSQL. Keep high-frequency ephemeral streams on WebSockets (`WS -> React state`), and keep durable relational state on `Postgres -> ElectricSQL -> TanStack DB`.
- **Always Return `txid` on Writes:** When using `@tanstack/electric-db-collection`, mutations (`onInsert`, `onUpdate`, `onDelete`) must `await collection.utils.awaitTxId(txid)` so optimistic overlays are replaced atomically by the confirmed Electric WAL row.
- **TanStack DB `.select()` Uses Symbolic Refs:** Inside `useLiveQuery`'s `.select(({ tr, j }) => ...)`, return column refs directly (e.g., `t0: tr.t0`, `journalId: j?.id`). Perform JS runtime conversions like `Number(t.t0)` outside the query builder (e.g., in `useMemo`).
- **ElectricSQL Proxy Headers:** When proxying ElectricSQL through Elysia/Bun (`fetch`), strip `content-encoding` / `content-length` headers (since Bun decompresses transparently) and expose `electric-offset`, `electric-handle`, `electric-schema`, `electric-cursor`, and `electric-up-to-date` in `Access-Control-Expose-Headers`.

---

## Repository Structure

```text
.
├── docker-compose.yml            # Postgres 16 (wal_level=logical) + ElectricSQL
├── docs/
│   └── cover.jpg                 # README cover banner
├── infra/
│   ├── init.sql                  # AegisRoom schema + seed data
│   └── hl-schema.sql             # HyperTradeJournal schema + demo seed data
├── apps/
│   ├── api/                      # Elysia + Bun backend (Eden App type, WS relays, Watchdogs)
│   ├── trade2/                   # HyperTradeJournal (/trade2) React + TanStack DB + hl.js
│   └── web/                      # AegisRoom Watchdog & Multiplayer Strategy Board
└── package.json                  # Bun workspace root scripts
```

---

> **Disclaimer:** Perpetual futures trading with leverage carries a high risk of liquidation and total loss of margin. Always test on **Hyperliquid Testnet** first and keep your Agent private keys strictly on trusted personal devices.
