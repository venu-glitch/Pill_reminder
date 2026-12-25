import crypto from "node:crypto";
import { OutgoingWhatsAppMessage, ProviderSendResult, WhatsAppProvider } from "./types";

/**
 * Meta WhatsApp Cloud API (v21.0) direct adapter.
 * Selected as the primary production provider; clean adapter interface keeps switching to
 * Gupshup/AiSensy/Wati/Twilio a single-file swap.
 */
export class MetaCloudApiAdapter implements WhatsAppProvider {
  readonly name = "meta_cloud";
  private readonly apiVersion: string;
  private readonly accessToken: string;

  constructor() {
    this.apiVersion = process.env.META_CLOUD_API_VERSION || "v21.0";
    this.accessToken = process.env.META_CLOUD_ACCESS_TOKEN || "";
  }

  async sendMessage(msg: OutgoingWhatsAppMessage): Promise<ProviderSendResult> {
    if (msg.buttons && msg.buttons.length > 3) {
      return { ok: false, error: "PRD rule violation: max 3 WhatsApp buttons allowed" };
    }
    if (!this.accessToken || !msg.wabaPhoneNumberId) {
      return {
        ok: false,
        error: "Meta Cloud API credentials or tenant waba_phone_number_id not configured",
      };
    }

    const url = `https://graph.facebook.com/${this.apiVersion}/${msg.wabaPhoneNumberId}/messages`;
    const toDigits = msg.to.replace(/[^\d]/g, "");

    const payload = msg.templateName
      ? {
          messaging_product: "whatsapp",
          to: toDigits,
          type: "template",
          template: {
            name: msg.templateName,
            language: { code: msg.templateLanguage || "en" },
          },
        }
      : msg.buttons && msg.buttons.length > 0
      ? {
            messaging_product: "whatsapp",
            to: toDigits,
            type: "interactive",
            interactive: {
              type: "button",
              body: { text: msg.body },
              ...(msg.footer ? { footer: { text: msg.footer.slice(0, 60) } } : {}),
              action: {
                buttons: msg.buttons.slice(0, 3).map((b) => ({
                  type: "reply",
                  reply: { id: b.id, title: b.title.slice(0, 20) },
                })),
              },
            },
          }
        : {
            messaging_product: "whatsapp",
            to: toDigits,
            type: "text",
            text: { body: msg.footer ? `${msg.body}\n\n${msg.footer}` : msg.body },
          };

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        return {
          ok: false,
          error: json?.error?.message || `Meta API HTTP ${res.status}`,
        };
      }
      return {
        ok: true,
        providerMessageId: json?.messages?.[0]?.id || `wamid.meta.${Date.now()}`,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error sending WhatsApp",
      };
    }
  }

  static verifySignature(rawBody: string, signatureHeader: string | null): boolean {
    const appSecret = process.env.META_CLOUD_APP_SECRET;
    if (!appSecret) {
      // Fail closed in production; allow unsigned simulator calls only in dev/test
      return process.env.NODE_ENV !== "production";
    }
    if (!signatureHeader?.startsWith("sha256=")) return false;
    const expected = crypto
      .createHmac("sha256", appSecret)
      .update(rawBody)
      .digest("hex");
    const provided = signatureHeader.slice(7);
    if (expected.length !== provided.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
  }
}
