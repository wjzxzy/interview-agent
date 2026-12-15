// GET /api/auth/me：返回当前登录状态。authEnabled=false 表示本地模式（无数据库），不需要登录。

import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { getRequestUser } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const user = hasDatabase ? await getRequestUser(request) : null;
    return NextResponse.json({ authEnabled: hasDatabase, user });
  } catch (err) {
    console.error("[/api/auth/me] 查询登录态失败:", err);
    return NextResponse.json({ authEnabled: hasDatabase, user: null });
  }
}
