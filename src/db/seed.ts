import "dotenv/config";
import { withPlatformAdmin } from "../lib/db";
import { recordAuditEvent } from "../lib/audit";
import enPack from "../i18n/en.json";
import hiPack from "../i18n/hi.json";

export const DEMO_TENANT_IN_ID = "11111111-1111-4111-8111-111111111111";
export const DEMO_TENANT_AE_ID = "22222222-2222-4222-8222-222222222222";
export const DEMO_TENANT_CA_ID = "33333333-3333-4333-8333-333333333333";

const SYNTHETIC_MEDICINES = [
  { name: "Metformin 500mg", qty: 30, tpd: 2, price: 12000, isRx: true },
  { name: "Amlodipine 5mg", qty: 30, tpd: 1, price: 9500, isRx: true },
  { name: "Atorvastatin 10mg", qty: 30, tpd: 1, price: 18500, isRx: true },
  { name: "Telmisartan 40mg", qty: 30, tpd: 1, price: 21000, isRx: true },
  { name: "Thyroxine 50mcg", qty: 30, tpd: 1, price: 14000, isRx: true },
  { name: "Glimepiride 2mg", qty: 30, tpd: 1, price: 16500, isRx: true },
  { name: "Pantoprazole 40mg", qty: 15, tpd: 1, price: 11000, isRx: true },
  { name: "Rosuvastatin 10mg", qty: 30, tpd: 1, price: 24000, isRx: true },
  { name: "Vitamin D3 60000 IU", qty: 8, tpd: 0.25, price: 19000, isRx: false },
  { name: "Losartan 50mg", qty: 30, tpd: 1, price: 15500, isRx: true },
];

const SYNTHETIC_FIRST_NAMES = [
  "Ramesh", "Lakshmi", "Suresh", "Anitha", "Venkatesh", "Padma", "Rajesh", "Kavitha", "Prakash", "Sunitha",
  "Mahesh", "Geetha", "Naresh", "Vijaya", "Srinivas", "Meena", "Kiran", "Rekha", "Deepak", "Shobha",
  "Mohan", "Radha", "Harish", "Savitha", "Ashok", "Usha", "Raju", "Sujatha", "Gopal", "Bhavani",
  "Ravi", "Latha", "Satish", "Manjula", "Vinod", "Nirmala", "Kishore", "Sarada", "Anil", "Jyothi",
  "Prasad", "Swathi", "Chandra", "Divya", "Babu", "Renuka", "Siva", "Aruna", "Murali", "Pushpa",
];

const SYNTHETIC_LAST_NAMES = [
  "Rao", "Reddy", "Sharma", "Verma", "Nair", "Patel", "Gupta", "Iyer", "Kumar", "Desai",
];

function addDaysIso(base: Date, days: number): string {
  const d = new Date(base.getTime() + days * 86400000);
  return d.toISOString().slice(0, 10);
}

export async function seedDemoData() {
  const today = new Date();
  const monthKey = today.toISOString().slice(0, 7);

  await withPlatformAdmin(async (client) => {
    // Plans
    await client.query(`
      INSERT INTO plans (code, name, currency, monthly_fee_minor, included_patients, utility_msg_rate_minor, marketing_msg_rate_minor)
      VALUES
        ('pharmacy-in-starter', 'India Pharmacy Pro', 'INR', 249900, 500, 15, 80),
        ('clinic-ae-pro', 'Dubai Clinic & Pharmacy Pro', 'AED', 39900, 500, 15, 80)
      ON CONFLICT (code) DO NOTHING
    `);

    // Tenant 1: India Demo Pharmacy (50 synthetic patients)
    await client.query(
      `INSERT INTO tenants (
        id, slug, name, country_code, timezone, currency, phone, whatsapp_number,
        whatsapp_status, primary_color, accent_color, default_language, supported_languages,
        marketing_enabled, kill_switch_active, is_demo
      ) VALUES (
        $1, 'arogya-hyd', 'Arogya Care Pharmacy (Demo)', 'IN', 'Asia/Kolkata', 'INR',
        '+914023456789', '+919000099001', 'connected', '#0f766e', '#0d9488', 'en',
        ARRAY['en','hi'], FALSE, FALSE, TRUE
      ) ON CONFLICT (id) DO NOTHING`,
      [DEMO_TENANT_IN_ID]
    );

    // Tenant 2: Dubai Demo Pharmacy (10 synthetic patients, marketing locked without DHA/MOHAP)
    await client.query(
      `INSERT INTO tenants (
        id, slug, name, country_code, timezone, currency, phone, whatsapp_number,
        whatsapp_status, primary_color, accent_color, default_language, supported_languages,
        marketing_enabled, dha_mohap_licence_number, dha_mohap_licence_verified, kill_switch_active, is_demo
      ) VALUES (
        $1, 'alnoor-dxb', 'Al Noor Pharmacy & Clinic (Demo)', 'AE', 'Asia/Dubai', 'AED',
        '+97142345678', '+971500009901', 'connected', '#1d4ed8', '#2563eb', 'en',
        ARRAY['en','hi'], FALSE, NULL, FALSE, FALSE, TRUE
      ) ON CONFLICT (id) DO NOTHING`,
      [DEMO_TENANT_AE_ID]
    );

    // Tenant 3: Canada Demo Pharmacy (Toronto, CAD — WhatsApp policy pending approval, SMS/PWA active)
    await client.query(
      `INSERT INTO tenants (
        id, slug, name, sponsor_name, country_code, timezone, currency, phone, whatsapp_number,
        whatsapp_status, primary_color, accent_color, default_language, supported_languages,
        marketing_enabled, whatsapp_policy_approved, allowed_channels, kill_switch_active, is_demo
      ) VALUES (
        $1, 'mapleleaf-yyz', 'Maple Leaf Pharmacy (Toronto Demo)', 'Maple Leaf Care Group', 'CA',
        'America/Toronto', 'CAD', '+14165550199', '+14165550199', 'pending', '#b91c1c', '#dc2626', 'en',
        ARRAY['en'], FALSE, FALSE, ARRAY['sms', 'pwa_web_push'], FALSE, TRUE
      ) ON CONFLICT (id) DO NOTHING`,
      [DEMO_TENANT_CA_ID]
    );

    // Users (Owner, Staff, Read-Only for each tenant)
    await client.query(
      `INSERT INTO users (tenant_id, mobile, name, role) VALUES
        ($1, '+919000000001', 'Dr. Arvind Rao (Owner)', 'owner'),
        ($1, '+919000000002', 'Priya Nair (Pharmacist)', 'staff'),
        ($1, '+919000000003', 'Vikram Audit (Read-Only)', 'read_only'),
        ($2, '+971500000001', 'Dr. Tariq Hassan (Owner)', 'owner'),
        ($2, '+971500000002', 'Meera Menon (Pharmacist)', 'staff'),
        ($3, '+14165550001', 'Sarah Chen (Toronto Owner)', 'owner'),
        ($3, '+14165550002', 'David Patel (Toronto Pharmacist)', 'staff')
      ON CONFLICT (tenant_id, mobile) DO NOTHING`,
      [DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID, DEMO_TENANT_CA_ID]
    );

    // Platform Admin (check existence since NULL tenant_id is distinct in composite unique)
    const adminExists = await client.query(
      "SELECT id FROM users WHERE tenant_id IS NULL AND mobile = '+919999900000' LIMIT 1"
    );
    if (adminExists.rowCount === 0) {
      await client.query(
        `INSERT INTO users (tenant_id, mobile, name, role)
         VALUES (NULL, '+919999900000', 'Pill Reminder Platform Admin', 'platform_admin')`
      );
    }

    // Neutral utility templates for both tenants (EN + HI)
    for (const tenantId of [DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID]) {
      for (const [lang, pack] of [
        ["en", enPack],
        ["hi", hiPack],
      ] as const) {
        const templateDefs = [
          { code: "consent_invite", name: "Care Consent Invite", body: pack.consent_invite.body, buttons: Object.values(pack.consent_invite.buttons) },
          { code: "dose_morning", name: "Daily Morning Dose Summary", body: pack.dose_morning.body, buttons: Object.values(pack.dose_morning.buttons) },
          { code: "refill_d3", name: "Refill Reminder (-3 days)", body: pack.refill_d3.body, buttons: Object.values(pack.refill_d3.buttons) },
          { code: "refill_d1", name: "Refill Reminder (-1 day)", body: pack.refill_d1.body, buttons: Object.values(pack.refill_d1.buttons) },
          { code: "refill_overdue2", name: "Refill Overdue (+2 days)", body: pack.refill_overdue2.body, buttons: Object.values(pack.refill_overdue2.buttons) },
          { code: "help_auto_reply", name: "Help Safe Auto-Reply", body: pack.help_auto_reply.body, buttons: Object.values(pack.help_auto_reply.buttons) },
        ];
        for (const t of templateDefs) {
          await client.query(
            `INSERT INTO templates (tenant_id, code, name, category, language, body, buttons, approval_status, guardrail_passed)
             VALUES ($1, $2, $3, 'utility', $4, $5, $6::jsonb, 'approved', TRUE)
             ON CONFLICT (tenant_id, code, language) DO NOTHING`,
            [tenantId, t.code, t.name, lang, t.body, JSON.stringify(t.buttons)]
          );
        }
      }

      // Medicines catalog
      for (const med of SYNTHETIC_MEDICINES) {
        await client.query(
          `INSERT INTO medicines (tenant_id, name, default_quantity, default_times_per_day, unit_price_minor, is_rx, usage_count)
           VALUES ($1, $2, $3, $4, $5, $6, 10)
           ON CONFLICT (tenant_id, name) DO NOTHING`,
          [tenantId, med.name, med.qty, med.tpd, med.price, med.isRx]
        );
      }
    }

    // Check if 50 synthetic patients already exist for Tenant 1
    const existingCount = await client.query(
      "SELECT COUNT(*)::int AS cnt FROM patients WHERE tenant_id = $1",
      [DEMO_TENANT_IN_ID]
    );
    if (existingCount.rows[0].cnt < 50) {
      const staffRes = await client.query(
        "SELECT id FROM users WHERE tenant_id = $1 AND role = 'staff' LIMIT 1",
        [DEMO_TENANT_IN_ID]
      );
      const staffId = staffRes.rows[0]?.id ?? null;

      const medRows = await client.query(
        "SELECT id, name, default_quantity, default_times_per_day, unit_price_minor FROM medicines WHERE tenant_id = $1",
        [DEMO_TENANT_IN_ID]
      );
      const meds = medRows.rows;

      for (let i = 0; i < 50; i++) {
        const mobile = `+91900001${String(i + 1).padStart(4, "0")}`;
        const name = `${SYNTHETIC_FIRST_NAMES[i]} ${SYNTHETIC_LAST_NAMES[i % SYNTHETIC_LAST_NAMES.length]}`;
        const lang = i % 3 === 0 ? "hi" : "en";
        const preferVoice = i % 4 === 0;
        const status = i === 48 || i === 49 ? "opted_out" : "active";
        const careConsent = status !== "opted_out";

        const pRes = await client.query(
          `INSERT INTO patients (
            tenant_id, mobile, name, language, prefer_voice_note, status,
            care_consent, marketing_consent, outbound_call_consent, opted_out_at, enrolled_via, enrolled_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE, TRUE, $8, 'counter', $9)
          ON CONFLICT (tenant_id, mobile) DO NOTHING
          RETURNING id`,
          [
            DEMO_TENANT_IN_ID,
            mobile,
            name,
            lang,
            preferVoice,
            status,
            careConsent,
            status === "opted_out" ? new Date().toISOString() : null,
            staffId,
          ]
        );
        if (!pRes.rows[0]) continue;
        const patientId = pRes.rows[0].id;

        // Immutable consent ledger entry
        await client.query(
          `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel, recorded_by)
           VALUES ($1, $2, 'care', 'granted', 'v1.0', $3, 'whatsapp', $4)`,
          [
            DEMO_TENANT_IN_ID,
            patientId,
            "Arogya Care Pharmacy (Demo) will remind you about your medicine and refill. Tap YES to start, STOP anytime.",
            staffId,
          ]
        );
        if (status === "opted_out") {
          await client.query(
            `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
             VALUES ($1, $2, 'care', 'revoked', 'v1.0', 'Patient replied STOP', 'whatsapp')`,
            [DEMO_TENANT_IN_ID, patientId]
          );
        }

        // Schedule with varied run-out dates (some due in 3 days, 1 day, overdue 2 days, some active)
        const med = meds[i % meds.length];
        let runOutOffset = 10 + (i % 15);
        if (i < 5) runOutOffset = 3; // Refill -3d due today
        else if (i < 9) runOutOffset = 1; // Refill -1d due today
        else if (i < 12) runOutOffset = -2; // Refill overdue +2d

        const durationDays = Math.max(1, Math.floor(med.default_quantity / Number(med.default_times_per_day)));
        const runOutDate = addDaysIso(today, runOutOffset);
        const startDate = addDaysIso(today, runOutOffset - durationDays);

        const sRes = await client.query(
          `INSERT INTO schedules (
            tenant_id, patient_id, medicine_id, medicine_name, quantity, times_per_day,
            start_date, run_out_date, reminder_times, status, consecutive_missed, estimated_refill_value_minor
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ARRAY['08:00'], $9, $10, $11)
          RETURNING id`,
          [
            DEMO_TENANT_IN_ID,
            patientId,
            med.id,
            med.name,
            med.default_quantity,
            med.default_times_per_day,
            startDate,
            runOutDate,
            status === "opted_out" ? "stopped" : "active",
            i === 12 || i === 13 ? 2 : 0,
            med.unit_price_minor,
          ]
        );
        const scheduleId = sRes.rows[0].id;

        // Add caregiver for first 10 synthetic patients
        if (i < 10) {
          await client.query(
            `INSERT INTO caregivers (tenant_id, patient_id, name, mobile, language, refill_only)
             VALUES ($1, $2, $3, $4, $5, TRUE)`,
            [
              DEMO_TENANT_IN_ID,
              patientId,
              `${SYNTHETIC_FIRST_NAMES[(i + 15) % 50]} (Family)`,
              `+91900002${String(i + 1).padStart(4, "0")}`,
              lang,
            ]
          );
        }

        // Create Today inbox tasks for realistic demo immediately after seed
        if (i < 5) {
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary, estimated_value_minor)
             VALUES ($1, $2, $3, 'refill', 'open', 2, $4, $5)`,
            [
              DEMO_TENANT_IN_ID,
              patientId,
              scheduleId,
              `Refill requested: ${med.name} (qty ${med.default_quantity})`,
              med.unit_price_minor,
            ]
          );
        } else if (i === 5 || i === 6) {
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary, estimated_value_minor)
             VALUES ($1, $2, $3, 'help', 'open', 1, $4, 0)`,
            [
              DEMO_TENANT_IN_ID,
              patientId,
              scheduleId,
              `Patient tapped Help on ${med.name} reminder — safe auto-reply sent, pharmacist callback needed`,
            ]
          );
        } else if (i === 12 || i === 13) {
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary, estimated_value_minor)
             VALUES ($1, $2, $3, 'missed_dose', 'open', 3, $4, 0)`,
            [
              DEMO_TENANT_IN_ID,
              patientId,
              scheduleId,
              `2 consecutive missed doses on ${med.name} — call patient to check`,
            ]
          );
        } else if (i >= 14 && i < 26) {
          // Recovered refills already completed this month (for Reports revenue)
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary, estimated_value_minor, recovered_value_minor, resolved_by, resolved_at)
             VALUES ($1, $2, $3, 'refill', 'done', 2, $4, $5, $5, $6, NOW() - INTERVAL '2 days')`,
            [
              DEMO_TENANT_IN_ID,
              patientId,
              scheduleId,
              `Refill confirmed & ready: ${med.name}`,
              med.unit_price_minor,
              staffId,
            ]
          );
        }
      }
    }

    // Tenant 2 (Dubai): 10 synthetic patients
    const aeCount = await client.query(
      "SELECT COUNT(*)::int AS cnt FROM patients WHERE tenant_id = $1",
      [DEMO_TENANT_AE_ID]
    );
    if (aeCount.rows[0].cnt < 10) {
      const aeNames = [
        "Ahmed Al-Mansoori", "Fatima Al-Hashimi", "Omar Al-Suwaidi", "Aisha Al-Nuaimi", "Khalid Al-Mazrouei",
        "Mariam Al-Dhaheri", "Yusuf Al-Zaabi", "Noura Al-Ketbi", "Hassan Al-Shamsi", "Layla Al-Falasi",
      ];
      const medRows = await client.query(
        "SELECT id, name, default_quantity, default_times_per_day, unit_price_minor FROM medicines WHERE tenant_id = $1",
        [DEMO_TENANT_AE_ID]
      );
      const meds = medRows.rows;
      for (let i = 0; i < 10; i++) {
        const mobile = `+971500001${String(i + 1).padStart(3, "0")}`;
        const pRes = await client.query(
          `INSERT INTO patients (tenant_id, mobile, name, language, status, care_consent, marketing_consent, enrolled_via)
           VALUES ($1, $2, $3, 'en', 'active', TRUE, FALSE, 'counter')
           ON CONFLICT (tenant_id, mobile) DO NOTHING
           RETURNING id`,
          [DEMO_TENANT_AE_ID, mobile, aeNames[i]]
        );
        if (!pRes.rows[0]) continue;
        await client.query(
          `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
           VALUES ($1, $2, 'care', 'granted', 'v1.0', $3, 'whatsapp')`,
          [
            DEMO_TENANT_AE_ID,
            pRes.rows[0].id,
            "Al Noor Pharmacy & Clinic (Demo) will remind you about your medicine and refill. Tap YES to start, STOP anytime.",
          ]
        );
        const med = meds[i % meds.length];
        await client.query(
          `INSERT INTO schedules (tenant_id, patient_id, medicine_id, medicine_name, quantity, times_per_day, start_date, run_out_date, estimated_refill_value_minor)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            DEMO_TENANT_AE_ID,
            pRes.rows[0].id,
            med.id,
            med.name,
            med.default_quantity,
            med.default_times_per_day,
            addDaysIso(today, -12),
            addDaysIso(today, 3 + i),
            6500, // 65.00 AED
          ]
        );
      }
    }

    // Seed monthly message costs & invoices
    const planIn = await client.query("SELECT id FROM plans WHERE code = 'pharmacy-in-starter'");
    const planAe = await client.query("SELECT id FROM plans WHERE code = 'clinic-ae-pro'");

    await client.query(
      `INSERT INTO message_costs (tenant_id, month_key, utility_count, marketing_count, total_cost_minor, cap_minor)
       VALUES ($1, $3, 420, 0, 6300, 500000), ($2, $3, 85, 0, 1275, 500000)
       ON CONFLICT (tenant_id, month_key) DO NOTHING`,
      [DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID, monthKey]
    );

    await client.query(
      `INSERT INTO invoices (tenant_id, plan_id, month_key, currency, plan_fee_minor, evening_addon_fee_minor, message_passthrough_minor, utility_messages, marketing_messages, total_minor, status)
       VALUES
         ($1, $3, $5, 'INR', 249900, 0, 6300, 420, 0, 256200, 'issued'),
         ($2, $4, $5, 'AED', 39900, 0, 1275, 85, 0, 41175, 'issued')
       ON CONFLICT (tenant_id, month_key) DO NOTHING`,
      [DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID, planIn.rows[0]?.id, planAe.rows[0]?.id, monthKey]
    );

    await recordAuditEvent(client, {
      tenantId: DEMO_TENANT_IN_ID,
      action: "system.demo_seed_completed",
      entityType: "tenant",
      entityId: DEMO_TENANT_IN_ID,
      details: { syntheticPatients: 50, note: "100% synthetic demo data" },
    });
  });
}

if (require.main === module) {
  seedDemoData()
    .then(() => {
      console.log("[seed] synthetic demo data ready (50 IN patients, 10 AE patients)");
      process.exit(0);
    })
    .catch((err) => {
      console.error("[seed] failed", err);
      process.exit(1);
    });
}
