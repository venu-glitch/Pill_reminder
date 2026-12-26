-- Migration 004: Prescription-Triggered Medication Reminders Flow
-- Adds prescription_enrolments (billing trigger -> QR token -> patient confirmation),
-- channel-independent delivery (WhatsApp, SMS, PWA), neutral lock-screen privacy toggle,
-- Canada/UAE multi-market support, and Remind-later / Pause / Unclear-directions flows.

-- 1. Tenant extensions (sponsor identity, WhatsApp policy approval gate, allowed channels)
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS sponsor_name TEXT,
  ADD COLUMN IF NOT EXISTS whatsapp_policy_approved BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS allowed_channels TEXT[] NOT NULL DEFAULT ARRAY['whatsapp', 'sms', 'pwa_web_push'];

-- 2. Patient extensions (channel preference, lock-screen privacy default TRUE, optional refill prompts, patient TZ/quiet hours)
ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS preferred_channel TEXT NOT NULL DEFAULT 'whatsapp'
    CHECK (preferred_channel IN ('whatsapp', 'sms', 'pwa_web_push')),
  ADD COLUMN IF NOT EXISTS hide_medicine_name_in_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS refill_prompts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS patient_timezone TEXT,
  ADD COLUMN IF NOT EXISTS quiet_hours_start TEXT,
  ADD COLUMN IF NOT EXISTS quiet_hours_end TEXT;

-- 3. Schedule extensions (exact prescribed directions, confirmed times, confirmation metadata, course end date)
ALTER TABLE schedules
  ADD COLUMN IF NOT EXISTS prescribed_directions TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_times TEXT[] NOT NULL DEFAULT ARRAY['08:00'],
  ADD COLUMN IF NOT EXISTS schedule_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS schedule_confirmed_by TEXT
    CHECK (schedule_confirmed_by IS NULL OR schedule_confirmed_by IN ('patient', 'pharmacist', 'billing_system')),
  ADD COLUMN IF NOT EXISTS course_end_date DATE;

-- 4. Reminder channel & new reminder types (dose_snooze, course_complete)
ALTER TABLE reminders
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp'
    CHECK (channel IN ('whatsapp', 'sms', 'pwa_web_push'));

ALTER TABLE reminders DROP CONSTRAINT IF EXISTS reminders_reminder_type_check;
ALTER TABLE reminders ADD CONSTRAINT reminders_reminder_type_check CHECK (
  reminder_type IN (
    'consent_invite',
    'dose_morning',
    'dose_evening',
    'dose_snooze',
    'course_complete',
    'refill_d3',
    'refill_d1',
    'refill_overdue2',
    'caregiver_refill',
    'refill_ready',
    'help_auto_reply',
    'marketing_campaign'
  )
);

-- 5. Replies: add remind_later, pause, resume (all recorded as self-reported)
ALTER TABLE replies DROP CONSTRAINT IF EXISTS replies_action_check;
ALTER TABLE replies ADD CONSTRAINT replies_action_check CHECK (
  action IN (
    'yes_consent',
    'taken',
    'missed',
    'remind_later',
    'pause',
    'resume',
    'help',
    'refill',
    'call_pharmacy',
    'already_bought',
    'stop',
    'start_qr',
    'unknown'
  )
);

-- 6. Tasks: add unclear_directions (when prescribed directions are missing/unclear -> refer to pharmacy)
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_task_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_task_type_check CHECK (
  task_type IN ('refill', 'help', 'missed_dose', 'qr_enrol', 'unclear_directions')
);

-- 7. Prescription Enrolments (billing event -> short-lived QR/link token -> patient activation)
CREATE TABLE IF NOT EXISTS prescription_enrolments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  rx_reference TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'qr_manual' CHECK (source IN ('qr_manual', 'receipt_handoff', 'pos_api')),
  patient_name TEXT,
  patient_mobile TEXT,
  medicines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'qr_opened', 'activated', 'referred_to_pharmacy', 'expired', 'revoked')),
  qr_opened_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  activated_patient_id UUID REFERENCES patients(id) ON DELETE SET NULL,
  referred_reason TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rx_enrolments_tenant_created
  ON prescription_enrolments(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rx_enrolments_token
  ON prescription_enrolments(token);

-- 8. Row-Level Security & Grants for pillloop_app
ALTER TABLE prescription_enrolments ENABLE ROW LEVEL SECURITY;
ALTER TABLE prescription_enrolments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rx_enrolments_tenant_isolation ON prescription_enrolments;
CREATE POLICY rx_enrolments_tenant_isolation ON prescription_enrolments
  USING (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR token = NULLIF(current_setting('app.activation_token', true), '')
  )
  WITH CHECK (
    current_setting('app.is_platform_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR token = NULLIF(current_setting('app.activation_token', true), '')
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON prescription_enrolments TO pillloop_app;
