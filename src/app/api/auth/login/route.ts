// POST /api/auth/login：校验用户名密码，成功后下发 HttpOnly 会话 Cookie

import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { verifyLogin, createSession, isSecureRequest, sessionCookie } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!hasDatabase) {
    return NextResponse.json(
      { status: "error", message: "当前是本地模式，不需要登录" },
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
    const user = await verifyLogin(body.username ?? "", body.password ?? "");
    if (!user) {
      return NextResponse.json({ status: "error", message: "用户名或密码错误" }, { status: 401 });
    }

    const session = await createSession(user.id);
    const res = NextResponse.json({ status: "ok", user });
    res.headers.set(
      "Set-Cookie",
      sessionCookie(session.token, session.maxAge, isSecureRequest(request))
    );
    return res;
  } catch (err) {
    console.error("[/api/auth/login] 登录失败:", err);
    return NextResponse.json({ status: "error", message: "登录失败，请稍后重试" }, { status: 500 });
  }
}
