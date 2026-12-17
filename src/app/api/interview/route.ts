// S6.3 后端接口（SSE 流式）：POST /api/interview
// 和 S6.1 相比，返回的不再是一个 JSON，而是一条"事件流"：
//   每跑完一个图节点就推一条 { type: "trace", node, label, detail, ... }（执行轨迹）
//   整轮结束时推一条 { type: "result", data: {...} }（和之前 JSON 结构一样的问题/报告）
//   出错时推 { type: "error", message }（参数校验类错误仍返回普通 JSON + 对应 HTTP 状态码）
//
// 请求体三种：
//   { "action": "start",  "level": "实习" | "校招", "jd"?: "可选岗位描述" }
//   { "action": "answer", "threadId": "开始面试时返回的编号", "answer": "你的回答", "round": 1 }
//   { "action": "resume", "threadId": "存档编号" }

import { NextResponse } from "next/server";
import { Command } from "@langchain/langgraph";
import { initialInterviewState, type InterviewStateType } from "@/lib/state";
import {
  DEFAULT_JD,
  getInterviewGraph,
  getInterruptPayload,
  type InterruptPayload,
} from "@/lib/runtime";
import { getHistorySession, memoryPreview } from "@/lib/memory";
import { hasDatabase } from "@/lib/db";
import { LOCAL_USER_ID, getRequestUser } from "@/lib/auth";
import { registerInterviewThread, touchInterviewThread } from "@/lib/cleanup";

// 用 Node.js 运行时（不是 Edge）：需要 MemorySaver / pg / PostgresSaver
export const runtime = "nodejs";
// 一场面试的一轮可能包含"评分 + 生成下一题/报告"两次模型调用，给足超时上限（秒）
export const maxDuration = 60;

type StartBody = { action: "start"; retry?: { threadId?: string; historyId?: string; round: number }; level?: string; jd?: string; mode?: InterviewStateType["mode"] };

function questionProgress(state: InterviewStateType) {
  return state.mode === "comprehensive"
    ? { topics: state.topics, index: state.topicIndex, followUp: state.followUp }
    : null;
}
type AnswerBody = { action: "answer"; threadId: string; answer: string; round?: number };
type ResumeBody = { action: "resume"; threadId: string };
const running = new Set<string>();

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
      return { ...base, detail: u.reportSaved === false ? "报告已生成，历史保存失败" : "评估报告已生成" };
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
        console.error("[/api/interview] 流式处理失败", err instanceof Error ? err.name : "Error");
        send({ type: "error", message: "本次处理未完成，请稍后重试。" });
      } finally {
        try { controller.close(); } catch { /* 客户端已关闭连接 */ }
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
  let body: StartBody | AnswerBody | ResumeBody;
  try {
    body = (await request.json()) as StartBody | AnswerBody | ResumeBody;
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

    if (!body || typeof body !== "object" || (body.action === "start" &&
      (body.jd !== undefined && typeof body.jd !== "string"))) {
      return NextResponse.json({ status: "error", message: "请求格式错误" }, { status: 400 });
    }

    // 取图单例（异步：首次调用要连 Postgres 并建表；本地模式直接返回 MemorySaver 图）
    const graph = await getInterviewGraph();

    // ---------- 开始一场面试 ----------
    if (body.action === "start") {
      const mode = body.mode === undefined ? "practice" : body.mode;
      if (mode !== "practice" && mode !== "comprehensive") {
        return NextResponse.json({ status: "error", message: "未知面试模式" }, { status: 400 });
      }
      const threadId = crypto.randomUUID(); // 生成一个唯一编号，当作这场面试的存档编号
      let level = body.level === "校招" ? "校招" : "实习";
      let jd = body.jd?.trim() || DEFAULT_JD;
      let retry: InterviewStateType["retry"] = null;
      if (body.retry !== undefined) {
        const source = body.retry;
        if (!source || mode !== "practice" || !Number.isInteger(source.round) || source.round < 1) {
          return NextResponse.json({ status: "error", message: "重练参数错误" }, { status: 400 });
        }
        // 原题与分数从本人已结束的面试读取，客户端只传编号。
        let record = null;
        if (typeof source.historyId === "string" && /^\d+$/.test(source.historyId)) {
          record = await getHistorySession(userId, source.historyId);
        } else if (typeof source.threadId === "string" && source.threadId) {
          const previous = (await graph.getState({ configurable: { thread_id: source.threadId } })).values as InterviewStateType;
          if (previous?.userId === userId && previous.report) record = previous;
        }
        const item = record?.rounds?.find(r => r.round === source.round);
        if (!record || !item?.question || !Number.isFinite(item.evaluation?.score)) {
          return NextResponse.json({ status: "error", message: "未找到可重练的题目，请重新选择" }, { status: 404 });
        }
        level = record.level === "校招" ? "校招" : "实习";
        jd = item.topic || record.focus || "专项训练";
        retry = { question: item.question, previousScore: item.evaluation.score };
      }
      const config = { configurable: { thread_id: threadId } };

      // 登记会话归属和创建时间（清理任务按此表判断哪些会话过期）
      await registerInterviewThread(threadId, userId);

      return sseResponse(async (send) => {
        const payload = await runGraphStream(
          graph,
          { ...initialInterviewState, jd, level, mode, userId, retry, focus: retry ? jd : "" },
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
            mode,
            round: payload?.round ?? 0,
            question: payload?.question ?? "",
            evaluation: null,
            progress: questionProgress(state),
            bankRefs: state.bankRefs,
          },
        });
      });
    }

    if (body.action === "answer" || body.action === "resume") {
      const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
      const answer = body.action === "answer" && typeof body.answer === "string" ? body.answer.trim() : "";
      if (!threadId || (body.action === "answer" && !answer)) {
        return NextResponse.json({ status: "error", message: "缺少面试编号或回答" }, { status: 400 });
      }

      // 在读取检查点之前占用本进程中的会话，直到流式任务真正结束（包括浏览器断开后）。
      if (running.has(threadId)) {
        return NextResponse.json({ status: "error", message: "上次请求仍在处理，请稍后恢复进度" }, { status: 409 });
      }
      running.add(threadId);
      let streaming = false;
      try {
        const config = { configurable: { thread_id: threadId } };
        const snapshot = await graph.getState(config);
        const saved = snapshot.values as InterviewStateType;
        if (!saved?.jd || saved.userId !== userId) {
          return NextResponse.json({ status: "error", message: "存档不存在或已过期，请重新开始面试" }, { status: 404 });
        }
        const waiting = snapshot.next.includes("humanAnswer");
        if (body.action === "answer" && (!waiting || (body.round !== undefined && body.round !== saved.round))) {
          return NextResponse.json({ status: "error", message: "面试进度已变化，请先恢复进度" }, { status: 409 });
        }

        await touchInterviewThread(threadId);
        const response = sseResponse(async (send) => {
          try {
            let state = saved;
            if (body.action === "answer" || (!waiting && snapshot.next.length > 0)) {
              // null 只重跑未完成的节点，不会把旧回答发送给下一题。
              const input = body.action === "answer" ? new Command({ resume: answer }) : null;
              await runGraphStream(graph, input, config, send);
              state = (await graph.getState(config)).values as InterviewStateType;
            }
            const common = {
              threadId, level: state.level, mode: state.mode, focus: state.focus,
              round: state.round, evaluation: state.evaluation,
            };
            if (state.report) {
              send({ type: "result", data: {
                ...common, status: "report", report: state.report, reportSaved: state.reportSaved, history: state.history, rounds: state.rounds,
              } });
            } else if (state.question) {
              send({ type: "result", data: {
                ...common, status: "question", question: state.question,
                bankRefs: state.bankRefs, progress: questionProgress(state),
                ...(body.action === "resume" ? { rounds: state.rounds } : {}),
              } });
            } else {
              throw new Error("暂时无法恢复面试，请稍后重试");
            }
          } finally {
            running.delete(threadId);
          }
        });
        streaming = true;
        return response;
      } finally {
        if (!streaming) running.delete(threadId);
      }
    }

    return NextResponse.json(
      { status: "error", message: "未知的 action，只支持 start / answer / resume" },
      { status: 400 }
    );
  } catch (err) {
    console.error("[/api/interview] 处理失败", err instanceof Error ? err.name : "Error");
    return NextResponse.json(
      { status: "error", message: "暂时无法读取面试进度，请稍后重试。" },
      { status: 500 }
    );
  }
}
