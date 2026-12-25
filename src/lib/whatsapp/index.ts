import { MetaCloudApiAdapter } from "./meta-cloud-adapter";
import { MockWhatsAppAdapter } from "./mock-adapter";
import { WhatsAppProvider } from "./types";

export function getWhatsAppProvider(): WhatsAppProvider {
  if (process.env.WHATSAPP_PROVIDER === "meta_cloud") {
    return new MetaCloudApiAdapter();
  }
  return new MockWhatsAppAdapter();
}

export * from "./types";
export { MetaCloudApiAdapter, MockWhatsAppAdapter };
