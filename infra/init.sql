-- AegisRoom: Crypto Watchdog & Collaborative War Room Schema
-- Compatible with PostgreSQL 16 + ElectricSQL Logical Replication

CREATE TABLE IF NOT EXISTS monitors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('price', 'http')),
  target TEXT NOT NULL,
  condition TEXT NOT NULL CHECK (condition IN ('above', 'below', 'status_ok')),
  threshold DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'alerting', 'degraded', 'paused')),
  last_value DOUBLE PRECISION,
  latency_ms INTEGER,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'high' CHECK (severity IN ('critical', 'high', 'medium')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'mitigated', 'resolved')),
  symbol TEXT,
  trigger_value DOUBLE PRECISION,
  assignee TEXT NOT NULL DEFAULT 'Unassigned',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS strategies (
  id TEXT PRIMARY KEY,
  incident_id TEXT REFERENCES incidents(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  symbol TEXT NOT NULL,
  bias TEXT NOT NULL CHECK (bias IN ('LONG', 'SHORT', 'HEDGE')),
  entry_price DOUBLE PRECISION NOT NULL,
  target_price DOUBLE PRECISION NOT NULL,
  stop_loss DOUBLE PRECISION NOT NULL,
  thesis TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'executed', 'invalidated')),
  votes INTEGER NOT NULL DEFAULT 1,
  author TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS war_room_notes (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  author_color TEXT NOT NULL DEFAULT '#38bdf8',
  kind TEXT NOT NULL DEFAULT 'update' CHECK (kind IN ('update', 'action', 'postmortem')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure full row payloads in WAL for ElectricSQL updates/deletes
ALTER TABLE monitors REPLICA IDENTITY FULL;
ALTER TABLE incidents REPLICA IDENTITY FULL;
ALTER TABLE strategies REPLICA IDENTITY FULL;
ALTER TABLE war_room_notes REPLICA IDENTITY FULL;

-- Seed initial Watchdog Monitors
INSERT INTO monitors (id, name, kind, target, condition, threshold, status, last_value, latency_ms, enabled, last_checked_at)
VALUES
  ('mon-btc-breakout', 'BTC/USDT Breakout Watch', 'price', 'BTCUSDT', 'above', 105000, 'healthy', 96420.5, 14, true, NOW()),
  ('mon-eth-support', 'ETH/USDT Liquidity Floor', 'price', 'ETHUSDT', 'below', 2400, 'healthy', 3180.25, 16, true, NOW()),
  ('mon-sol-volatility', 'SOL/USDT Momentum Alert', 'price', 'SOLUSDT', 'above', 250, 'healthy', 194.8, 18, true, NOW()),
  ('mon-binance-ping', 'Binance Spot API Gateway', 'http', 'https://api.binance.com/api/v3/ping', 'status_ok', 800, 'healthy', 200, 128, true, NOW()),
  ('mon-coingecko-ping', 'CoinGecko Market API', 'http', 'https://api.coingecko.com/api/v3/ping', 'status_ok', 1200, 'healthy', 200, 210, true, NOW())
ON CONFLICT (id) DO NOTHING;

-- Seed initial Incidents
INSERT INTO incidents (id, monitor_id, title, summary, severity, status, symbol, trigger_value, assignee, created_at, updated_at)
VALUES
  (
    'inc-sol-spike',
    'mon-sol-volatility',
    'SOL Perp Funding & Spot Spread Divergence',
    'Detected elevated spot-to-perp basis on SOLUSDT with sudden orderbook thinning across major venues. Review hedge exposure before Asian session open.',
    'high',
    'investigating',
    'SOLUSDT',
    194.8,
    'Desk-Alpha',
    NOW() - INTERVAL '28 minutes',
    NOW() - INTERVAL '12 minutes'
  ),
  (
    'inc-rpc-latency',
    'mon-binance-ping',
    'Exchange API Latency Spike (>650ms p95)',
    'Transient latency elevation observed on primary REST gateway. WebSocket market stream remained unaffected; monitoring retry queue.',
    'medium',
    'mitigated',
    NULL,
    682,
    'SRE-OnCall',
    NOW() - INTERVAL '2 hours',
    NOW() - INTERVAL '45 minutes'
  )
ON CONFLICT (id) DO NOTHING;

-- Seed initial Collaborative Trading Strategies
INSERT INTO strategies (id, incident_id, title, symbol, bias, entry_price, target_price, stop_loss, thesis, status, votes, author)
VALUES
  (
    'strat-btc-sweep',
    NULL,
    'BTC Liquidity Sweep Reclaim',
    'BTCUSDT',
    'LONG',
    95200,
    102500,
    92800,
    'Wait for stop-run below local range low with delta absorption on spot CVD. Scale 50% at range mid and trail stop to breakeven.',
    'active',
    5,
    'Desk-Alpha'
  ),
  (
    'strat-sol-hedge',
    'inc-sol-spike',
    'SOL Basis Mean-Reversion Short Hedge',
    'SOLUSDT',
    'HEDGE',
    198.5,
    182.0,
    206.0,
    'Hedge spot SOL inventory while perp funding stays elevated. Close leg if basis normalizes below 12% APR.',
    'active',
    4,
    'Quant-Beta'
  ),
  (
    'strat-eth-break',
    NULL,
    'ETH/BTC Ratio Rotation Play',
    'ETHUSDT',
    'LONG',
    3150,
    3480,
    2990,
    'Spot ETF inflows stabilizing while ETH lags BTC breakout. Invalidated on clean 4H close below 2990.',
    'draft',
    3,
    'Macro-Ops'
  )
ON CONFLICT (id) DO NOTHING;

-- Seed initial War Room Notes
INSERT INTO war_room_notes (id, incident_id, author, author_color, kind, content, created_at)
VALUES
  (
    'note-1',
    'inc-sol-spike',
    'Desk-Alpha',
    '#34d399',
    'update',
    'Confirmed SOLUSDT spot depth dropped ~22% on Binance top-10 levels. Keeping alerts armed.',
    NOW() - INTERVAL '24 minutes'
  ),
  (
    'note-2',
    'inc-sol-spike',
    'Quant-Beta',
    '#38bdf8',
    'action',
    'Posted SOL Basis Mean-Reversion Hedge card on the Strategy Board. Please review entry/stop levels.',
    NOW() - INTERVAL '15 minutes'
  ),
  (
    'note-3',
    'inc-rpc-latency',
    'SRE-OnCall',
    '#f59e0b',
    'postmortem',
    'Root cause: upstream edge POP rerouting. Failover check passed; added p95 latency threshold at 800ms.',
    NOW() - INTERVAL '40 minutes'
  )
ON CONFLICT (id) DO NOTHING;
