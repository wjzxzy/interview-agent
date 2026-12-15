import { describe, expect, it } from "vitest";
import { ScoreSchema } from "../src/lib/state.ts";
import { buildScorePrompt } from "../src/lib/model.ts";

describe("ScoreSchema（结构化评分输出约束）", () => {
  const valid = {
    score: 7,
    strengths: ["回答方向正确"],
    weaknesses: ["缺少具体例子"],
    followUpHint: "请举一个实际项目中的例子",
  };

  it("合法对象通过校验", () => {
    expect(ScoreSchema.parse(valid)).toEqual(valid);
  });

  it("分数越界或非整数被拒绝", () => {
    expect(ScoreSchema.safeParse({ ...valid, score: 11 }).success).toBe(false);
    expect(ScoreSchema.safeParse({ ...valid, score: -1 }).success).toBe(false);
    expect(ScoreSchema.safeParse({ ...valid, score: 4.5 }).success).toBe(false);
  });

  it("缺少字段或字段类型错误被拒绝", () => {
    const { weaknesses: _omit, ...missing } = valid;
    expect(ScoreSchema.safeParse(missing).success).toBe(false);
    expect(ScoreSchema.safeParse({ ...valid, strengths: "不是数组" }).success).toBe(false);
  });
});

describe("buildScorePrompt（评分节点与评测脚本共用同一份提示词）", () => {
  it("包含 rubric 各分数段锚点", () => {
    const prompt = buildScorePrompt("问题", "回答");
    for (const anchor of ["0-2 分", "3-4 分", "5-6 分", "7-8 分", "9-10 分"]) {
      expect(prompt).toContain(anchor);
    }
  });

  it("嵌入题目与候选人回答", () => {
    const prompt = buildScorePrompt("什么是 RAG？", "检索增强生成");
    expect(prompt).toContain("问题：什么是 RAG？");
    expect(prompt).toContain("候选人回答：检索增强生成");
  });
});
