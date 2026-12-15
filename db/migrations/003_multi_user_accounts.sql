-- Multi-user accounts: users table + user_id scoping on accounts & pattern_configs

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  workspace_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed a default legacy user so existing LIVE/REPLAY accounts remain intact
INSERT INTO users (id, username, email, password_hash)
VALUES (
  '00000000-0000-0000-0000-000000000001',
  'trader',
  'trader@strikelab.local',
  '__legacy_env_auth__'
)
ON CONFLICT (id) DO NOTHING;

-- Add user_id to accounts and replace global UNIQUE(mode) with UNIQUE(user_id, mode)
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;

UPDATE accounts
SET user_id = '00000000-0000-0000-0000-000000000001'
WHERE user_id IS NULL;

ALTER TABLE accounts
  ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE accounts
  DROP CONSTRAINT IF EXISTS accounts_mode_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'accounts_user_mode_key'
  ) THEN
    ALTER TABLE accounts ADD CONSTRAINT accounts_user_mode_key UNIQUE (user_id, mode);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_accounts_user_mode ON accounts (user_id, mode);

-- Scope custom pattern_configs by user_id (NULL = built-in system patterns)
ALTER TABLE pattern_configs
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE pattern_configs
  DROP CONSTRAINT IF EXISTS pattern_configs_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_pattern_configs_user_name
  ON pattern_configs (COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid), name);
