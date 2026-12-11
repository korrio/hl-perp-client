-- HyperTradeJournal (/trade2 v3) Tables for PostgreSQL 16 + ElectricSQL
-- Zero private keys stored: keyed strictly by public (network, user_address)

CREATE TABLE IF NOT EXISTS hl_trade_trips (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  user_address TEXT NOT NULL,
  coin TEXT NOT NULL,
  is_long BOOLEAN NOT NULL,
  t0 BIGINT NOT NULL,
  t1 BIGINT NOT NULL,
  max_sz DOUBLE PRECISION NOT NULL,
  entry_px DOUBLE PRECISION NOT NULL,
  exit_px DOUBLE PRECISION NOT NULL,
  gross_pnl DOUBLE PRECISION NOT NULL,
  fee DOUBLE PRECISION NOT NULL,
  funding DOUBLE PRECISION NOT NULL,
  net_pnl DOUBLE PRECISION NOT NULL,
  fills_count INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hl_journal_entries (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  user_address TEXT NOT NULL,
  coin TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('position', 'trip', 'plan')),
  target_key TEXT NOT NULL,
  tag TEXT NOT NULL DEFAULT 'Breakout',
  mood TEXT NOT NULL DEFAULT 'calm' CHECK (mood IN ('calm', 'confident', 'anxious', 'tilted')),
  thesis TEXT NOT NULL,
  postmortem TEXT NOT NULL DEFAULT '',
  rating INTEGER NOT NULL DEFAULT 3 CHECK (rating >= 1 AND rating <= 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hl_alert_rules (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL CHECK (network IN ('testnet', 'mainnet')),
  user_address TEXT NOT NULL,
  coin TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('price_above', 'price_below', 'liq_dist_pct', 'missing_sl', 'funding_apr')),
  threshold DOUBLE PRECISION NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'armed' CHECK (status IN ('armed', 'triggered', 'paused')),
  last_message TEXT NOT NULL DEFAULT '',
  triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hl_trips_user ON hl_trade_trips (network, user_address, t1 DESC);
CREATE INDEX IF NOT EXISTS idx_hl_journal_user ON hl_journal_entries (network, user_address, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hl_alerts_user ON hl_alert_rules (network, user_address);

-- Required for ElectricSQL full row WAL updates/deletes
ALTER TABLE hl_trade_trips REPLICA IDENTITY FULL;
ALTER TABLE hl_journal_entries REPLICA IDENTITY FULL;
ALTER TABLE hl_alert_rules REPLICA IDENTITY FULL;

-- Seed sample demo trips/journal/alerts for Demo Watch address so users can inspect immediately
INSERT INTO hl_trade_trips (id, network, user_address, coin, is_long, t0, t1, max_sz, entry_px, exit_px, gross_pnl, fee, funding, net_pnl, fills_count)
VALUES
  ('testnet:demo:ETH:1', 'testnet', 'demo', 'ETH', true,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '18 hours') * 1000)::BIGINT,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '14 hours') * 1000)::BIGINT,
    0.15, 3120.5, 3215.0, 14.175, 0.43, -0.08, 13.665, 2),
  ('testnet:demo:BTC:2', 'testnet', 'demo', 'BTC', false,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '3 days') * 1000)::BIGINT,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '2 days 20 hours') * 1000)::BIGINT,
    0.004, 96800.0, 97450.0, -2.60, 0.35, 0.12, -2.83, 2),
  ('testnet:demo:SOL:3', 'testnet', 'demo', 'SOL', true,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '5 days') * 1000)::BIGINT,
    (EXTRACT(EPOCH FROM NOW() - INTERVAL '4 days 18 hours') * 1000)::BIGINT,
    2.5, 184.2, 196.8, 31.50, 0.42, -0.15, 30.93, 3)
ON CONFLICT (id) DO NOTHING;

INSERT INTO hl_journal_entries (id, network, user_address, coin, target_kind, target_key, tag, mood, thesis, postmortem, rating)
VALUES
  ('jrn-demo-1', 'testnet', 'demo', 'ETH', 'trip', 'testnet:demo:ETH:1', 'Breakout', 'calm',
    'เข้า Long หลัง ETH ทะลุกรอบ 4H พร้อม volume ฝั่ง spot ดัน · ตั้ง SL ใต้สวิงเดิม 3,080',
    'ทำตามแผนครบ ปิด TP ได้ตามเป้า ไม่รีบขายหมู', 5),
  ('jrn-demo-2', 'testnet', 'demo', 'BTC', 'trip', 'testnet:demo:BTC:2', 'FOMO', 'anxious',
    'ไล่ Short กลางทางตอนเห็นแท่งแดง 5 นาที ยังไม่รอ retest แนวต้าน',
    'บทเรียน: ห้ามไล่ราคาใน TF เล็ก โชคดีที่ตั้ง SL ไว้เลยเสียแค่ $2.83', 2),
  ('jrn-demo-3', 'testnet', 'demo', 'ETH', 'position', 'ETH', 'Rule', 'confident',
    'กฎเหล็กไม้ ETH รอบนี้: Isolated 3x-5x เท่านั้น · ห้ามขยับ SL หนีถ้าหลุดแนวรับ',
    '', 4)
ON CONFLICT (id) DO NOTHING;

INSERT INTO hl_alert_rules (id, network, user_address, coin, rule_type, threshold, enabled, status, last_message)
VALUES
  ('alrt-demo-liq', 'testnet', 'demo', 'ALL', 'liq_dist_pct', 10, true, 'armed', 'เฝ้าระวังระยะล้างพอร์ต < 10% ทุกโพซิชัน'),
  ('alrt-demo-sl', 'testnet', 'demo', 'ALL', 'missing_sl', 1, true, 'armed', 'แจ้งเตือนทันทีถ้ามีโพซิชันที่ยังไม่ตั้ง Stop-Loss'),
  ('alrt-demo-btc', 'testnet', 'demo', 'BTC', 'price_above', 105000, true, 'armed', 'รอ BTC ทะลุ $105,000')
ON CONFLICT (id) DO NOTHING;
