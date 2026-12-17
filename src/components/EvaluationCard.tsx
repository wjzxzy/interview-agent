// 评分卡组件：聊天页和"面试记录详情"页共用（只展示 evaluation，不依赖任何后端模块）

import type { Evaluation } from "@/lib/state";
import { rubric } from "../lib/rubric";

const PASS_SCORE = 7; // 过关分数线（仅用于显示"过关/未过关"标签）

export default function EvaluationCard({ evaluation }: { evaluation: Evaluation }) {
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

      {evaluation.dimensions && (
        <details className="eval-details">
          <summary className="eval-summary">五维评分与扣分依据</summary>
          <ul className="eval-dims">
            {rubric.map(({ key, label, weight }) => {
              const dim = evaluation.dimensions?.[key];
              if (!dim) return null;
              const pct = Math.max(0, Math.min(100, (dim.score / 10) * 100));
              return (
                <li key={key} className="eval-dim">
                  <div className="eval-dim-head">
                    <span className="eval-dim-label">{label}</span>
                    <span className="eval-dim-weight">权重 {weight}%</span>
                    <span className="eval-dim-score">{dim.score}/10</span>
                  </div>
                  <div
                    className="eval-bar"
                    role="meter"
                    aria-label={`${label}得分`}
                    aria-valuemin={0}
                    aria-valuemax={10}
                    aria-valuenow={dim.score}
                    aria-valuetext={`${dim.score} 分，满分 10 分，权重 ${weight}%`}
                  >
                    <span className="eval-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                  {dim.reason && <p className="eval-dim-reason">{dim.reason}</p>}
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {evaluation.referenceAnswer && (
        <details className="eval-details">
          <summary className="eval-summary">查看参考答案（AI 生成）</summary>
          <p className="eval-ref">{evaluation.referenceAnswer}</p>
        </details>
      )}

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
        <span className="eval-label">建议深入练习</span>
        <p>{evaluation.followUpHint}</p>
      </div>
    </div>
  );
}
