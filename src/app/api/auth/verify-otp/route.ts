import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SESSION_COOKIE_NAME, verifyOtp } from "@/lib/auth";

const BodySchema = z.object({
  mobile: z.string().min(8).max(20),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  try {
    const body = BodySchema.parse(await req.json());
    const { user, token } = await verifyOtp(body.mobile, body.code);
    const res = NextResponse.json({ user });
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24,
    });
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid OTP";
    return NextResponse.json({ error: message }, { status: 401 });
  }
}
