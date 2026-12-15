// 题库检索（RAG 的检索环节，S7.1 升级版）：
// 在"中文二元组 + 英文词"匹配的基础上加了两层改进：
//   1. 同义词扩展：data/synonyms.json 里把"工具调用 / tool calling / 函数调用"这类同义表达归为一组，
//      查询里出现组内任意一个词，就把整组词都加进查询（解决"换种说法就搜不到"的问题）
//   2. TF-IDF 加权：越少见的词权重越高（"工作流"比"的/是"这种高频二元组更有区分度），减少通用词干扰
// 另外，retrieveBank 节点会先让模型把考察方向改写成多个检索关键词（查询改写），再喂给这里；
// 真正处理任意语义改写（比如"怎么防止模型乱调工具"→ 工具调用权限）仍需 embedding 向量检索，
// 题库上千条或语义跨度大时应升级到 embedding + 向量库 + rerank。

import bankData from "../../data/question-bank.json";
import synonymData from "../../data/synonyms.json";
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

// ---------- 同义词扩展表 ----------
// 每个同义组把所有成员切成 token，组内任意 token 都能"激活"整组 token
const synonymMap = new Map<string, Set<string>>();
for (const group of synonymData as string[][]) {
  const groupTokens = new Set<string>(group.flatMap((term) => tokenize(term)));
  for (const token of groupTokens) {
    const existing = synonymMap.get(token) ?? new Set<string>();
    for (const t of groupTokens) existing.add(t);
    synonymMap.set(token, existing);
  }
}

// 把查询 token 集合按同义词表扩展（返回新集合，不修改原集合）
export function expandQueryTokens(text: string): Set<string> {
  const base = new Set(tokenize(text));
  const expanded = new Set(base);
  for (const token of base) {
    const syns = synonymMap.get(token);
    if (syns) {
      for (const s of syns) expanded.add(s);
    }
  }
  return expanded;
}

// ---------- 文档索引与 IDF ----------
// 每道题切成 token 集合；df(token) = 有多少道题包含这个 token
const docTokenSets = questionBank.map(
  (item) => new Set(tokenize(`${item.topic} ${item.question} ${item.keyPoints.join(" ")}`))
);

const docFreq = new Map<string, number>();
for (const docSet of docTokenSets) {
  for (const token of docSet) {
    docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
  }
}

// IDF：越少见的词权重越高；对数平滑避免长尾词权重爆炸
function idf(token: string): number {
  const df = docFreq.get(token) ?? 0;
  return Math.log(1 + questionBank.length / (1 + df));
}

// 检索：给一段查询文本，返回得分最高的 k 道题（没有命中就返回空数组）
export function retrieveQuestions(query: string, k = 3): Array<BankRef & { score: number }> {
  const queryTokens = expandQueryTokens(query);
  if (queryTokens.size === 0) return [];
  const lowerQuery = query.toLowerCase();

  const scored = questionBank.map((item, index) => {
    const docTokens = docTokenSets[index];
    let score = 0;
    for (const token of queryTokens) {
      if (docTokens.has(token)) score += idf(token);
    }
    // 主题名（LangGraph、RAG、Agent…）整词命中查询时额外加权，比零散字词更可信
    if (lowerQuery.includes(item.topic.toLowerCase())) score += 3;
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
      score: Math.round(score * 100) / 100,
    }));
}
