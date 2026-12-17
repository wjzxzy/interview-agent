import cases from "../data/eval-cases.json" with { type: "json" };
import { questionBank, retrieveQuestions } from "./lib/rag.ts";

import paraphrases from "../data/retrieval-paraphrases.json" with { type: "json" };

function evaluate(samples: typeof cases.retrieval, strict: boolean) {
  const ranks = samples.map(({ query, expectIds }) => {
    const hits = retrieveQuestions(query, 3);
    const rank = 1 + hits.findIndex(hit => expectIds.includes(hit.id));
    if (rank !== 1) console.log(query, "→", hits.map(h => h.id), "期望", expectIds);
    return rank;
  });
  const n = ranks.length;
  if (!n) throw new Error("检索评测集不能为空");
  const hit = ranks.filter(Boolean).length;
  const mrr = ranks.reduce((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / n;
  console.log("题库", questionBank.length, "题 · 离线检索评测", n, "条");
  console.log("Hit@1", ranks.filter(r => r === 1).length + "/" + n, "Hit@3", hit + "/" + n, "MRR@3", mrr.toFixed(3));
  if (strict && hit < n) process.exitCode = 1;
}

console.log("回归集");
evaluate(cases.retrieval, true);
console.log("口语改写集（探索性评测，不阻断构建）");
evaluate(paraphrases, false);
