# Pill Reminder

White-label WhatsApp pill & refill reminder platform for pharmacies and hospitals (India first, Dubai-ready).

> **Honest maturity status:** Design target 10/10. Proven today 1/10 — proven score only rises with real pharmacy use, delivery data, and renewals. Do not claim 10/10 proven in sales material.
> **Synthetic data only:** All demo tenants and patients are 100% synthetic. No real patient data is stored in this repository.

## Build Milestones
1. **Milestone 1 (Foundation):** OTP auth, multi-tenant Postgres RLS isolation, RBAC, audit log, 50-patient synthetic demo seed.
2. **Milestone 2 (Patients & Consents):** Patient CRUD, medicine autocomplete, run-out maths, immutable consent ledger, QR enrolment.
3. **Milestone 3 (Scheduler & WhatsApp):** BullMQ scheduler + DLQ + heartbeat, refill engine (−3/−1/+2), Meta Cloud API adapter + local simulator, neutral templates, webhooks, STOP <1 min.
4. **Milestone 4 (Dose Reminders, Tasks & Caregiver):** Capped 1/day dose summary, Taken/Missed/Help replies, Today task inbox, caregiver refill copy, call-pharmacy button, EN/HI voice notes.
5. **Milestone 5 (Reports, Guardrails & Marketing Lock):** Reports & recovered revenue (₹/AED), cost meter + auto-pause, per-tenant/per-template kill switches, guardrails, marketing module OFF/locked by default + Dubai DHA/MOHAP lock.
6. **Milestone 6 (Hardening):** 100-tenant × 300-patient load test (<2s dashboard), Postgres backup/restore drill, observability, EN/HI language pack, 2-min demo script, production deploy checklist.
