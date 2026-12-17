// "面试记录详情"页：回看某一场的评估报告与逐轮问答（每轮含题目、我的回答、评分卡）。

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import ReviewSummary from "@/components/ReviewSummary";
import { useParams } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import EvaluationCard from "@/components/EvaluationCard";
import type { RoundRecord } from "@/lib/state";

interface HistorySession {
  date: string;
  level: string;
  focus: string;
  scores: number[];
  weaknesses: string[];
  report: string;
  rounds: RoundRecord[];
}

export default function HistoryDetailPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : Array.isArray(params.id) ? params.id[0] : "";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [session, setSession] = useState<HistorySession | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/history/${encodeURIComponent(id)}`);
        const data = (await res.json()) as {
          session?: HistorySession;
          message?: string;
        };
        if (!res.ok || !data.session) {
          throw new Error(data.message ?? "读取面试详情失败");
        }
        if (!cancelled) setSession(data.session);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "读取面试详情失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const avg = session?.scores.length
    ? (session.scores.reduce((a, b) => a + b, 0) / session.scores.length).toFixed(1)
    : "-";

  return (
    <main className="container">
      <header className="hero">
        <div className="hero-row">
          <div>
            <h1>面试记录详情</h1>
            <p>回看这一场的逐轮问答、评分卡与评估报告。</p>
          </div>
          <div className="user-bar">
            <Link href="/history" className="btn-ghost nav-link">
              ← 返回列表
            </Link>
          </div>
        </div>
      </header>

      {loading && <p className="loading-text">正在加载面试详情……</p>}
      {error && (
        <div className="error-box" role="alert">
          {error}
          <div style={{ marginTop: 8 }}>
            <Link href="/history" className="btn-ghost nav-link">
              返回我的记录
            </Link>
          </div>
        </div>
      )}

      {session && (
        <>
          <div className="status-bar">
            <span className="chip">{session.level}</span>
            <span className="chip">{new Date(session.date).toLocaleString("zh-CN")}</span>
            {session.rounds.length === 0 && <span className="chip">平均 {avg} 分</span>}
            <span className="focus">考察方向：{session.focus}</span>
          </div>

          <article className="card report-card">
            <h2>评估报告</h2>
            <ReviewSummary rounds={session.rounds} />
            {session.report ? (
              <div className="report-text">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {session.report.replace(/^#\s+[^\n]*\n+/, "")}
                </ReactMarkdown>
              </div>
            ) : (
              <p className="trace-empty" style={{ marginTop: 12 }}>
                这条记录没有保存报告正文。
              </p>
            )}
          </article>

          <section className="history-rounds">
            <h3 className="history-section-title">逐轮问答（{session.rounds.length} 轮）</h3>
            {session.rounds.length === 0 && (
              <p className="trace-empty">这条记录生成较早，没有保存逐轮明细。</p>
            )}
            {session.rounds.map((r) => (
              <div key={r.round} className="card history-round" id={`review-${r.round}`} tabIndex={-1}>
                <div className="history-round-head">
                  第 {r.round} 轮{r.topic && ` · ${r.topic}${r.followUp ? " · 追问" : ""}`}
                </div>
                <div className="chat history-chat">
                  <div className="row row-interviewer">
                    <span className="avatar avatar-interviewer">面</span>
                    <div className="msg-col">
                      <div className="bubble bubble-interviewer">{r.question}</div>
                    </div>
                  </div>
                  <div className="row row-candidate">
                    <div className="bubble bubble-candidate">{r.answer}</div>
                    <span className="avatar avatar-candidate">我</span>
                  </div>
                  <EvaluationCard evaluation={r.evaluation} />
                  <a className="btn-ghost nav-link" href={`/?practice=${encodeURIComponent(id)}&round=${r.round}`}>
                    重练这道题
                  </a>
                </div>
              </div>
            ))}
          </section>
        </>
      )}
    </main>
  );
}
