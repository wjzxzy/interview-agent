// 评分卡组件：聊天页和"面试记录详情"页共用（只展示 evaluation，不依赖任何后端模块）

import type { Evaluation } from "@/lib/state";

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
