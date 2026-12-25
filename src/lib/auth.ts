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
  const secret =
    process.env.JWT_SECRET ||
    "change-me-in-production-min-32-chars-pillloop-dev";
  return new TextEncoder().encode(secret);
}

export function normalizeMobile(input: string): string {
  const cleaned = input.replace(/[^\d+]/g, "");
  if (cleaned.startsWith("+")) return cleaned;
  if (cleaned.length === 10) return `+91${cleaned}`;
  return `+${cleaned}`;
}

export function hashOtp(mobile: string, code: string): string {
  return crypto
    .createHash("sha256")
    .update(`${mobile}:${code}:${process.env.JWT_SECRET || "pillloop"}`)
    .digest("hex");
}

export async function requestOtp(rawMobile: string): Promise<{
  sent: boolean;
  expiresInSeconds: number;
  demoOtp?: string;
}> {
  const mobile = normalizeMobile(rawMobile);
  const ttlSeconds = Number(process.env.OTP_TTL_SECONDS || 300);

  // Verify user exists
  const user = await withAuthLookup(async (client) => {
    const res = await client.query(
      "SELECT id, tenant_id, mobile, name, role, is_active FROM users WHERE mobile = $1 LIMIT 1",
      [mobile]
    );
    return res.rows[0] || null;
  });

  if (!user || !user.is_active) {
    throw new Error("Mobile number not registered with any pharmacy");
  }

  // Generate 6-digit OTP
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

  const isDemoMode = process.env.OTP_DEMO_MODE === "true" || process.env.NODE_ENV !== "production";
  return {
    sent: true,
    expiresInSeconds: ttlSeconds,
    ...(isDemoMode ? { demoOtp: code } : {}),
  };
}

export async function verifyOtp(
  rawMobile: string,
  code: string
): Promise<{ user: SessionUser; token: string }> {
  const mobile = normalizeMobile(rawMobile);
  const expectedHash = hashOtp(mobile, code.trim());

  const sessionUser = await withPlatformAdmin(async (client) => {
    const otpRes = await client.query(
      `SELECT id, code_hash, expires_at, consumed_at, attempts
       FROM otp_codes
       WHERE mobile = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [mobile]
    );
    const otpRow = otpRes.rows[0];
    if (!otpRow) {
      throw new Error("No OTP requested for this number");
    }
    if (otpRow.consumed_at) {
      throw new Error("OTP already used");
    }
    if (new Date(otpRow.expires_at).getTime() < Date.now()) {
      throw new Error("OTP expired");
    }
    if (otpRow.attempts >= 5) {
      throw new Error("Too many failed OTP attempts");
    }
    if (otpRow.code_hash !== expectedHash) {
      await client.query(
        "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1",
        [otpRow.id]
      );
      throw new Error("Invalid OTP");
    }

    await client.query("UPDATE otp_codes SET consumed_at = NOW() WHERE id = $1", [
      otpRow.id,
    ]);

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
    if (!u) {
      throw new Error("User not found");
    }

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
      id: u.id,
      tenantId: u.tenant_id,
      mobile: u.mobile,
      name: u.name,
      role: u.role as UserRole,
      tenantName: u.tenant_name || "PillLoop Platform",
      tenantCurrency: u.tenant_currency || "INR",
      tenantTimezone: u.tenant_timezone || "Asia/Kolkata",
    };
  });

  const token = await signSessionToken(sessionUser);
  return { user: sessionUser, token };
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
