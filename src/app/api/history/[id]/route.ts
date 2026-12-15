// GET /api/history/[id]：某一场面试的完整记录（报告 + 每轮问答与评分）。
// 查询条件同时带 id 和 user_id，别人的记录一律返回 404。

import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { LOCAL_USER_ID, getRequestUser } from "@/lib/auth";
import { getHistorySession } from "@/lib/memory";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    let userId = LOCAL_USER_ID;
    if (hasDatabase) {
      const user = await getRequestUser(request);
      if (!user) {
        return NextResponse.json({ status: "error", message: "请先登录" }, { status: 401 });
      }
      userId = String(user.id);
    }

    const { id } = await context.params;
    const session = await getHistorySession(userId, id);
    if (!session) {
      return NextResponse.json(
        { status: "error", message: "找不到这场面试记录" },
        { status: 404 }
      );
    }
    return NextResponse.json({ session });
  } catch (err) {
    console.error("[/api/history/[id] GET] 读取面试详情失败:", err);
    return NextResponse.json(
      { status: "error", message: "读取面试详情失败，请稍后重试" },
      { status: 500 }
    );
  }
}
