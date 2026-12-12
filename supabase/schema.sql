-- ============================================================================
-- Bedaya Platform - Supabase PostgreSQL Schema & Row Level Security (RLS)
-- Paste and Run this entire file in: Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. User State Snapshot Table (1 row per authenticated user, including Anonymous)
CREATE TABLE IF NOT EXISTS public.bedaya_user_state (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  state_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  schema_version INTEGER NOT NULL DEFAULT 2,
  settings_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Idempotent Sync Operations Log (prevents duplicate counting across devices)
CREATE TABLE IF NOT EXISTS public.bedaya_sync_ops (
  op_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  op_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  client_created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  server_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, op_id)
);

CREATE INDEX IF NOT EXISTS idx_bedaya_sync_ops_user_time
  ON public.bedaya_sync_ops (user_id, server_received_at DESC);

-- 3. Enable Row Level Security (RLS) - Zero cross-user data access
ALTER TABLE public.bedaya_user_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bedaya_sync_ops ENABLE ROW LEVEL SECURITY;

-- Policies for bedaya_user_state
DROP POLICY IF EXISTS "Users can read own state" ON public.bedaya_user_state;
CREATE POLICY "Users can read own state"
  ON public.bedaya_user_state FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own state" ON public.bedaya_user_state;
CREATE POLICY "Users can insert own state"
  ON public.bedaya_user_state FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own state" ON public.bedaya_user_state;
CREATE POLICY "Users can update own state"
  ON public.bedaya_user_state FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own state" ON public.bedaya_user_state;
CREATE POLICY "Users can delete own state"
  ON public.bedaya_user_state FOR DELETE
  USING (auth.uid() = user_id);

-- Policies for bedaya_sync_ops
DROP POLICY IF EXISTS "Users can read own sync ops" ON public.bedaya_sync_ops;
CREATE POLICY "Users can read own sync ops"
  ON public.bedaya_sync_ops FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own sync ops" ON public.bedaya_sync_ops;
CREATE POLICY "Users can insert own sync ops"
  ON public.bedaya_sync_ops FOR INSERT
  WITH CHECK (auth.uid() = user_id);

-- 4. Automatic updated_at trigger
CREATE OR REPLACE FUNCTION public.bedaya_touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  NEW.last_synced_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bedaya_user_state_updated ON public.bedaya_user_state;
CREATE TRIGGER trg_bedaya_user_state_updated
  BEFORE UPDATE ON public.bedaya_user_state
  FOR EACH ROW EXECUTE FUNCTION public.bedaya_touch_updated_at();

-- 5. Web Push Subscriptions Table (for background prayer alerts when app is closed)
CREATE TABLE IF NOT EXISTS public.bedaya_push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL DEFAULT 30.7251,
  lng DOUBLE PRECISION NOT NULL DEFAULT 31.6715,
  method TEXT NOT NULL DEFAULT 'egypt',
  is_egypt BOOLEAN NOT NULL DEFAULT TRUE,
  prayer_offsets JSONB NOT NULL DEFAULT '{"fajr":0,"dhuhr":0,"asr":0,"maghrib":0,"isha":0}'::jsonb,
  pre_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_notified_key TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bedaya_push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Upgrade columns safely if table already exists
ALTER TABLE public.bedaya_push_subscriptions
  ADD COLUMN IF NOT EXISTS adhkar_morning BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS adhkar_evening BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS prayer_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS wird_reminder BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS custom_reminder_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS custom_reminder_time TEXT NOT NULL DEFAULT '21:00',
  ADD COLUMN IF NOT EXISTS custom_reminder_text TEXT NOT NULL DEFAULT 'تذكير يومي: حافظ على وردك وذكرك',
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
  ADD COLUMN IF NOT EXISTS last_adhkar_key TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_wird_key TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_custom_key TEXT DEFAULT '';

DROP POLICY IF EXISTS "Anyone can upsert own push subscription" ON public.bedaya_push_subscriptions;
DROP POLICY IF EXISTS "Users manage own push subscriptions" ON public.bedaya_push_subscriptions;
CREATE POLICY "Users manage own push subscriptions"
  ON public.bedaya_push_subscriptions FOR ALL
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- 6. Explicit Least-Privilege PostgreSQL Role Grants (fixes HTTP 403 / 42501 on PostgREST)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bedaya_user_state TO authenticated;
GRANT SELECT, INSERT ON TABLE public.bedaya_sync_ops TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bedaya_push_subscriptions TO anon, authenticated;
