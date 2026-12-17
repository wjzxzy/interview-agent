import Link from "next/link";
import type { HistorySummary } from "../lib/memory";

// 列表按新到旧排列。每场先求均分，避免追问较多的面试获得更大的权重。
export function recentScores(sessions: HistorySummary[]) {
  return sessions.filter(s => s.scores.length > 0).slice(0, 8).reverse().map(s => ({
    id: s.id, date: new Date(s.date).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }),
    focus: s.focus, mean: s.scores.reduce((a, b) => a + b, 0) / s.scores.length,
  }));
}

export default function ScoreTrend({ sessions }: { sessions: HistorySummary[] }) {
  const points = recentScores(sessions);
  if (points.length < 2) return null;
  const latest = points[points.length - 1];
  const average = points.reduce((sum, p) => sum + p.mean, 0) / points.length;
  return (
    <section className="card trend" aria-label="近期面试成绩">
      <div className="trend-head">
        <h2>最近 {points.length} 场表现</h2>
        <span>场均 {average.toFixed(2)} · 最近一场 {latest.mean.toFixed(2)}</span>
      </div>
      <div className="trend-bars">
        {points.map(p => (
          <Link key={p.id} href={`/history/${p.id}`} title={p.focus}
            aria-label={`${p.date}，${p.focus}，均分 ${p.mean.toFixed(2)}，查看详情`}>
            <b>{Number(p.mean.toFixed(2))}</b>
            <span className="trend-track">
              <span style={{ height: `${p.mean * 10}%` }} />
            </span>
            {p.date}
          </Link>
        ))}
      </div>
      <p>每柱为单场均分，满分 10 分。虚线为 7 分，点击柱形可查看报告。</p>
    </section>
  );
}
