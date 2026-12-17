// "我的面试记录"列表页：展示当前用户每一场面试的摘要，点进去看报告和逐轮问答。
// 本地模式（无数据库）也能用，记录来自 data/memory.json。

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import ScoreTrend from "@/components/ScoreTrend";
import type { HistorySummary } from "@/lib/memory";

interface AuthInfo {
  authEnabled: boolean;
  user: { id: number; username: string } | null;
}

const PASS_SCORE = 7; // 仅用于展示"是否过关"的颜色

export default function HistoryPage() {
  const [loading, setLoading] = useState(true);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState("");
  const [sessions, setSessions] = useState<HistorySummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = (await (await fetch("/api/auth/me")).json()) as AuthInfo;
        if (me.authEnabled && !me.user) {
          if (!cancelled) {
            setNeedLogin(true);
            setLoading(false);
          }
          return;
        }

        const res = await fetch("/api/history");
        const data = (await res.json()) as { sessions?: HistorySummary[]; message?: string };
        if (!res.ok) throw new Error(data.message ?? "读取面试记录失败");
        if (!cancelled) setSessions(data.sessions ?? []);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "读取面试记录失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="container">
      <header className="hero">
        <div className="hero-row">
          <div>
            <h1>我的面试记录</h1>
            <p>每一场模拟面试的得分、评估报告和逐轮问答都保存在这里，随时可以回看复盘。</p>
          </div>
          <div className="user-bar">
            <Link href="/" className="btn-ghost nav-link">
              ← 返回面试
            </Link>
          </div>
        </div>
      </header>

      {loading && <p className="loading-text">正在加载面试记录……</p>}
      {error && (
        <div className="error-box" role="alert">
          {error}
        </div>
      )}

      {needLogin && (
        <section className="card setup-card">
          <h2>请先登录</h2>
          <p className="auth-tip">登录后才能查看属于你的面试记录。</p>
          <Link href="/" className="btn nav-link">
            去登录
          </Link>
        </section>
      )}

      {!loading && !error && !needLogin && sessions.length === 0 && (
        <section className="card setup-card">
          <h2>还没有面试记录</h2>
          <p className="auth-tip">完成一场模拟面试后，报告和问答记录会自动保存到这里。</p>
          <Link href="/" className="btn nav-link">
            去面一场
          </Link>
        </section>
      )}

      {!loading && <ScoreTrend sessions={sessions} />}
      {!loading && sessions.length > 0 && (
        <ul className="history-list">
          {sessions.map((s) => {
            const avg = s.scores.length
              ? (s.scores.reduce((a, b) => a + b, 0) / s.scores.length).toFixed(1)
              : "-";
            return (
              <li key={s.id} className="card history-item">
                <div className="history-main">
                  <div className="history-title">
                    <span className="chip">{s.level}</span>
                    <span className="history-date">{new Date(s.date).toLocaleString("zh-CN")}</span>
                    <span className="history-avg">平均 {avg} 分</span>
                  </div>
                  <div className="history-focus">考察方向：{s.focus}</div>
                  <div className="history-scores">
                    {s.scores.map((score, i) => (
                      <span
                        key={i}
                        className={
                          score >= PASS_SCORE ? "score-mini score-mini-pass" : "score-mini"
                        }
                      >
                        {score} 分
                      </span>
                    ))}
                    <span className="history-weak">薄弱点 {s.weaknessCount} 条</span>
                  </div>
                </div>
                <Link href={`/history/${s.id}`} className="btn-ghost nav-link">
                  查看详情
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
