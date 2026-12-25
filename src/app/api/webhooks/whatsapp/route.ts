import { NextRequest, NextResponse } from "next/server";
import { MetaCloudApiAdapter } from "@/lib/whatsapp";
import { processWhatsAppWebhook, IncomingWebhookPayload } from "@/lib/webhooks";

/**
 * Meta Cloud API webhook verification handshake (GET).
 */
export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");
  const expected =
    process.env.META_CLOUD_WEBHOOK_VERIFY_TOKEN || "pillloop-verify-token";

  if (mode === "subscribe" && token === expected && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }
  return NextResponse.json({ error: "Verification failed" }, { status: 403 });
}

/**
 * Receives both normalized simulator payloads and Meta Cloud API webhook envelopes.
 */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const sig = req.headers.get("x-hub-signature-256");

  if (!MetaCloudApiAdapter.verifySignature(rawBody, sig)) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  try {
    const json = JSON.parse(rawBody);

    // Normalized PillLoop / Simulator payload
    if (json.eventType === "reply" || json.eventType === "status") {
      const result = await processWhatsAppWebhook(json as IncomingWebhookPayload);
      return NextResponse.json(result);
    }

    // Meta Cloud API envelope parsing
    const results = [];
    const entries = json?.entry || [];
    for (const entry of entries) {
      for (const change of entry?.changes || []) {
        const value = change?.value;
        for (const st of value?.statuses || []) {
          if (["delivered", "read", "failed"].includes(st.status)) {
            results.push(
              await processWhatsAppWebhook({
                eventType: "status",
                providerMessageId: st.id,
                deliveryStatus: st.status,
                errorMessage: st.errors?.[0]?.title,
              })
            );
          }
        }
        const wabaPhoneNumberId = value?.metadata?.phone_number_id;
        for (const msg of value?.messages || []) {
          const buttonId =
            msg?.interactive?.button_reply?.id || msg?.button?.payload;
          const text =
            msg?.text?.body || msg?.interactive?.button_reply?.title;
          results.push(
            await processWhatsAppWebhook({
              eventType: "reply",
              wabaPhoneNumberId,
              fromMobile: msg.from,
              buttonId,
              text,
              providerMessageId: msg.id,
            })
          );
        }
      }
    }

    return NextResponse.json({ ok: true, processed: results.length, results });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Webhook processing failed" },
      { status: 400 }
    );
  }
}
