export interface WhatsAppButton {
  id: string;
  title: string;
}

export interface OutgoingWhatsAppMessage {
  tenantId: string;
  to: string;
  body: string;
  footer?: string;
  buttons?: WhatsAppButton[]; // Max 3 buttons (non-negotiable PRD rule)
  voiceNoteUrl?: string;
  wabaPhoneNumberId?: string | null;
  templateName?: string;
  templateLanguage?: string;
  idempotencyKey: string;
}

export interface ProviderSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface WhatsAppProvider {
  readonly name: string;
  sendMessage(msg: OutgoingWhatsAppMessage): Promise<ProviderSendResult>;
}
