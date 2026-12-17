import { rubric } from "../lib/rubric";
import type { RoundRecord } from "../lib/state";

export function summarizeRounds(rounds: RoundRecord[]) {
  if (!rounds.length) return null;
  const average = rounds.reduce((sum, r) => sum + r.evaluation.score, 0) / rounds.length;
  // 老记录可能只有总分，缺失的维度不计入该项分母。
  const dimensions = rubric.flatMap(({ key, label }) => {
    const samples = rounds.flatMap(({ round, evaluation }) => {
      const dim = evaluation.dimensions?.[key];
      return dim ? [{ round, ...dim }] : [];
    });
    if (!samples.length) return [];
    return [{
      key, label,
      mean: samples.reduce((sum, d) => sum + d.score, 0) / samples.length,
      lowest: samples.reduce((a, b) => b.score < a.score ? b : a),
    }];
  });
  const weakest = dimensions.length
    ? dimensions.reduce((a, b) => b.mean < a.mean ? b : a)
    : null;
  return { average, dimensions, weakest };
}

export default function ReviewSummary({ rounds }: { rounds: RoundRecord[] }) {
  const summary = summarizeRounds(rounds);
  if (!summary) return null;
  const { average, dimensions, weakest } = summary;
  const first = rounds[0];
  const previous = first.previousScore;
  const delta = previous === undefined ? 0 : Number((first.evaluation.score - previous).toFixed(2));
  function jumpToRound(round: number) {
    const target = document.getElementById(`review-${round}`);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  }
  return (
    <section className="review-summary" aria-label="本场得分概览">
      <strong>本场均分 {Number(average.toFixed(2))} / 10</strong>
      {previous !== undefined && (
        <div className="review-tip">
          原题首答 · 上次 {previous} 分 → 本次 {first.evaluation.score} 分
          <b>（{delta === 0 ? "持平" : delta > 0 ? "+" + delta : delta}）</b>
        </div>
      )}
      {dimensions.length > 0 && (
        <dl className="review-dims">
          {dimensions.map(({ key, label, mean }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{mean.toFixed(1)}
                <meter min="0" max="10" value={mean} aria-label={label} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {weakest && weakest.mean < 7 && (
        <div className="review-tip">
          <button type="button" onClick={() => jumpToRound(weakest.lowest.round)}>
            复盘第 {weakest.lowest.round} 题
          </button>
          <b>{weakest.label}</b> · {weakest.lowest.reason}
        </div>
      )}
    </section>
  );
}
