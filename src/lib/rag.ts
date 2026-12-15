// S7.1 题库检索（最简单的 RAG）：
// 学员问答题库在 data/question-bank.json 里，这里根据"考察方向 + 历史薄弱点"做关键词/二元组匹配，挑出最相关的几道题。
// 为什么先用关键词检索而不是向量检索：
//   1. 题库只有几十条，关键词匹配足够准，且完全离线、零额外依赖、结果可解释
//   2. DeepSeek 不提供 embedding 接口；向量库还得再引入模型和数据库
//   3. 面试时能讲清楚"什么规模用什么方案"本身就是加分项：数据量上千、问法和原文差异大时再换 embedding + 向量库

import bankData from "../../data/question-bank.json";
import type { BankRef } from "./state.ts";

export interface BankQuestion extends BankRef {
  keyPoints: string[];
  difficulty: string;
}

export const questionBank = bankData as BankQuestion[];

// 把一段文本切成"可比较的小单元"：
//   英文/数字按整个词（langgraph、typescript、5xx）；
//   中文没有空格，按相邻两个字切（二元组 bigram），比如"向量检索" → "向量"、"量检"、"检索"
export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9+#.]+/g) ?? [];
  const han = lower.replace(/[^\u4e00-\u9fa5]/g, "");
  const bigrams: string[] = [];
  for (let i = 0; i < han.length - 1; i++) {
    bigrams.push(han.slice(i, i + 2));
  }
  return [...words, ...bigrams];
}

// 检索：给一段查询文本，返回得分最高的 k 道题（没有命中就返回空数组）
export function retrieveQuestions(query: string, k = 3): Array<BankRef & { score: number }> {
  const queryTokens = new Set(tokenize(query));
  if (queryTokens.size === 0) return [];

  const scored = questionBank.map((item) => {
    const docTokens = new Set(tokenize(`${item.topic} ${item.question} ${item.keyPoints.join(" ")}`));
    let score = 0;
    for (const token of queryTokens) {
      if (docTokens.has(token)) score += 1;
    }
    // 主题名（LangGraph、RAG、Agent…）整词命中查询时额外加权，比零散字词更可信
    if (query.toLowerCase().includes(item.topic.toLowerCase())) score += 3;
    return { item, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ item, score }) => ({
      id: item.id,
      topic: item.topic,
      question: item.question,
      score,
    }));
}
