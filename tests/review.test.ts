import { recentScores } from "../src/components/ScoreTrend";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReviewSummary, { summarizeRounds } from "../src/components/ReviewSummary";
import type { RoundRecord } from "../src/lib/state";

function record(round: number, depth?: number): RoundRecord {
  const dim = { score: 8, reason: "举例充分" };
  return {
    round, question: "问题", answer: "回答",
    evaluation: {
      score: depth === undefined ? 6 : 6.8 + depth * 0.15,
      strengths: [], weaknesses: [], followUpHint: "",
      dimensions: depth === undefined ? undefined : {
        accuracy: dim, coverage: dim, clarity: dim, practice: dim,
        depth: { score: depth, reason: "请解释底层机制" },
      },
    },
  };
}

const render = (rounds: RoundRecord[]) => renderToStaticMarkup(createElement(ReviewSummary, { rounds }));

describe("面试复盘", () => {
  it("空记录不展示，旧记录只展示均分", () => {
    expect(render([])).toBe("");
    expect(render([record(1)])).toContain("本场均分 6 / 10");
    expect(render([record(1)])).not.toContain("<meter");
  });
  it("维度均分排除缺失项，保留零分，最低分相同时选择首题", () => {
    const rounds = [record(1), record(2, 6), record(3, 0), record(4, 0)];
    const summary = summarizeRounds(rounds);
    expect(summary?.average).toBeCloseTo(6.825);
    expect(summary?.weakest).toMatchObject({ key: "depth", mean: 2, lowest: { round: 3 } });
    expect(render(rounds)).toContain("复盘第 3 题");
    expect(render(rounds)).toContain("请解释底层机制");
  });
  it("各项平均分达到七分时不提示薄弱题目", () => {
    expect(render([record(1, 6), record(2, 8)])).not.toContain("复盘第");
  });
});

it("历史趋势跳过无分记录，保留零分，按时间从旧到新显示最近八场", () => {
  const sessions = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), date: "2026-01-01", level: "实习", focus: "RAG", weaknessCount: 0,
    scores: i === 0 ? [] : i === 1 ? [0] : [4, 8],
  }));
  expect(recentScores(sessions).map(p => [p.id, p.mean])).toEqual([
    ["8", 6], ["7", 6], ["6", 6], ["5", 6], ["4", 6], ["3", 6], ["2", 6], ["1", 0],
  ]);
});

it("原题得分比较仅计首答，含上次零分", () => {
  expect(render([{ ...record(1), previousScore: 0 }, record(2, 10)])).toContain("上次 0 分 → 本次 6 分");
});
