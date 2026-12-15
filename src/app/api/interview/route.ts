// S6.3 后端接口（SSE 流式）：POST /api/interview
// 和 S6.1 相比，返回的不再是一个 JSON，而是一条"事件流"：
//   每跑完一个图节点就推一条 { type: "trace", node, label, detail, ... }（执行轨迹）
//   整轮结束时推一条 { type: "result", data: {...} }（和之前 JSON 结构一样的问题/报告）
//   出错时推 { type: "error", message }（参数校验类错误仍返回普通 JSON + 对应 HTTP 状态码）
//
// 请求体两种：
//   { "action": "start",  "level": "实习" | "校招", "jd"?: "可选岗位描述" }
//   { "action": "answer", "threadId": "开始面试时返回的编号", "answer": "你的回答" }

import { NextResponse } from "next/server";
import { Command } from "@langchain/langgraph";
import { initialInterviewState, type InterviewStateType } from "@/lib/state";
import {
  DEFAULT_JD,
  getInterviewGraph,
  getInterruptPayload,
  type InterruptPayload,
} from "@/lib/runtime";
import { memoryPreview } from "@/lib/memory";
import { hasDatabase } from "@/lib/db";
import { LOCAL_USER_ID, getRequestUser } from "@/lib/auth";
import { registerInterviewThread, touchInterviewThread } from "@/lib/cleanup";

// 用 Node.js 运行时（不是 Edge）：需要 MemorySaver / pg / PostgresSaver
export const runtime = "nodejs";
// 一场面试的一轮可能包含"评分 + 生成下一题/报告"两次模型调用，给足超时上限（秒）
export const maxDuration = 60;

type StartBody = { action: "start"; level?: string; jd?: string };
type AnswerBody = { action: "answer"; threadId: string; answer: string };

// 节点英文名 → 给人看的中文标签（执行轨迹面板显示用）
const NODE_LABELS: Record<string, string> = {
  loadMemory: "读取历史记忆",
  analyzeJd: "岗位分析",
  retrieveBank: "题库检索（RAG）",
  askQuestion: "面试官出题",
  humanAnswer: "记录回答",
  scoreAnswer: "评分官打分",
  writeReport: "生成评估报告",
};

// SSE 响应头：告诉浏览器这是一条事件流，别缓存、别缓冲
const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

type SendFn = (event: Record<string, unknown>) => void;

// 把一个节点的更新结果包装成"执行轨迹"事件
function traceEvent(node: string, update: unknown): Record<string, unknown> {
  const u = (update ?? {}) as Record<string, unknown>;
  const base = { type: "trace", node, label: NODE_LABELS[node] ?? node };

  switch (node) {
    case "loadMemory": {
      const past = (u.pastWeaknesses as string[] | undefined) ?? [];
      return {
        ...base,
        detail: past.length > 0 ? `已加载 ${past.length} 条历史薄弱点，本场重点复测` : "暂无历史薄弱点，本场是首秀",
      };
    }
    case "analyzeJd":
      return { ...base, detail: `考察方向：${String(u.focus ?? "")}` };
    case "retrieveBank": {
      const refs = (u.bankRefs as { id: string; topic: string }[] | undefined) ?? [];
      return {
        ...base,
        detail:
          refs.length > 0
            ? `命中题库：${refs.map((r) => `${r.topic}·${r.id}`).join("、")}`
            : "题库未命中，由面试官直接出题",
      };
    }
    case "askQuestion":
      return { ...base, round: u.round, detail: `第 ${String(u.round ?? "?")} 题已生成` };
    case "humanAnswer":
      return { ...base, detail: "收到你的回答" };
    case "scoreAnswer": {
      const ev = u.evaluation as { score?: number } | undefined;
      return { ...base, score: ev?.score, detail: ev ? "已给出亮点、薄弱点与追问建议" : "已完成评分" };
    }
    case "writeReport":
      return { ...base, detail: "评估报告已生成" };
    default:
      return base;
  }
}

// 把"一段会持续推送事件的异步逻辑"包装成 SSE 响应
function sseResponse(run: (send: SendFn) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send: SendFn = (event) => {
        // SSE 的格式：每条事件以 "data: " 开头，以空行（\n\n）结尾
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // 浏览器已断开连接时 enqueue 会报错，忽略即可
        }
      };
      try {
        await run(send);
      } catch (err) {
        console.error("[/api/interview] 流式处理失败:", err);
        send({ type: "error", message: err instanceof Error ? err.message : "未知错误" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

// 用 graph.stream(..., { streamMode: "updates" }) 逐步执行图：
// 每跑完一个节点就产出一块 { 节点名: 该节点返回的更新 }；遇到 interrupt 会产出一块 { __interrupt__: [...] } 并结束本次流
async function runGraphStream(
  graph: Awaited<ReturnType<typeof getInterviewGraph>>,
  input: unknown,
  config: { configurable: { thread_id: string } },
  send: SendFn
): Promise<InterruptPayload | undefined> {
  let interruptPayload: InterruptPayload | undefined;
  const stream = await graph.stream(input as never, { ...config, streamMode: "updates" });
  for await (const chunk of stream) {
    const rec = chunk as Record<string, unknown>;
    if (Array.isArray(rec.__interrupt__)) {
      interruptPayload = getInterruptPayload(rec);
      continue;
    }
    for (const [node, update] of Object.entries(rec)) {
      send(traceEvent(node, update));
      // 评分官一打完分就立刻把评分卡推给前端，不等下一题生成完（明显降低感知等待时间）
      if (node === "scoreAnswer") {
        const ev = (update as { evaluation?: unknown } | undefined)?.evaluation;
        if (ev) send({ type: "evaluation", evaluation: ev });
      }
    }
  }
  return interruptPayload;
}

// GET /api/interview：开场表单用，返回当前登录用户的历史面试记忆小结（面过几场、本次要重点复测的薄弱点）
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
    return NextResponse.json(await memoryPreview(userId));
  } catch (err) {
    console.error("[/api/interview GET] 读取记忆失败:", err);
    return NextResponse.json({ status: "error", message: "读取历史记忆失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: StartBody | AnswerBody;
  try {
    body = (await request.json()) as StartBody | AnswerBody;
  } catch {
    return NextResponse.json(
      { status: "error", message: "请求体不是合法的 JSON" },
      { status: 400 }
    );
  }

  try {
    // 0. 登录校验：数据库模式必须登录；本地无数据库模式固定单用户 "local"
    let userId = LOCAL_USER_ID;
    if (hasDatabase) {
      const user = await getRequestUser(request);
      if (!user) {
        return NextResponse.json({ status: "error", message: "请先登录" }, { status: 401 });
      }
      userId = String(user.id);
    }

    // 取图单例（异步：首次调用要连 Postgres 并建表；本地模式直接返回 MemorySaver 图）
    const graph = await getInterviewGraph();

    // ---------- 开始一场面试 ----------
    if (body.action === "start") {
      const threadId = crypto.randomUUID(); // 生成一个唯一编号，当作这场面试的存档编号
      const level = body.level === "校招" ? "校招" : "实习";
      const jd = body.jd?.trim() ? body.jd.trim() : DEFAULT_JD;
      const config = { configurable: { thread_id: threadId } };

      // 登记会话归属和创建时间（清理任务按此表判断哪些会话过期）
      await registerInterviewThread(threadId, userId);

      return sseResponse(async (send) => {
        const payload = await runGraphStream(
          graph,
          { ...initialInterviewState, jd, level, userId },
          config,
          send
        );
        const state = (await graph.getState(config)).values as InterviewStateType;

        send({
          type: "result",
          data: {
            status: "question",
            threadId,
            level,
            focus: state.focus,
            round: payload?.round ?? 0,
            question: payload?.question ?? "",
            evaluation: null,
            bankRefs: state.bankRefs,
          },
        });
      });
    }

    // ---------- 回答一轮问题 ----------
    if (body.action === "answer") {
      const threadId = body.threadId?.trim();
      const answer = body.answer?.trim();
      if (!threadId || !answer) {
        return NextResponse.json(
          { status: "error", message: "缺少 threadId 或 answer" },
          { status: 400 }
        );
      }

      const config = { configurable: { thread_id: threadId } };

      // 先查存档：没有这场面试（threadId 写错或服务重启过）就直接报错，不能凭空恢复
      const snapshot = await graph.getState(config);
      const saved = snapshot.values as Partial<InterviewStateType> | undefined;
      if (!saved?.jd) {
        return NextResponse.json(
          {
            status: "error",
            message: "找不到这场面试，threadId 可能不对，或服务已重启（存档在内存里已清空）",
          },
          { status: 404 }
        );
      }
      if (saved.report) {
        return NextResponse.json(
          { status: "error", message: "这场面试已经结束，请重新开始一场" },
          { status: 409 }
        );
      }

      // 多用户隔离：只允许本人恢复自己的会话，不能凭猜到的 threadId 访问别人的面试
      if (saved.userId && saved.userId !== userId) {
        return NextResponse.json(
          {
            status: "error",
            message: "找不到这场面试，threadId 可能不对，或服务已重启（存档在内存里已清空）",
          },
          { status: 404 }
        );
      }

      // 更新会话的"最近活动时间"（清理任务据此判断是否过期）
      await touchInterviewThread(threadId);

      return sseResponse(async (send) => {
        // 用 Command 把回答送回暂停处，同一个 thread_id 继续跑
        const payload = await runGraphStream(
          graph,
          new Command({ resume: answer }),
          config,
          send
        );
        const state = (await graph.getState(config)).values as InterviewStateType;

        if (payload) {
          // 还没完：评分后又提出了下一轮问题并再次暂停
          send({
            type: "result",
            data: {
              status: "question",
              threadId,
              level: state.level,
              focus: state.focus,
              round: payload.round,
              question: payload.question,
              evaluation: state.evaluation,
              bankRefs: state.bankRefs,
            },
          });
        } else {
          // 不再暂停：说明走到 writeReport 了，面试结束
          send({
            type: "result",
            data: {
              status: "report",
              threadId,
              level: state.level,
              focus: state.focus,
              round: state.round,
              report: state.report,
              history: state.history,
              evaluation: state.evaluation,
            },
          });
        }
      });
    }

    return NextResponse.json(
      { status: "error", message: "未知的 action，只支持 start / answer" },
      { status: 400 }
    );
  } catch (err) {
    console.error("[/api/interview] 处理失败:", err);
    return NextResponse.json(
      { status: "error", message: err instanceof Error ? err.message : "未知错误" },
      { status: 500 }
    );
  }
}
