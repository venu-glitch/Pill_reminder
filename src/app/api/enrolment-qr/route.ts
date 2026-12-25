import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);

    const tenant = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        "SELECT name, slug, whatsapp_number FROM tenants WHERE id = $1",
        [tenantId]
      );
      return res.rows[0];
    });

    if (!tenant) {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }

    const cleanWa = tenant.whatsapp_number.replace(/[^\d]/g, "");
    const startText = `START ${tenant.slug}`;
    const whatsappUrl = `https://wa.me/${cleanWa}?text=${encodeURIComponent(startText)}`;
    const qrDataUrl = await QRCode.toDataURL(whatsappUrl, {
      width: 320,
      margin: 2,
    });

    return NextResponse.json({
      pharmacyName: tenant.name,
      whatsappNumber: tenant.whatsapp_number,
      startText,
      whatsappUrl,
      qrDataUrl,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to generate QR" }, { status: 500 });
  }
}
