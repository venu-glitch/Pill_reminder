# Pill Reminder 2-Minute Pharmacy Owner Demo Script (Synthetic Data Only)

> Uses the pre-seeded **Arogya Care Pharmacy (Hyderabad, INR)** demo tenant (50 synthetic patients, zero real patient data). Also available: **Al Noor Pharmacy & Clinic (Dubai, AED)**.

## 0:00 – 0:25 · Passwordless Login & Today Inbox
1. Open `/login` and click **Arogya Owner (+919000000001)** (synthetic demo account).
2. Land on **Today (`/`)**: point out the 4 owner KPIs — *Refills due*, *Help requests*, *Missed doses*, *Revenue recovered* — and zero vanity charts.

## 0:25 – 0:55 · <30-Second Counter Enrolment + QR Poster
1. Click **Add patient (30s)** (`/add-patient`).
2. Enter synthetic mobile, name, select **Metformin 500mg** from autocomplete, quantity `30`, `2/day` → live run-out date & `-3 / -1 / +2` refill dates calculate automatically.
3. Choose **Hindi (HI)** + **Voice note** toggle. Note that **Marketing consent** is unchecked and separate from care consent.
4. Click **Enrol Patient** (completes in <30s) and show the printable counter QR poster.

## 0:55 – 1:30 · Elderly-Friendly WhatsApp Simulator & One-Tap Recovery
1. Open **Simulator (`/simulator`)**, pick the patient, trigger **Morning Dose** (capped 1/day, max 3 large buttons, playable EN/HI voice note).
2. Tap **Refill** → switch back to **Today (`/`)** → tap **Confirm Ready** → watch *Revenue recovered* increment and the patient receive `refill_ready`.
3. Tap **Help** → show safe, non-medical-advice auto-reply + high-priority staff task with one-tap **Call**.
4. Tap **STOP** → show instant opt-out (<1 min), logged in immutable consent ledger, and suppression of subsequent sends.

## 1:30 – 2:00 · Cost Meter, Kill Switch & Locked Marketing
1. Open **Reports (`/reports`)** → show delivery/read/conversion rates, monthly WhatsApp cost meter, pass-through invoices, and RLS-isolated CSV export.
2. Open **Settings (`/settings`)** → show **Emergency Kill Switch** and **Marketing Module (Locked by Default)** — attempt a test send to demonstrate `403 Blocked + Audited`.
