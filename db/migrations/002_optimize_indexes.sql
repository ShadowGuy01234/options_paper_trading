-- Drop redundant indexes that duplicate PRIMARY KEY / UNIQUE constraints
DROP INDEX IF EXISTS idx_candles_symbol_tf_ts_desc;
DROP INDEX IF EXISTS idx_replay_session_seq;

-- Add missing foreign-key / bracket lookup indexes
CREATE INDEX IF NOT EXISTS idx_orders_parent_id
  ON orders (parent_order_id)
  WHERE parent_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_executions_order_id
  ON executions (order_id);
