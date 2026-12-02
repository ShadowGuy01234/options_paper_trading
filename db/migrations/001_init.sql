CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS candles (
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL CHECK (timeframe IN ('1m', '5m', '15m', '1h', '1D')),
  ts TIMESTAMPTZ NOT NULL,
  open NUMERIC(14, 4) NOT NULL,
  high NUMERIC(14, 4) NOT NULL,
  low NUMERIC(14, 4) NOT NULL,
  close NUMERIC(14, 4) NOT NULL,
  volume BIGINT NOT NULL DEFAULT 0,
  vwap NUMERIC(14, 4),
  is_closed BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (symbol, timeframe, ts)
);

CREATE INDEX IF NOT EXISTS idx_candles_symbol_tf_ts_desc
  ON candles (symbol, timeframe, ts DESC);

CREATE TABLE IF NOT EXISTS replay_snapshots (
  id BIGSERIAL PRIMARY KEY,
  session_date DATE NOT NULL,
  seq INTEGER NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  payload_type TEXT NOT NULL CHECK (payload_type IN ('INDICES', 'CHAIN', 'QUOTE', 'MACRO')),
  symbol TEXT NOT NULL,
  payload JSONB NOT NULL,
  UNIQUE (session_date, seq, payload_type, symbol)
);

CREATE INDEX IF NOT EXISTS idx_replay_session_seq
  ON replay_snapshots (session_date, seq);

CREATE TABLE IF NOT EXISTS pattern_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  base_pattern TEXT NOT NULL,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  timeframes TEXT[] NOT NULL DEFAULT ARRAY['5m'],
  rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pattern_hits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern_config_id UUID NOT NULL REFERENCES pattern_configs(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  candle_ts TIMESTAMPTZ NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('BULLISH', 'BEARISH', 'NEUTRAL')),
  confidence NUMERIC(5, 4) NOT NULL,
  confluence_tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ai_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (pattern_config_id, symbol, timeframe, candle_ts)
);

CREATE INDEX IF NOT EXISTS idx_pattern_hits_symbol_tf_ts
  ON pattern_hits (symbol, timeframe, candle_ts DESC);

CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mode TEXT NOT NULL UNIQUE CHECK (mode IN ('LIVE', 'REPLAY')),
  initial_capital NUMERIC(16, 2) NOT NULL DEFAULT 1000000.00,
  cash_balance NUMERIC(16, 2) NOT NULL DEFAULT 1000000.00,
  blocked_margin NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
  realized_pnl NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_order_id TEXT NOT NULL UNIQUE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('LIVE', 'REPLAY')),
  instrument_key TEXT NOT NULL,
  instrument_type TEXT NOT NULL CHECK (instrument_type IN ('EQUITY', 'OPTIDX', 'OPTSTK')),
  underlying TEXT NOT NULL,
  strike NUMERIC(12, 2),
  option_type TEXT CHECK (option_type IN ('CE', 'PE')),
  expiry TEXT,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  order_type TEXT NOT NULL CHECK (order_type IN ('MARKET', 'LIMIT', 'SL', 'BRACKET')),
  qty INTEGER NOT NULL CHECK (qty > 0),
  limit_price NUMERIC(14, 2),
  trigger_price NUMERIC(14, 2),
  stop_loss_price NUMERIC(14, 2),
  target_price NUMERIC(14, 2),
  parent_order_id UUID,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'FILLED', 'CANCELLED', 'REJECTED')),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_account_status
  ON orders (account_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instrument_key TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  qty INTEGER NOT NULL CHECK (qty > 0),
  fill_price NUMERIC(14, 2) NOT NULL,
  brokerage NUMERIC(12, 2) NOT NULL,
  stt NUMERIC(12, 2) NOT NULL,
  exchange_txn_fee NUMERIC(12, 2) NOT NULL,
  sebi_fee NUMERIC(12, 2) NOT NULL,
  gst NUMERIC(12, 2) NOT NULL,
  stamp_duty NUMERIC(12, 2) NOT NULL,
  total_charges NUMERIC(12, 2) NOT NULL,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_executions_account_time
  ON executions (account_id, executed_at DESC);

CREATE TABLE IF NOT EXISTS positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('LIVE', 'REPLAY')),
  instrument_key TEXT NOT NULL,
  instrument_type TEXT NOT NULL CHECK (instrument_type IN ('EQUITY', 'OPTIDX', 'OPTSTK')),
  underlying TEXT NOT NULL,
  strike NUMERIC(12, 2),
  option_type TEXT CHECK (option_type IN ('CE', 'PE')),
  expiry TEXT,
  net_qty INTEGER NOT NULL,
  avg_price NUMERIC(14, 2) NOT NULL,
  blocked_margin NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
  realized_pnl NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
  sl_price NUMERIC(14, 2),
  target_price NUMERIC(14, 2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, instrument_key)
);

CREATE TABLE IF NOT EXISTS trade_journal (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('LIVE', 'REPLAY')),
  instrument_key TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  entry_price NUMERIC(14, 2) NOT NULL,
  exit_price NUMERIC(14, 2) NOT NULL,
  qty INTEGER NOT NULL,
  gross_pnl NUMERIC(16, 2) NOT NULL,
  total_charges NUMERIC(12, 2) NOT NULL,
  net_pnl NUMERIC(16, 2) NOT NULL,
  held_minutes NUMERIC(10, 2) NOT NULL,
  patterns_present TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ai_review_markdown TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trade_journal_account_time
  ON trade_journal (account_id, created_at DESC);

-- Seed LIVE and REPLAY paper accounts
INSERT INTO accounts (mode, initial_capital, cash_balance, blocked_margin, realized_pnl)
VALUES
  ('LIVE', 1000000.00, 1000000.00, 0.00, 0.00),
  ('REPLAY', 1000000.00, 1000000.00, 0.00, 0.00)
ON CONFLICT (mode) DO NOTHING;

-- Seed default built-in candlestick pattern configs
INSERT INTO pattern_configs (name, base_pattern, is_pinned, enabled, timeframes, rules_json)
VALUES
  ('Bullish Pinbar / Hammer', 'BULLISH_PINBAR_HAMMER', TRUE, TRUE, ARRAY['5m', '15m'], '{"minWickToBody": 2.0, "maxOppositeWickRatio": 0.25}'),
  ('Bearish Shooting Star', 'BEARISH_SHOOTING_STAR', TRUE, TRUE, ARRAY['5m', '15m'], '{"minWickToBody": 2.0, "maxOppositeWickRatio": 0.25}'),
  ('Bullish Engulfing', 'BULLISH_ENGULFING', TRUE, TRUE, ARRAY['5m', '15m'], '{"minBodyRatio": 0.5}'),
  ('Bearish Engulfing', 'BEARISH_ENGULFING', TRUE, TRUE, ARRAY['5m', '15m'], '{"minBodyRatio": 0.5}'),
  ('Inside Bar Breakout Setup', 'INSIDE_BAR', TRUE, TRUE, ARRAY['5m', '15m'], '{}'),
  ('Morning Star Reversal', 'MORNING_STAR', FALSE, TRUE, ARRAY['5m', '15m'], '{}'),
  ('Evening Star Reversal', 'EVENING_STAR', FALSE, TRUE, ARRAY['5m', '15m'], '{}'),
  ('Doji Indecision', 'DOJI', FALSE, TRUE, ARRAY['5m'], '{"maxBodyToRange": 0.12}')
ON CONFLICT (name) DO NOTHING;

INSERT INTO schema_migrations (version)
VALUES ('001_init')
ON CONFLICT (version) DO NOTHING;
