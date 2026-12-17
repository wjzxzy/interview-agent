import { describe, expect, it } from "vitest";
import { questionBank, expandQueryTokens, retrieveQuestions, tokenize } from "../src/lib/rag.ts";
import evalCases from "../data/eval-cases.json" with { type: "json" };

describe("tokenize", () => {
  it("英文按词切、中文按二元组切", () => {
    const tokens = tokenize("LangGraph 中文检索 5xx");
    expect(tokens).toContain("langgraph");
    expect(tokens).toContain("5xx");
    expect(tokens).toContain("中文");
    expect(tokens).toContain("检索");
  });

  it("空字符串返回空数组", () => {
    expect(tokenize("")).toEqual([]);
  });
});

describe("同义词扩展 expandQueryTokens", () => {
  it("“检索增强生成”能扩展到 RAG", () => {
    const expanded = expandQueryTokens("检索增强生成");
    expect(expanded.has("rag")).toBe(true);
  });

  it("“函数调用”能扩展到 tool calling 相关词", () => {
    const expanded = expandQueryTokens("函数调用");
    expect(expanded.has("tool")).toBe(true);
    expect(expanded.has("calling")).toBe(true);
  });

  it("未知词不会凭空扩展", () => {
    const expanded = expandQueryTokens("zzzzunknownword");
    expect(expanded.has("rag")).toBe(false);
  });
});

describe("retrieveQuestions", () => {
  it("空查询返回空数组", () => {
    expect(retrieveQuestions("   ", 3)).toEqual([]);
  });

  it("返回数量不超过 k，得分从高到低", () => {
    const hits = retrieveQuestions("Agent 工作流 条件边 循环", 3);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(3);
    const scores = hits.map((h) => h.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it("评测集中的检索用例全部在 top3 命中", () => {
    const retrievalCases = evalCases.retrieval as { query: string; expectIds: string[] }[];
    for (const c of retrievalCases) {
      const ids = retrieveQuestions(c.query, 3).map((h) => h.id);
      const hit = c.expectIds.some((id) => ids.includes(id));
      expect(hit, `查询「${c.query}」→ [${ids.join(", ")}] 应包含 ${c.expectIds.join("/")}`).toBe(true);
    }
  });
});

describe("检索质量", () => {
  it("题号唯一、考点完整，评测标签指向现有题目", () => {
    const ids = new Set(questionBank.map(q => q.id));
    expect(ids.size).toBe(questionBank.length);
    for (const q of questionBank) expect(q.keyPoints.length).toBeGreaterThan(0);
    for (const c of evalCases.retrieval) for (const id of c.expectIds) expect(ids.has(id)).toBe(true);
  });
  it("保留技术标识符，中文不跨标点组合，避免局部触发同义词", () => {
    expect(tokenize("知识，检索 thread_id Next.js.")).toEqual(["知识", "检索", "thread_id", "next.js", "next"]);
    expect(expandQueryTokens("调用模型").has("tool")).toBe(false);
    expect(expandQueryTokens("events").has("typescript")).toBe(false);
    expect(retrieveQuestions("是什么")).toEqual([]);
    expect(retrieveQuestions("Agent", -1)).toEqual([]);
  });
  it.each([["TS", "TypeScript"], ["pg", "PostgreSQL"], ["React", "React"], ["ReAct", "Agent"]])(
    "%s 命中正确主题", (query, topic) => {
      expect(retrieveQuestions(query)[0]?.topic).toBe(topic);
    });
});
