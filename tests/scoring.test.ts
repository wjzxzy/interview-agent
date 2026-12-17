import { describe, expect, it } from "vitest";
import { ScoreSchema, RawScoreSchema, finalizeScore, initialInterviewState } from "../src/lib/state.ts";
import { nextStep } from "../src/lib/plan.ts";
import { rubric } from "../src/lib/rubric.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import EvaluationCard from "../src/components/EvaluationCard.tsx";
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
    const html = renderToStaticMarkup(createElement(EvaluationCard, { evaluation: valid }));
    expect(html).toContain("回答方向正确");
    expect(html).not.toContain("五维评分");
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

describe("五维评分", () => {
  const item = (score: number) => ({score, reason: "回答提到了类型收窄"});
  const raw = {
    dimensions: { accuracy: item(9), coverage: item(8), depth: item(7), practice: item(7), clarity: item(8) },
    referenceAnswer: "先收窄再访问属性", strengths: [], weaknesses: [], followUpHint: "请举例",
  };

  it("总分只按五项权重计算，忽略模型附带的总分", () => {
    expect(rubric.reduce((sum, d) => sum + d.weight, 0)).toBe(100);
    expect(finalizeScore(RawScoreSchema.parse({...raw, score: 10})).score).toBe(8.15);
  });

  it("6.95 分不进位，继续追问", () => {
    const evaluation = finalizeScore({...raw, dimensions: {
      accuracy: item(7), coverage: item(7), depth: item(6), practice: item(8), clarity: item(7),
    }});
    expect(evaluation.score).toBe(6.95);
    expect(nextStep({...initialInterviewState, round: 1, evaluation})?.followUp).toBe(true);
  });

  it("拒绝缺项、越界、小数和空白依据", () => {
    for (const depth of [undefined,item(11),item(-1),item(4.5),{score:7,reason:" "}]) {
      expect(RawScoreSchema.safeParse({...raw, dimensions: {...raw.dimensions, depth}}).success).toBe(false);
    }
    expect(RawScoreSchema.safeParse({...raw, referenceAnswer:" "}).success).toBe(false);
  });

  it("新卡片展示五项评分、理由和参考答案", () => {
    const html = renderToStaticMarkup(createElement(EvaluationCard, {evaluation: finalizeScore(raw)}));
    expect(html.match(/role="meter"/g)).toHaveLength(5);
    expect(html).toContain(raw.referenceAnswer);
    expect(html).toContain(raw.dimensions.accuracy.reason);
  });

  it("提示词按级别区分，未检索时不附加参考题", () => {
    expect(buildScorePrompt("Q","A","校招","类型收窄")).toContain("类型收窄");
    expect(buildScorePrompt("Q","A","校招")).toContain("边界与方案取舍");
    expect(buildScorePrompt("Q","A","实习")).toContain("不要求生产经验");
    expect(buildScorePrompt("Q","A")).not.toContain("参考题库（");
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
