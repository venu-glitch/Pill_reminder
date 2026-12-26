import { randomUUID } from "node:crypto";
import { getWhatsAppProvider, WhatsAppButton } from "../whatsapp";

export interface ChannelSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

export type DeliveryChannel = "whatsapp" | "sms" | "pwa_web_push";

export interface ChannelMessage {
  channel: DeliveryChannel;
  tenantId: string;
  to: string;
  body: string;
  footer?: string;
  buttons?: WhatsAppButton[];
  voiceNoteUrl?: string;
  wabaPhoneNumberId?: string | null;
  templateName?: string;
  templateLanguage?: string;
  idempotencyKey: string;
}

export interface ChannelSentRecord {
  providerMessageId: string;
  channel: DeliveryChannel;
  tenantId: string;
  to: string;
  body: string;
  sentAt: string;
}

declare global {
  // eslint-disable-next-line no-var
  var __pillReminderChannelLog: ChannelSentRecord[] | undefined;
}

export function getChannelSentLog(): ChannelSentRecord[] {
  if (!global.__pillReminderChannelLog) {
    global.__pillReminderChannelLog = [];
  }
  return global.__pillReminderChannelLog;
}

export function buildNeutralLockScreenReminder(pharmacyName: string): string {
  return `Hello from ${pharmacyName}. You have a medication reminder scheduled for now. Please follow the directions provided by your healthcare professional. Have you taken your scheduled dose?`;
}

export async function sendViaChannel(msg: ChannelMessage): Promise<ChannelSendResult> {
  if (msg.channel === "whatsapp") {
    const provider = getWhatsAppProvider();
    return provider.sendMessage({
      tenantId: msg.tenantId,
      to: msg.to,
      body: msg.body,
      footer: msg.footer,
      buttons: msg.buttons,
      voiceNoteUrl: msg.voiceNoteUrl,
      wabaPhoneNumberId: msg.wabaPhoneNumberId,
      templateName: msg.templateName,
      templateLanguage: msg.templateLanguage,
      idempotencyKey: msg.idempotencyKey,
    });
  }

  if (msg.channel === "sms") {
    const smsWebhook = process.env.SMS_WEBHOOK_URL;
    if (smsWebhook) {
      try {
        const res = await fetch(smsWebhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            to: msg.to,
            body: msg.footer ? `${msg.body}\n${msg.footer}` : msg.body,
            idempotencyKey: msg.idempotencyKey,
          }),
        });
        if (!res.ok) {
          return { ok: false, error: `SMS provider HTTP ${res.status}` };
        }
        const data = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, providerMessageId: data.id || `sms_${randomUUID()}` };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "SMS send error" };
      }
    }
    const allowMock =
      process.env.NODE_ENV !== "production" || process.env.WHATSAPP_PROVIDER === "mock";
    if (!allowMock) {
      return { ok: false, error: "SMS provider (SMS_WEBHOOK_URL) is not configured" };
    }
    const id = `sms_mock_${randomUUID()}`;
    getChannelSentLog().push({
      providerMessageId: id,
      channel: "sms",
      tenantId: msg.tenantId,
      to: msg.to,
      body: msg.body,
      sentAt: new Date().toISOString(),
    });
    return { ok: true, providerMessageId: id };
  }

  // pwa_web_push
  const pushWebhook = process.env.PWA_PUSH_WEBHOOK_URL;
  if (pushWebhook) {
    try {
      const res = await fetch(pushWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: msg.to,
          title: "Medication Reminder",
          body: msg.body,
          idempotencyKey: msg.idempotencyKey,
        }),
      });
      if (!res.ok) {
        return { ok: false, error: `PWA Push HTTP ${res.status}` };
      }
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { ok: true, providerMessageId: data.id || `pwa_${randomUUID()}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "PWA push error" };
    }
  }
  const allowMock =
    process.env.NODE_ENV !== "production" || process.env.WHATSAPP_PROVIDER === "mock";
  if (!allowMock) {
    return { ok: false, error: "PWA push provider (PWA_PUSH_WEBHOOK_URL) is not configured" };
  }
  const id = `pwa_mock_${randomUUID()}`;
  getChannelSentLog().push({
    providerMessageId: id,
    channel: "pwa_web_push",
    tenantId: msg.tenantId,
    to: msg.to,
    body: msg.body,
    sentAt: new Date().toISOString(),
  });
  return { ok: true, providerMessageId: id };
}
