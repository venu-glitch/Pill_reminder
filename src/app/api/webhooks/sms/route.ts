import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { processWhatsAppWebhook } from "@/lib/webhooks";
import { withPlatformAdmin } from "@/lib/db";
import { normalizeMobile } from "@/lib/auth";

function verifySmsWebhookSecret(req: NextRequest): boolean {
  const expected = process.env.SMS_WEBHOOK_SECRET;
  if (!expected) {
    return process.env.NODE_ENV !== "production";
  }
  const provided =
    req.headers.get("x-sms-webhook-secret") ||
    (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

/**
 * Inbound SMS webhook (JSON or Twilio-compatible form-urlencoded).
 * Routes STOP, Pause, Resume, Taken, Remind me later, and Help replies
 * through the unified reply & opt-out processor.
 */
export async function POST(req: NextRequest) {
  if (!verifySmsWebhookSecret(req)) {
    return NextResponse.json({ error: "Unauthorized SMS webhook" }, { status: 401 });
  }

  try {
    const contentType = req.headers.get("content-type") || "";
    let fromMobile = "";
    let toMobile = "";
    let text = "";
    let tenantId: string | undefined;
    let providerMessageId: string | undefined;

    if (contentType.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(await req.text());
      fromMobile = params.get("From") || params.get("from") || "";
      toMobile = params.get("To") || params.get("to") || "";
      text = params.get("Body") || params.get("body") || params.get("text") || "";
      tenantId = params.get("tenantId") || undefined;
      providerMessageId = params.get("MessageSid") || params.get("id") || undefined;
    } else {
      const json = (await req.json()) as {
        from?: string;
        fromMobile?: string;
        From?: string;
        to?: string;
        toMobile?: string;
        To?: string;
        text?: string;
        body?: string;
        Body?: string;
        tenantId?: string;
        messageId?: string;
        MessageSid?: string;
      };
      fromMobile = json.fromMobile || json.from || json.From || "";
      toMobile = json.toMobile || json.to || json.To || "";
      text = json.text || json.body || json.Body || "";
      tenantId = json.tenantId;
      providerMessageId = json.messageId || json.MessageSid;
    }

    if (!fromMobile || !text) {
      return NextResponse.json(
        { error: "Both sender mobile (from) and message text (text/Body) are required" },
        { status: 400 }
      );
    }

    // Resolve tenant by SMS destination number (To) when tenantId is not explicitly supplied
    if (!tenantId && toMobile) {
      const normalizedTo = normalizeMobile(toMobile);
      const matched = await withPlatformAdmin(async (client) => {
        const res = await client.query(
          `SELECT id FROM tenants WHERE phone = $1 OR phone = $2 LIMIT 1`,
          [normalizedTo, toMobile.trim()]
        );
        return res.rows[0]?.id as string | undefined;
      });
      if (matched) {
        tenantId = matched;
      }
    }

    const result = await processWhatsAppWebhook({
      eventType: "reply",
      tenantId,
      fromMobile,
      text,
      providerMessageId,
    });

    return NextResponse.json({ ...result, channel: "sms", ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to process SMS webhook" },
      { status: 400 }
    );
  }
}
