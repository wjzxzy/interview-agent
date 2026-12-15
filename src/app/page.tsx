// S6.3 聊天页面：开场选级别 → 聊天式面试（面试官提问 / 我回答 / 评分卡）→ 评估报告。
// 和 S6.2 相比：接口换成 SSE 事件流，每跑完一个图节点就收到一条轨迹事件，右侧多了"执行轨迹"面板。
// 开头 "use client" 表示这是客户端组件：在浏览器里运行，可以使用 useState、点击事件等交互能力。
// 注意：这里只 import type（类型），不会把后端依赖（zod、langgraph）打进浏览器包。

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown"; // 把模型输出的 Markdown 渲染成标题/列表/表格
import remarkGfm from "remark-gfm"; // 支持 GFM 扩展语法（表格、删除线等）
import type { BankRef, Evaluation } from "@/lib/state";

// ---------- 类型：和后端接口返回的事件 / JSON 对应 ----------
type Phase = "setup" | "interview" | "report";

type ChatMessage =
  | { id: number; kind: "interviewer"; text: string; refs?: BankRef[] }
  | { id: number; kind: "candidate"; text: string }
  | { id: number; kind: "evaluation"; evaluation: Evaluation };

interface QuestionData {
  status: "question";
  threadId: string;
  level: string;
  focus: string;
  round: number;
  question: string;
  evaluation: Evaluation | null;
  bankRefs: BankRef[]; // S7.1：本题参考的题库题目
}

interface ReportData {
  status: "report";
  threadId: string;
  level: string;
  focus: string;
  round: number;
  report: string;
  history: string;
  evaluation: Evaluation | null;
}

interface ErrorData {
  status: "error";
  message: string;
}

// SSE 事件流里会出现的三类事件
type TraceEvent = {
  type: "trace";
  node: string;
  label: string;
  detail?: string;
  score?: number;
  round?: number;
};
type ResultEvent = { type: "result"; data: QuestionData | ReportData };
type StreamErrorEvent = { type: "error"; message: string };
type StreamEvent = TraceEvent | ResultEvent | StreamErrorEvent;

// 轨迹面板里一条记录
type TraceItem = { id: number; node: string; label: string; detail?: string; score?: number };

const PASS_SCORE = 7; // 过关分数线（只用于显示"过关/未过关"标签）

// ---------- 调接口：读 SSE 事件流 ----------
// 服务端按 SSE 格式一段段写回来（"data: {...}\n\n"），这里用 reader 一点点读，攒够一整段就解析一条事件
async function streamInterview(
  body: Record<string, unknown>,
  onTrace: (event: TraceEvent) => void
): Promise<QuestionData | ReportData> {
  const res = await fetch("/api/interview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const contentType = res.headers.get("content-type") ?? "";

  // 参数校验类错误（400/404/409）后端返回的是普通 JSON，不是事件流
  if (!contentType.includes("text/event-stream") || !res.body) {
    let message = "请求失败";
    try {
      const data = (await res.json()) as ErrorData;
      if (data.message) message = data.message;
    } catch {
      message = `请求失败（HTTP ${res.status}）`;
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = ""; // 没凑成完整一段的残留内容，留到下一次读再拼
  let final: QuestionData | ReportData | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\n\n"); // 空行是 SSE 的事件分隔符
    buffer = blocks.pop() ?? ""; // 最后一段可能不完整，留到下一轮

    for (const block of blocks) {
      const dataLine = block.split("\n").find((line) => line.startsWith("data:"));
      if (!dataLine) continue;

      const event = JSON.parse(dataLine.slice(5).trim()) as StreamEvent;
      if (event.type === "error") throw new Error(event.message);
      if (event.type === "result") {
        final = event.data;
      } else {
        onTrace(event); // 轨迹事件：交给界面实时显示
      }
    }
  }

  if (!final) throw new Error("连接中断，没有收到最终结果");
  return final;
}

// ---------- 评分卡组件：一个只负责展示 evaluation 的小组件 ----------
function EvaluationCard({ evaluation }: { evaluation: Evaluation }) {
  const passed = evaluation.score >= PASS_SCORE;
  return (
    <div className="eval">
      <div className="eval-head">
        <span className={passed ? "score score-pass" : "score score-fail"}>
          {evaluation.score}
          <small>/10</small>
        </span>
        <span className={passed ? "badge badge-pass" : "badge badge-fail"}>
          {passed ? "过关" : "未过关"} · 评分官
        </span>
      </div>

      {evaluation.strengths.length > 0 && (
        <div className="eval-block">
          <span className="eval-label">亮点</span>
          <ul>
            {evaluation.strengths.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="eval-block">
        <span className="eval-label">薄弱点</span>
        <ul>
          {evaluation.weaknesses.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </div>

      <div className="eval-block">
        <span className="eval-label">下一轮追问方向</span>
        <p>{evaluation.followUpHint}</p>
      </div>
    </div>
  );
}

// ---------- 执行轨迹面板：展示后端推来的节点事件 ----------
function TracePanel({ trace, busy }: { trace: TraceItem[]; busy: boolean }) {
  return (
    <aside className="trace-panel card">
      <div className="trace-head">
        <h3>执行轨迹</h3>
        <span className="trace-sub">LangGraph 节点 · 实时推送</span>
      </div>

      {trace.length === 0 && !busy ? (
        <p className="trace-empty">图运行后，这里会实时显示每个节点的执行情况。</p>
      ) : (
        <ol className="trace-list">
          {trace.map((t) => (
            <li key={t.id} className="trace-item">
              <span className="trace-dot" />
              <div>
                <div className="trace-label">
                  {t.label}
                  {typeof t.score === "number" && (
                    <span
                      className={
                        t.score >= PASS_SCORE ? "trace-score trace-score-pass" : "trace-score"
                      }
                    >
                      {t.score} 分
                    </span>
                  )}
                </div>
                {t.detail && <div className="trace-detail">{t.detail}</div>}
              </div>
            </li>
          ))}
          {busy && (
            <li className="trace-item trace-pending">
              <span className="trace-dot trace-dot-pending" />
              <div>
                <div className="trace-label">执行中……</div>
              </div>
            </li>
          )}
        </ol>
      )}
    </aside>
  );
}

// ---------- 页面主组件 ----------
export default function InterviewPage() {
  // 页面状态：用 useState 声明，值变了 React 会自动重新渲染页面
  const [phase, setPhase] = useState<Phase>("setup"); // 当前阶段：开场表单 / 面试中 / 报告
  const [level, setLevel] = useState<"实习" | "校招">("实习");
  const [jd, setJd] = useState("");
  const [threadId, setThreadId] = useState("");
  const [focus, setFocus] = useState("");
  const [round, setRound] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]); // 聊天记录（气泡 + 评分卡）
  const [trace, setTrace] = useState<TraceItem[]>([]); // 执行轨迹（右侧面板）
  const [answer, setAnswer] = useState(""); // 输入框的当前内容
  const [busy, setBusy] = useState(false); // 是否正在等后端返回
  const [error, setError] = useState("");
  const [report, setReport] = useState("");
  const [history, setHistory] = useState("");
  // S7.2：历史面试记忆小结（开场表单显示）
  const [memory, setMemory] = useState<{ sessionCount: number; weaknesses: string[] } | null>(null);
  // S9：登录态。authEnabled=false 表示本地模式（没有数据库），不需要登录
  const [auth, setAuth] = useState<{
    authEnabled: boolean;
    user: { id: number; username: string } | null;
  } | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");

  const idRef = useRef(1); // 给每条消息/轨迹生成唯一 key 的自增编号
  const bottomRef = useRef<HTMLDivElement | null>(null); // 聊天区底部占位，用来自动滚动

  // 每次消息变化或等待时，自动滚到聊天区底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  // 挂载时查一次登录态（GET /api/auth/me）
  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((data: { authEnabled: boolean; user: { id: number; username: string } | null }) => {
        setAuth(data);
      })
      .catch(() => setAuth({ authEnabled: false, user: null }))
      .finally(() => setAuthChecked(true));
  }, []);

  // 回到开场表单且已登录（或本地模式）时，拉一次历史记忆小结（GET /api/interview）
  useEffect(() => {
    if (phase !== "setup" || !auth) return;
    if (auth.authEnabled && !auth.user) return; // 未登录不拉取记忆
    let cancelled = false;
    fetch("/api/interview")
      .then((r) => r.json())
      .then((data: { sessionCount: number; weaknesses: string[] }) => {
        if (!cancelled) setMemory(data);
      })
      .catch(() => {
        if (!cancelled) setMemory(null);
      });
    return () => {
      cancelled = true; // 组件切走时丢弃旧请求的结果
    };
  }, [phase, auth]);

  // 轨迹事件处理：往轨迹列表末尾追加一条
  function handleTrace(event: TraceEvent) {
    setTrace((prev) => [
      ...prev,
      {
        id: idRef.current++,
        node: event.node,
        label: event.label,
        detail: event.detail,
        score: event.score,
      },
    ]);
  }

  // 开始面试
  async function handleStart() {
    setError("");
    setTrace([]);
    setBusy(true);
    try {
      const data = await streamInterview(
        { action: "start", level, jd: jd.trim() || undefined },
        handleTrace
      );
      if (data.status !== "question") {
        setError("开始面试失败，请稍后重试");
        return;
      }
      setThreadId(data.threadId);
      setLevel(data.level === "校招" ? "校招" : "实习");
      setFocus(data.focus);
      setRound(data.round);
      setMessages([
        { id: idRef.current++, kind: "interviewer", text: data.question, refs: data.bankRefs },
      ]);
      setPhase("interview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求失败，请确认开发服务器还在运行（npm run dev）");
    } finally {
      setBusy(false);
    }
  }

  // 提交一轮回答
  async function handleAnswer(e: FormEvent) {
    e.preventDefault(); // 阻止表单默认刷新页面的行为
    const text = answer.trim();
    if (!text || busy) return;

    setError("");
    setBusy(true);
    try {
      const data = await streamInterview({ action: "answer", threadId, answer: text }, handleTrace);

      // 先把这次请求要新增的消息算好，再一次性放进 messages
      const newItems: ChatMessage[] = [{ id: idRef.current++, kind: "candidate", text }];
      if (data.status === "question" && data.evaluation) {
        newItems.push({ id: idRef.current++, kind: "evaluation", evaluation: data.evaluation });
        newItems.push({
          id: idRef.current++,
          kind: "interviewer",
          text: data.question,
          refs: data.bankRefs,
        });
      }
      // 如果是 report，最后一轮的评分卡也要显示出来
      if (data.status === "report" && data.evaluation) {
        newItems.push({ id: idRef.current++, kind: "evaluation", evaluation: data.evaluation });
      }
      setMessages((prev) => [...prev, ...newItems]);
      setAnswer("");

      if (data.status === "question") {
        setRound(data.round);
        setFocus(data.focus); // 考察方向一般不变，保险起见同步一次
      } else {
        setReport(data.report);
        setHistory(data.history);
        setPhase("report");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "请求失败，请确认开发服务器还在运行（npm run dev）");
    } finally {
      setBusy(false);
    }
  }

  // 登录 / 注册（同一个表单，接口不同）
  async function handleAuth(e: FormEvent) {
    e.preventDefault();
    if (authBusy) return;
    setAuthError("");
    setAuthBusy(true);
    try {
      const res = await fetch(`/api/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: authUsername.trim(), password: authPassword }),
      });
      const data = (await res.json()) as {
        status: string;
        user?: { id: number; username: string };
        message?: string;
      };
      if (!res.ok || data.status !== "ok" || !data.user) {
        setAuthError(data.message ?? "操作失败，请重试");
        return;
      }
      setAuth({ authEnabled: true, user: data.user });
      setAuthUsername("");
      setAuthPassword("");
    } catch {
      setAuthError("请求失败，请确认服务是否在运行");
    } finally {
      setAuthBusy(false);
    }
  }

  // 退出登录
  async function handleLogout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // 网络失败也先清本地状态
    }
    setAuth({ authEnabled: true, user: null });
    setMemory(null);
    setAuthMode("login");
    setError("");
    reset();
  }

  // 重置回开场表单（保留上次选的级别和 JD，方便再来一场）
  function reset() {
    setPhase("setup");
    setThreadId("");
    setFocus("");
    setRound(0);
    setMessages([]);
    setTrace([]);
    setAnswer("");
    setReport("");
    setHistory("");
    setError("");
  }

  return (
    <main className="container">
      <header className="hero">
        <div className="hero-row">
          <div>
            <h1>AI 模拟面试官</h1>
            <p>
              题库 RAG 参考出题 · 面试官追问 · 评分官按 rubric 打分 · 跨场次记忆复测薄弱点 · 输出评估报告
            </p>
          </div>
          {auth?.user && (
            <div className="user-bar">
              <span className="user-name">{auth.user.username}</span>
              <button type="button" className="btn-ghost" onClick={handleLogout}>
                退出登录
              </button>
            </div>
          )}
        </div>
      </header>

      {/* 有错误就显示在顶部 */}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}

      {/* ---------- 阶段 1：登录（仅数据库模式）或开场表单 ---------- */}
      {phase === "setup" &&
        (!authChecked ? (
          <p className="loading-text">正在检查登录状态……</p>
        ) : auth?.authEnabled && !auth.user ? (
          <section className="card setup-card auth-card">
            <h2>{authMode === "login" ? "登录" : "注册"}后开始模拟面试</h2>
            <p className="auth-tip">登录后你的面试记录与薄弱点只属于你自己，其他账号看不到。</p>

            <div className="seg auth-seg">
              <button
                type="button"
                className={authMode === "login" ? "active" : ""}
                onClick={() => {
                  setAuthMode("login");
                  setAuthError("");
                }}
                disabled={authBusy}
              >
                登录
              </button>
              <button
                type="button"
                className={authMode === "register" ? "active" : ""}
                onClick={() => {
                  setAuthMode("register");
                  setAuthError("");
                }}
                disabled={authBusy}
              >
                注册
              </button>
            </div>

            <form onSubmit={handleAuth}>
              <div className="field">
                <label htmlFor="auth-username">用户名</label>
                <input
                  id="auth-username"
                  className="text-input"
                  value={authUsername}
                  onChange={(e) => setAuthUsername(e.target.value)}
                  placeholder="2-20 个字符，字母 / 数字 / 下划线 / 中文"
                  disabled={authBusy}
                  autoComplete="username"
                />
              </div>
              <div className="field">
                <label htmlFor="auth-password">密码</label>
                <input
                  id="auth-password"
                  className="text-input"
                  type="password"
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="至少 6 位"
                  disabled={authBusy}
                  autoComplete={authMode === "login" ? "current-password" : "new-password"}
                />
              </div>

              {authError && (
                <div className="auth-error" role="alert">
                  {authError}
                </div>
              )}

              <button
                className="btn"
                type="submit"
                disabled={authBusy || !authUsername.trim() || !authPassword}
              >
                {authBusy ? "请稍候……" : authMode === "login" ? "登录" : "注册并登录"}
              </button>
            </form>
          </section>
        ) : (
          <section className="card setup-card">
            <h2>开始一场模拟面试</h2>

          {/* S7.2：有历史记忆就显示，并列出本场要重点复测的薄弱点 */}
          {memory && memory.sessionCount > 0 && (
            <div className="memory-box">
              <div className="memory-title">历史记忆：已完成 {memory.sessionCount} 场面试</div>
              {memory.weaknesses.length > 0 && (
                <>
                  <div className="memory-sub">本场会重点复测你之前的薄弱点：</div>
                  <ul>
                    {memory.weaknesses.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          <div className="field">
            <label>面试级别</label>
            <div className="seg">
              {(["实习", "校招"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  className={level === v ? "active" : ""}
                  onClick={() => setLevel(v)}
                  disabled={busy}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="jd">岗位描述（可选，留空则使用默认的「AI 应用开发实习生」岗位）</label>
            <textarea
              id="jd"
              rows={5}
              value={jd}
              onChange={(e) => setJd(e.target.value)}
              placeholder="把目标岗位的 JD 粘贴到这里，面试官会按它提炼考察方向……"
              disabled={busy}
            />
          </div>

          <button className="btn" type="button" onClick={handleStart} disabled={busy}>
            {busy ? "正在分析岗位、准备第一题……" : "开始面试"}
          </button>
          </section>
        ))}

      {/* ---------- 阶段 2：面试中（左聊天 + 右轨迹） ---------- */}
      {phase === "interview" && (
        <div className="workspace">
          <section className="workspace-main">
            <div className="status-bar">
              <span className="chip">{level}</span>
              <span className="chip">第 {round} 题</span>
              <span className="focus">考察方向：{focus}</span>
              <button type="button" className="btn-ghost" onClick={reset} disabled={busy}>
                重新开始
              </button>
            </div>

            <div className="chat card">
              {messages.map((m) => {
                if (m.kind === "interviewer") {
                  return (
                    <div key={m.id} className="row row-interviewer">
                      <span className="avatar avatar-interviewer">面</span>
                      <div className="msg-col">
                        <div className="bubble bubble-interviewer">{m.text}</div>
                        {/* S7.1：显示这道题参考了题库里的哪些题 */}
                        {m.refs && m.refs.length > 0 && (
                          <div className="refs">
                            题库参考：
                            {m.refs.map((r) => (
                              <span key={r.id} className="ref-chip" title={r.question}>
                                {r.id} · {r.topic}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }
                if (m.kind === "candidate") {
                  return (
                    <div key={m.id} className="row row-candidate">
                      <div className="bubble bubble-candidate">{m.text}</div>
                      <span className="avatar avatar-candidate">我</span>
                    </div>
                  );
                }
                return <EvaluationCard key={m.id} evaluation={m.evaluation} />;
              })}

              {busy && <div className="thinking">评分官正在评分，面试官正在准备下一题……</div>}
              <div ref={bottomRef} />
            </div>

            <form className="answer-bar card" onSubmit={handleAnswer}>
              <input
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                placeholder={busy ? "等待中……" : "输入你的回答，按回车提交"}
                disabled={busy}
                aria-label="你的回答"
              />
              <button className="btn" type="submit" disabled={busy || !answer.trim()}>
                提交回答
              </button>
            </form>
          </section>

          <TracePanel trace={trace} busy={busy} />
        </div>
      )}

      {/* ---------- 阶段 3：评估报告（左报告 + 右轨迹） ---------- */}
      {phase === "report" && (
        <div className="workspace">
          <section className="workspace-main">
            <div className="status-bar">
              <span className="chip">{level}</span>
              <span className="chip">共 {round} 轮</span>
              <span className="focus">考察方向：{focus}</span>
              <button type="button" className="btn-ghost" onClick={reset}>
                再面一次
              </button>
            </div>

            <article className="card report-card">
              <h2>评估报告</h2>
              {/* 模型有时会在报告开头自带一个 "# xxx" 标题，这里去掉它，避免和上面的 h2 重复 */}
              <div className="report-text">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {report.replace(/^#\s+[^\n]*\n+/, "")}
                </ReactMarkdown>
              </div>
              <details className="history">
                <summary>查看完整问答记录</summary>
                <pre>{history}</pre>
              </details>
            </article>
          </section>

          <TracePanel trace={trace} busy={false} />
        </div>
      )}
    </main>
  );
}
