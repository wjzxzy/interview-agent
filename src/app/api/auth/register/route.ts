// POST /api/auth/register：注册并自动登录（下发 HttpOnly 会话 Cookie）

import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { registerUser, createSession, isSecureRequest, sessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!hasDatabase) {
    return NextResponse.json(
      { status: "error", message: "当前是本地模式，不需要注册登录" },
      { status: 400 }
    );
  }

  let body: { username?: string; password?: string };
  try {
    body = (await request.json()) as { username?: string; password?: string };
  } catch {
    return NextResponse.json({ status: "error", message: "请求体不是合法的 JSON" }, { status: 400 });
  }

  try {
    const result = await registerUser(body.username ?? "", body.password ?? "");
    if (!result.ok) {
      return NextResponse.json({ status: "error", message: result.error }, { status: 400 });
    }

    const session = await createSession(result.user.id);
    const res = NextResponse.json({ status: "ok", user: result.user });
    res.headers.set(
      "Set-Cookie",
      sessionCookie(session.token, session.maxAge, isSecureRequest(request))
    );
    return res;
  } catch (err) {
    console.error("[/api/auth/register] 注册失败:", err);
    return NextResponse.json({ status: "error", message: "注册失败，请稍后重试" }, { status: 500 });
  }
}
