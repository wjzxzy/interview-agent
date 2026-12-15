// POST /api/auth/logout：撤销服务端会话并清除 Cookie

import { NextResponse } from "next/server";
import { parseSessionToken, revokeSession, isSecureRequest, clearSessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const token = parseSessionToken(request);
  if (token) {
    try {
      await revokeSession(token);
    } catch (err) {
      console.error("[/api/auth/logout] 撤销会话失败:", err);
    }
  }

  const res = NextResponse.json({ status: "ok" });
  res.headers.set("Set-Cookie", clearSessionCookie(isSecureRequest(request)));
  return res;
}
