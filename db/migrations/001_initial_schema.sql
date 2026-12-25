-- PillLoop v1 Initial Schema (All 15 PRD tables + auth/observability support)
-- PII minimisation: NO diagnosis field anywhere in the schema.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Create non-superuser app role so PostgreSQL RLS is strictly enforced
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pillloop_app') THEN
    CREATE ROLE pillloop_app LOGIN PASSWORD 'pillloop_app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- 1. tenants
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT 'IN', -- 'IN' | 'AE'
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata', -- 'Asia/Kolkata' | 'Asia/Dubai'
  currency TEXT NOT NULL DEFAULT 'INR', -- 'INR' | 'AED'
  phone TEXT NOT NULL,
  whatsapp_number TEXT NOT NULL,
  whatsapp_status TEXT NOT NULL DEFAULT 'connected', -- 'connected' | 'pending' | 'disconnected'
  waba_id TEXT,
  waba_phone_number_id TEXT,
  logo_url TEXT,
  primary_color TEXT NOT NULL DEFAULT '#0f766e',
  accent_color TEXT NOT NULL DEFAULT '#0d9488',
  default_language TEXT NOT NULL DEFAULT 'en',
  supported_languages TEXT[] NOT NULL DEFAULT ARRAY['en', 'hi'],
  default_morning_time TEXT NOT NULL DEFAULT '08:00',
  default_evening_time TEXT NOT NULL DEFAULT '20:00',
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  quiet_hours_start TEXT NOT NULL DEFAULT '21:30',
  quiet_hours_end TEXT NOT NULL DEFAULT '07:30',
  evening_reminder_addon BOOLEAN NOT NULL DEFAULT FALSE,
  evening_addon_price_minor INTEGER NOT NULL DEFAULT 49900, -- INR 499 / AED 499 minor units
  -- Marketing module: built, OFF/locked by default
  marketing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_attested_at TIMESTAMPTZ,
  marketing_attested_by UUID,
  marketing_attestation_version TEXT,
  marketing_campaigns_per_month_cap INTEGER NOT NULL DEFAULT 2,
  dha_mohap_licence_number TEXT,
  dha_mohap_licence_verified BOOLEAN NOT NULL DEFAULT FALSE,
  -- Safety & cost controls
  kill_switch_active BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_reason TEXT,
  kill_switch_activated_at TIMESTAMPTZ,
  monthly_cost_cap_minor INTEGER NOT NULL DEFAULT 500000, -- 5000.00 INR/AED
  cost_auto_paused BOOLEAN NOT NULL DEFAULT FALSE,
  -- Trial / billing flags
  is_trial BOOLEAN NOT NULL DEFAULT FALSE,
  trial_patient_cap INTEGER NOT NULL DEFAULT 100,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  mobile TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'read_only', 'platform_admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, mobile)
);
CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);

-- OTP codes for passwordless mobile login
CREATE TABLE IF NOT EXISTS otp_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_otp_codes_mobile ON otp_codes(mobile, created_at DESC);

-- 3. patients (PII minimised: NO diagnosis column)
CREATE TABLE IF NOT EXISTS patients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mobile TEXT NOT NULL,
  name TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  prefer_voice_note BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'opted_out', 'pending_consent')),
  care_consent BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_consent BOOLEAN NOT NULL DEFAULT FALSE,
  outbound_call_consent BOOLEAN NOT NULL DEFAULT FALSE,
  opted_out_at TIMESTAMPTZ,
  enrolled_via TEXT NOT NULL DEFAULT 'counter' CHECK (enrolled_via IN ('counter', 'qr', 'discharge')),
  enrolled_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, mobile)
);
CREATE INDEX IF NOT EXISTS idx_patients_tenant_status ON patients(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_patients_tenant_mobile ON patients(tenant_id, mobile);

-- 4. caregivers (one family member per patient, refill reminders only by default)
CREATE TABLE IF NOT EXISTS caregivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  refill_only BOOLEAN NOT NULL DEFAULT TRUE,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_caregivers_patient ON caregivers(tenant_id, patient_id);

-- 5. consents (immutable consent ledger with text version + timestamp)
CREATE TABLE IF NOT EXISTS consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  consent_type TEXT NOT NULL CHECK (consent_type IN ('care', 'marketing', 'outbound_call')),
  status TEXT NOT NULL CHECK (status IN ('granted', 'revoked')),
  text_version TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'whatsapp', -- 'whatsapp' | 'counter' | 'qr'
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_consents_patient ON consents(tenant_id, patient_id, created_at DESC);

-- 6. medicines (tenant catalog for autocomplete + Rx guardrail flag)
CREATE TABLE IF NOT EXISTS medicines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  default_quantity INTEGER NOT NULL DEFAULT 30,
  default_times_per_day NUMERIC(4,2) NOT NULL DEFAULT 1,
  unit_price_minor INTEGER NOT NULL DEFAULT 15000, -- e.g. 150.00 INR/AED per strip
  is_rx BOOLEAN NOT NULL DEFAULT TRUE,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name)
);
CREATE INDEX IF NOT EXISTS idx_medicines_tenant_usage ON medicines(tenant_id, usage_count DESC);

-- 7. schedules
CREATE TABLE IF NOT EXISTS schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  medicine_id UUID REFERENCES medicines(id) ON DELETE SET NULL,
  medicine_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  times_per_day NUMERIC(4,2) NOT NULL CHECK (times_per_day > 0),
  start_date DATE NOT NULL,
  run_out_date DATE NOT NULL,
  reminder_times TEXT[] NOT NULL DEFAULT ARRAY['08:00'],
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'stopped')),
  consecutive_missed INTEGER NOT NULL DEFAULT 0,
  estimated_refill_value_minor INTEGER NOT NULL DEFAULT 15000,
  last_refill_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_schedules_tenant_runout ON schedules(tenant_id, status, run_out_date);
CREATE INDEX IF NOT EXISTS idx_schedules_patient ON schedules(tenant_id, patient_id);

-- 8. schedule_changes (audit trail of every schedule mutation)
CREATE TABLE IF NOT EXISTS schedule_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  schedule_id UUID NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  change_reason TEXT NOT NULL,
  previous_state JSONB,
  new_state JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_schedule_changes_schedule ON schedule_changes(tenant_id, schedule_id);

-- 9. templates (utility + marketing, per-template kill switch, guardrail checked)
CREATE TABLE IF NOT EXISTS templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('utility', 'marketing')),
  language TEXT NOT NULL DEFAULT 'en',
  body TEXT NOT NULL,
  buttons JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  kill_switch_active BOOLEAN NOT NULL DEFAULT FALSE,
  guardrail_passed BOOLEAN NOT NULL DEFAULT TRUE,
  guardrail_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, code, language)
);

-- 10. reminders (idempotency_key prevents duplicate sends on retry)
CREATE TABLE IF NOT EXISTS reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES schedules(id) ON DELETE CASCADE,
  caregiver_id UUID REFERENCES caregivers(id) ON DELETE SET NULL,
  template_id UUID REFERENCES templates(id) ON DELETE SET NULL,
  reminder_type TEXT NOT NULL CHECK (
    reminder_type IN (
      'consent_invite',
      'dose_morning',
      'dose_evening',
      'refill_d3',
      'refill_d1',
      'refill_overdue2',
      'caregiver_refill',
      'refill_ready',
      'help_auto_reply',
      'marketing_campaign'
    )
  ),
  idempotency_key TEXT NOT NULL UNIQUE,
  scheduled_for TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'dead_letter', 'suppressed')
  ),
  suppression_reason TEXT,
  error_message TEXT,
  provider_message_id TEXT,
  rendered_body TEXT,
  rendered_buttons JSONB DEFAULT '[]'::jsonb,
  voice_note_url TEXT,
  cost_minor INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reminders_tenant_scheduled ON reminders(tenant_id, scheduled_for DESC);
CREATE INDEX IF NOT EXISTS idx_reminders_provider_msg ON reminders(provider_message_id);

-- 11. replies
CREATE TABLE IF NOT EXISTS replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  reminder_id UUID REFERENCES reminders(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (
    action IN (
      'yes_consent',
      'taken',
      'missed',
      'help',
      'refill',
      'call_pharmacy',
      'already_bought',
      'stop',
      'start_qr',
      'unknown'
    )
  ),
  raw_text TEXT,
  provider_message_id TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_replies_tenant_received ON replies(tenant_id, received_at DESC);

-- 12. tasks (Today inbox: refill, help, missed_dose, qr_enrol)
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  schedule_id UUID REFERENCES schedules(id) ON DELETE SET NULL,
  task_type TEXT NOT NULL CHECK (task_type IN ('refill', 'help', 'missed_dose', 'qr_enrol')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'called')),
  priority INTEGER NOT NULL DEFAULT 2, -- 1=high (help), 2=normal (refill), 3=low (missed_dose)
  summary TEXT NOT NULL,
  estimated_value_minor INTEGER NOT NULL DEFAULT 0,
  recovered_value_minor INTEGER NOT NULL DEFAULT 0,
  call_logged BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_status ON tasks(tenant_id, status, priority, created_at DESC);

-- 13. audit_log (append-only)
CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_tenant_created ON audit_log(tenant_id, created_at DESC);

-- 14. message_costs (monthly meter per tenant)
CREATE TABLE IF NOT EXISTS message_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL, -- 'YYYY-MM'
  utility_count INTEGER NOT NULL DEFAULT 0,
  marketing_count INTEGER NOT NULL DEFAULT 0,
  total_cost_minor INTEGER NOT NULL DEFAULT 0,
  cap_minor INTEGER NOT NULL DEFAULT 500000,
  auto_paused_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, month_key)
);

-- 15. plans & invoices (pass-through message charges shown separately)
CREATE TABLE IF NOT EXISTS plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  monthly_fee_minor INTEGER NOT NULL,
  included_patients INTEGER NOT NULL DEFAULT 500,
  utility_msg_rate_minor INTEGER NOT NULL DEFAULT 15, -- 0.15 INR / AED
  marketing_msg_rate_minor INTEGER NOT NULL DEFAULT 80, -- 0.80 INR / AED
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id UUID REFERENCES plans(id) ON DELETE SET NULL,
  month_key TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  plan_fee_minor INTEGER NOT NULL DEFAULT 0,
  evening_addon_fee_minor INTEGER NOT NULL DEFAULT 0,
  message_passthrough_minor INTEGER NOT NULL DEFAULT 0,
  utility_messages INTEGER NOT NULL DEFAULT 0,
  marketing_messages INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'paid')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, month_key)
);

-- Scheduler heartbeat & delivery health tracking
CREATE TABLE IF NOT EXISTS scheduler_heartbeats (
  worker_id TEXT PRIMARY KEY,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  jobs_processed INTEGER NOT NULL DEFAULT 0,
  dead_letter_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'healthy'
);

-- Marketing campaigns tracking (max 2/month enforced)
CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  month_key TEXT NOT NULL,
  template_id UUID REFERENCES templates(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  recipients_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked', 'sent')),
  blocked_reason TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Prevent UPDATE/DELETE on audit_log and consents (immutable ledgers)
CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Ledger table % is append-only; % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

DROP TRIGGER IF EXISTS trg_consents_immutable ON consents;
CREATE TRIGGER trg_consents_immutable
  BEFORE UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

-- Grant table privileges to non-superuser app role
GRANT USAGE ON SCHEMA public TO pillloop_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pillloop_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pillloop_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pillloop_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO pillloop_app;
