// GET /api/history：当前用户的面试记录列表（摘要），按时间倒序。数据库模式下需要登录。

import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { LOCAL_USER_ID, getRequestUser } from "@/lib/auth";
import { listHistory } from "@/lib/memory";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    let userId = LOCAL_USER_ID;
    if (hasDatabase) {
      const user = await getRequestUser(request);
      if (!user) {
        return NextResponse.json({ status: "error", message: "请先登录" }, { status: 401 });
      }
      userId = String(user.id);
    }
    const sessions = await listHistory(userId);
    return NextResponse.json({ authEnabled: hasDatabase, sessions });
  } catch (err) {
    console.error("[/api/history GET] 读取面试记录失败:", err);
    return NextResponse.json(
      { status: "error", message: "读取面试记录失败，请稍后重试" },
      { status: 500 }
    );
  }
}
