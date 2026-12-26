import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { withAuthLookup, withPlatformAdmin } from "./db";
import { recordAuditEvent } from "./audit";

export type UserRole = "owner" | "staff" | "read_only" | "platform_admin";

export interface SessionUser {
  id: string;
  tenantId: string | null;
  mobile: string;
  name: string;
  role: UserRole;
  tenantName?: string;
  tenantCurrency?: string;
  tenantTimezone?: string;
}

export const SESSION_COOKIE_NAME = "pillloop_session";

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("JWT_SECRET must be set (min 32 chars) in production");
    }
    return new TextEncoder().encode(
      "dev-only-pillloop-secret-do-not-use-in-production"
    );
  }
  return new TextEncoder().encode(secret);
}

export function normalizeMobile(input: string, defaultCountryCode = "IN"): string {
  const cleaned = input.replace(/[^\d+]/g, "");
  if (cleaned.startsWith("+")) return cleaned;
  if (defaultCountryCode === "CA" || defaultCountryCode === "US") {
    return cleaned.length === 10 ? `+1${cleaned}` : `+${cleaned}`;
  }
  if (defaultCountryCode === "AE") {
    const trimmed = cleaned.startsWith("0") ? cleaned.slice(1) : cleaned;
    return trimmed.startsWith("971") ? `+${trimmed}` : `+971${trimmed}`;
  }
  if (cleaned.length === 10) return `+91${cleaned}`;
  return `+${cleaned}`;
}

export function hashOtp(mobile: string, code: string): string {
  const secret = process.env.JWT_SECRET || "dev-only-pillloop-secret";
  return crypto
    .createHash("sha256")
    .update(`${mobile}:${code}:${secret}`)
    .digest("hex");
}

export async function requestOtp(rawMobile: string): Promise<{
  sent: boolean;
  expiresInSeconds: number;
  demoOtp?: string;
}> {
  const mobile = normalizeMobile(rawMobile);
  const ttlSeconds = Number(process.env.OTP_TTL_SECONDS || 300);

  if (process.env.NODE_ENV === "production" && !process.env.OTP_WEBHOOK_URL) {
    throw new Error("OTP delivery provider (OTP_WEBHOOK_URL) is not configured");
  }

  // Verify user exists without leaking registration status to unauthenticated callers
  const user = await withAuthLookup(async (client) => {
    const res = await client.query(
      "SELECT id, tenant_id, mobile, name, role, is_active FROM users WHERE mobile = $1 LIMIT 1",
      [mobile]
    );
    return res.rows[0] || null;
  });

  if (!user || !user.is_active) {
    // Uniform response prevents mobile enumeration
    return { sent: true, expiresInSeconds: ttlSeconds };
  }

  // Throttle: max 5 OTP requests per mobile in 10 minutes
  const recentCount = await withPlatformAdmin(async (client) => {
    const res = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM otp_codes
       WHERE mobile = $1 AND created_at > NOW() - INTERVAL '10 minutes'`,
      [mobile]
    );
    return res.rows[0].cnt as number;
  });

  if (recentCount >= 5) {
    throw new Error("Too many OTP requests. Please wait a few minutes.");
  }

  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = hashOtp(mobile, code);

  await withPlatformAdmin(async (client) => {
    await client.query(
      `INSERT INTO otp_codes (mobile, code_hash, expires_at)
       VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval)`,
      [mobile, codeHash, String(ttlSeconds)]
    );
    await recordAuditEvent(client, {
      tenantId: user.tenant_id,
      actorUserId: user.id,
      action: "auth.otp_requested",
      entityType: "user",
      entityId: user.id,
      details: { mobile },
    });
  });

  if (process.env.OTP_WEBHOOK_URL) {
    await fetch(process.env.OTP_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile, code, expiresInSeconds: ttlSeconds }),
    });
  }

  // Never expose demoOtp in production even if OTP_DEMO_MODE is accidentally set
  const allowDemoOtp =
    process.env.NODE_ENV !== "production" && process.env.OTP_DEMO_MODE === "true";

  return {
    sent: true,
    expiresInSeconds: ttlSeconds,
    ...(allowDemoOtp ? { demoOtp: code } : {}),
  };
}

export async function verifyOtp(
  rawMobile: string,
  code: string
): Promise<{ user: SessionUser; token: string }> {
  const mobile = normalizeMobile(rawMobile);
  const expectedHash = hashOtp(mobile, code.trim());

  const otpCheck = await withPlatformAdmin(async (client) => {
    const otpRes = await client.query(
      `SELECT id, code_hash, expires_at, consumed_at, attempts
       FROM otp_codes
       WHERE mobile = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [mobile]
    );
    const otpRow = otpRes.rows[0];
    if (!otpRow) return { error: "No OTP requested for this number" };
    if (otpRow.consumed_at) return { error: "OTP already used" };
    if (new Date(otpRow.expires_at).getTime() < Date.now()) {
      return { error: "OTP expired" };
    }
    if (otpRow.attempts >= 5) return { error: "Too many failed OTP attempts" };

    if (otpRow.code_hash !== expectedHash) {
      // Commit the incremented attempt counter before throwing
      await client.query(
        "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1",
        [otpRow.id]
      );
      return { error: "Invalid OTP" };
    }

    // Atomic single-use consumption prevents concurrent replay
    const consumed = await client.query(
      `UPDATE otp_codes SET consumed_at = NOW()
       WHERE id = $1 AND consumed_at IS NULL
       RETURNING id`,
      [otpRow.id]
    );
    if (consumed.rowCount === 0) {
      return { error: "OTP already used" };
    }

    const userRes = await client.query(
      `SELECT u.id, u.tenant_id, u.mobile, u.name, u.role,
              t.name AS tenant_name, t.currency AS tenant_currency, t.timezone AS tenant_timezone
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
       WHERE u.mobile = $1 AND u.is_active = TRUE
       LIMIT 1`,
      [mobile]
    );
    const u = userRes.rows[0];
    if (!u) return { error: "User not found" };

    await client.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [
      u.id,
    ]);
    await recordAuditEvent(client, {
      tenantId: u.tenant_id,
      actorUserId: u.id,
      action: "auth.otp_verified",
      entityType: "user",
      entityId: u.id,
      details: { role: u.role },
    });

    return {
      user: {
        id: u.id,
        tenantId: u.tenant_id,
        mobile: u.mobile,
        name: u.name,
        role: u.role as UserRole,
        tenantName: u.tenant_name || "Pill Reminder Platform",
        tenantCurrency: u.tenant_currency || "INR",
        tenantTimezone: u.tenant_timezone || "Asia/Kolkata",
      },
    };
  });

  if ("error" in otpCheck) {
    throw new Error(otpCheck.error);
  }

  const token = await signSessionToken(otpCheck.user);
  return { user: otpCheck.user, token };
}

export async function signSessionToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    sub: user.id,
    tenantId: user.tenantId,
    mobile: user.mobile,
    name: user.name,
    role: user.role,
    tenantName: user.tenantName,
    tenantCurrency: user.tenantCurrency,
    tenantTimezone: user.tenantTimezone,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(getJwtSecret());
}

export async function verifySessionToken(
  token: string
): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    return {
      id: String(payload.sub),
      tenantId: payload.tenantId ? String(payload.tenantId) : null,
      mobile: String(payload.mobile),
      name: String(payload.name),
      role: payload.role as UserRole,
      tenantName: payload.tenantName ? String(payload.tenantName) : undefined,
      tenantCurrency: payload.tenantCurrency
        ? String(payload.tenantCurrency)
        : undefined,
      tenantTimezone: payload.tenantTimezone
        ? String(payload.tenantTimezone)
        : undefined,
    };
  } catch {
    return null;
  }
}

export async function getSessionFromRequest(
  req?: NextRequest
): Promise<SessionUser | null> {
  if (req) {
    const authHeader = req.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      return verifySessionToken(authHeader.slice(7));
    }
    const cookieVal = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (cookieVal) return verifySessionToken(cookieVal);
  }
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!token) return null;
    return verifySessionToken(token);
  } catch {
    return null;
  }
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

export async function requireAuth(
  req: NextRequest,
  allowedRoles?: UserRole[]
): Promise<SessionUser> {
  const user = await getSessionFromRequest(req);
  if (!user) {
    throw new AuthError("Authentication required", 401);
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    throw new AuthError(
      `Forbidden: role '${user.role}' cannot perform this action`,
      403
    );
  }
  return user;
}

export function requireTenantId(user: SessionUser): string {
  if (!user.tenantId) {
    throw new AuthError("Tenant context required for this endpoint", 400);
  }
  return user.tenantId;
}
