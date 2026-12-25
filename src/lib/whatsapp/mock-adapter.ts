import crypto from "node:crypto";
import { OutgoingWhatsAppMessage, ProviderSendResult, WhatsAppProvider } from "./types";

/**
 * Local deterministic WhatsApp simulator adapter for testing, CI, and 2-minute synthetic demos.
 */
export class MockWhatsAppAdapter implements WhatsAppProvider {
  readonly name = "mock";
  static sentLog: Array<OutgoingWhatsAppMessage & { providerMessageId: string; sentAt: string }> = [];
  static forceNextFailure: string | null = null;

  async sendMessage(msg: OutgoingWhatsAppMessage): Promise<ProviderSendResult> {
    if (msg.buttons && msg.buttons.length > 3) {
      return { ok: false, error: "PRD rule violation: max 3 WhatsApp buttons allowed" };
    }
    if (MockWhatsAppAdapter.forceNextFailure) {
      const err = MockWhatsAppAdapter.forceNextFailure;
      MockWhatsAppAdapter.forceNextFailure = null;
      return { ok: false, error: err };
    }

    const providerMessageId = `wamid.mock.${crypto.randomBytes(6).toString("hex")}`;
    MockWhatsAppAdapter.sentLog.push({
      ...msg,
      providerMessageId,
      sentAt: new Date().toISOString(),
    });
    if (MockWhatsAppAdapter.sentLog.length > 500) {
      MockWhatsAppAdapter.sentLog.shift();
    }
    return { ok: true, providerMessageId };
  }
}
