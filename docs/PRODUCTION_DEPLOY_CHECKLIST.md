# Pill Reminder Production Deployment Checklist (India First, Dubai-Ready)

> **Honest Maturity Notice**: Design target 10/10. Proven today 1/10 — proven only rises with real pharmacy use, delivery data, and renewals. Do not claim 10/10 proven in sales material.

## 1. Secrets & Security (Mandatory Before Go-Live)
- [ ] `NODE_ENV=production`
- [ ] `JWT_SECRET` set to a cryptographically random >= 32-char secret (stored in vault/env, never in git)
- [ ] `OTP_DEMO_MODE=false` and `OTP_WEBHOOK_URL` connected to SMS/WhatsApp OTP gateway
- [ ] `WHATSAPP_PROVIDER=meta_cloud`
- [ ] `META_CLOUD_ACCESS_TOKEN`, `META_CLOUD_APP_SECRET`, `META_CLOUD_WEBHOOK_VERIFY_TOKEN` configured (webhook fails closed when `META_CLOUD_APP_SECRET` is unset)
- [ ] PostgreSQL `DATABASE_URL` uses non-superuser `pillloop_app` (`NOBYPASSRLS`) so Row-Level Security is strictly enforced on every request
- [ ] `DATABASE_ADMIN_URL` restricted to migration/platform-admin jobs only
- [ ] Docker / Postgres / Redis ports bound to private VPC / localhost only (never public `0.0.0.0`)

## 2. WhatsApp Business API & Template Approvals
- [ ] Pharmacy WABA phone number verified and mapped to `tenants.waba_phone_number_id`
- [ ] Approved Meta Utility templates submitted in EN and HI:
  - `consent_invite` (YES / STOP)
  - `dose_morning` (Taken / Missed / Help — max 3 buttons)
  - `refill_d3`, `refill_d1`, `refill_overdue2` (Refill / Call Pharmacy / Already Bought)
  - `refill_ready` (Call Pharmacy)
  - `caregiver_refill` (Refill-only, zero dose details)
- [ ] Confirm ZERO offer/discount words in utility templates (`validateTemplateGuardrails` enforced)
- [ ] Confirm ZERO medical-advice or dosing-change language anywhere in templates/auto-replies

## 3. Compliance & Governance (India DPDP & Dubai DHA/MOHAP)
- [ ] Marketing module remains **OFF / LOCKED** (`marketing_enabled = FALSE`) by default
- [ ] Separate care consent vs marketing consent ledger verified (`consents` table append-only)
- [ ] STOP honoured < 1 minute, logged to `consents` + `audit_log`, suppresses all future sends
- [ ] Privacy export (`/api/patients/[id]/export`) and delete (`/api/patients/[id]`) tested
- [ ] For UAE/Dubai tenants: `dha_mohap_licence_number` verified and timezone set to `Asia/Dubai` (AED)

## 4. Reliability, Backups & Observability
- [ ] Start BullMQ worker process (`npm run worker`) and verify `/api/health` + `/api/metrics` show fresh scheduler heartbeat
- [ ] Automated daily encrypted `pg_dump` + monthly restore drill (`bash scripts/backup-restore-drill.sh`)
- [ ] Alerting configured on `/api/metrics`: `pillloop_db_up == 0`, `pillloop_reminders_dlq_total > 0`, `pillloop_scheduler_heartbeat_age_seconds > 180`
- [ ] Emergency tenant kill switch tested in `/settings` and `/admin`
