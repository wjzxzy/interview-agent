import bankData from "../../data/question-bank.json";
import synonymData from "../../data/synonyms.json";
import type { BankRef } from "./state.ts";

export interface BankQuestion extends BankRef {
  keyPoints: string[];
  difficulty: string;
}

export const questionBank: BankQuestion[] = bankData;

// 保留技术标识符中的点与下划线。中文二元组不跨标点、空格或英文拼接。
const stopWords = new Set(["要这","样做","什么","是什","么是","么要","如何","怎么","为何","为什","这样","一个","哪些","有什","以及","可以","是否","应该","请问","介绍","一下","the","and","of","in","to","a"]);
function normalize(text: string) {
  return text.normalize("NFKC").replace(/\bReAct\b/g, "react_agent").toLowerCase();
}

export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const part of normalize(text).match(/[a-z0-9]+(?:[._][a-z0-9]+)*(?:\+\+|#)?|[\u4e00-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9]/.test(part)) tokens.push(part);
    else for (let i = 1; i < part.length; i++) tokens.push(part.slice(i - 1, i + 1));
  }
  // 复合标识符也索引所属对象，如 Promise.allSettled 可由 Promise 检索到。
  for (const word of tokens.filter(t => t.includes("."))) tokens.push(word.split(".")[0]);
  return tokens.filter(t => !stopWords.has(t));
}

// 同义词按完整短语触发。英文要落在词边界上，避免 ts 命中 events。
function phrase(term: string) {
  const value = normalize(term);
  const escaped = value.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&").replace(/ +/g, "\\s*");
  return new RegExp((/^\w/.test(value) ? "\\b" : "") + escaped + (/\w$/.test(value) ? "\\b" : ""));
}
const groups = synonymData.map(terms => ({
  patterns: terms.map(phrase), tokens: new Set(terms.flatMap(tokenize)),
}));

export function expandQueryTokens(text: string): Set<string> {
  const expanded = new Set(tokenize(text));
  const query = normalize(text);
  for (const group of groups) {
    if (group.patterns.some(pattern => pattern.test(query))) {
      for (const t of group.tokens) expanded.add(t);
    }
  }
  return expanded;
}

const df = new Map<string, number>();
const index = questionBank.map(item => {
  const title = new Set(tokenize(item.question));
  const aliases = synonymData.filter(group => group.includes(normalize(item.topic))).flat().map(phrase);
  const body = new Set(tokenize(item.keyPoints.join(" ")));
  for (const token of new Set([...title, ...body])) df.set(token, (df.get(token) ?? 0) + 1);
  return { item, topic: phrase(item.topic), aliases, title, body };
});

export function retrieveQuestions(query: string, k = 3): Array<BankRef & { score: number }> {
  if (!Number.isInteger(k) || k < 1) return [];
  const direct = new Set(tokenize(query));
  const expanded = expandQueryTokens(query);
  const normalized = normalize(query);
  const terms = [...expanded].filter(t => df.has(t)).map(t => ({
    token: t,
    weight: Math.log(1 + index.length / (1 + df.get(t)!)) * (direct.has(t) ? 1 : 0.55),
  }));
  return index.map(({ item, topic, aliases, title, body }) => {
    let score = topic.test(normalized) ? 4 : aliases.some(p => p.test(normalized)) ? 3 : 0;
    for (const { token, weight } of terms) {
      if (title.has(token)) score += weight;
      else if (body.has(token)) score += weight * 0.45;
    }
    return { id: item.id, topic: item.topic, question: item.question, score };
  }).filter(h => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((h, _, hits) => h.score >= hits[0].score * 0.2)
    .slice(0, k)
    .map(h => ({ ...h, score: Math.round(h.score * 100) / 100 }));
}
