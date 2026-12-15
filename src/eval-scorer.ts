// 自动化评测脚本（S10）：npm run eval
// 两个评测集（都在 data/eval-cases.json）：
//   1. 评分一致性：固定问答样例 + 期望分数区间 + 薄弱点关键词，跑真实评分官（temperature 0 + 统一 rubric 提示词）
//   2. 检索命中率：固定查询 + 期望命中的题库题目 id，跑 retrieveQuestions，看 top3 是否命中
// 结果输出到终端并写入 reports/eval-latest.md；有任何用例不通过时进程退出码为 1（方便以后接 CI）。

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import evalCases from "../data/eval-cases.json";
import { scoringModel, buildScorePrompt } from "./lib/model.ts";
import { ScoreSchema } from "./lib/state.ts";
import { retrieveQuestions } from "./lib/rag.ts";

interface ScoringCase {
  id: string;
  question: string;
  answer: string;
  min: number;
  max: number;
  weaknessKeywords: string[];
}

interface RetrievalCase {
  query: string;
  expectIds: string[];
}

const data = evalCases as { scoring: ScoringCase[]; retrieval: RetrievalCase[] };
const scorer = scoringModel.withStructuredOutput(ScoreSchema, { name: "score_answer" });

const lines: string[] = [];
function log(text: string) {
  console.log(text);
  lines.push(text);
}

// ---------- 一、评分一致性评测 ----------
log("== 评分评测（固定样例 + 期望区间）==");
let scoringPass = 0;
const scoringRows: { id: string; ok: boolean; range: string; score: number; keyword: string }[] = [];

for (const c of data.scoring) {
  try {
    const evaluation = await scorer.invoke(buildScorePrompt(c.question, c.answer));
    const score = evaluation.score;
    const inRange = score >= c.min && score <= c.max;

    // 关键词检查：薄弱点里至少提到一个预期关键词（没有设关键词的用例跳过）
    let keywordOk = true;
    let keywordNote = "-";
    if (c.weaknessKeywords.length > 0) {
      const text = [...evaluation.weaknesses, evaluation.followUpHint].join(" ").toLowerCase();
      const hit = c.weaknessKeywords.filter((k) => text.includes(k.toLowerCase()));
      keywordOk = hit.length > 0;
      keywordNote = hit.length > 0 ? `命中 ${hit.join(",")}` : `未命中 ${c.weaknessKeywords.join("/")}`;
    }

    const ok = inRange && keywordOk;
    if (ok) scoringPass++;
    scoringRows.push({
      id: c.id,
      ok,
      range: `${c.min}-${c.max}`,
      score,
      keyword: keywordNote,
    });
    log(
      `  ${ok ? "✓" : "✗"} ${c.id}: 得分 ${score}（期望 ${c.min}-${c.max}）| 关键词: ${keywordNote}`
    );
  } catch (err) {
    scoringRows.push({ id: c.id, ok: false, range: `${c.min}-${c.max}`, score: -1, keyword: "调用失败" });
    log(`  ✗ ${c.id}: 调用失败 ${err instanceof Error ? err.message : String(err)}`);
  }
}
log(`评分评测通过：${scoringPass}/${data.scoring.length}`);

// ---------- 二、检索命中率评测 ----------
log("");
log("== 检索评测（查询 -> top3 是否命中预期题目）==");
let retrievalPass = 0;
for (const c of data.retrieval) {
  const hits = retrieveQuestions(c.query, 3);
  const ids = hits.map((h) => h.id);
  const ok = c.expectIds.some((id) => ids.includes(id));
  if (ok) retrievalPass++;
  log(`  ${ok ? "✓" : "✗"} "${c.query}" → [${ids.join(", ")}]（期望含 ${c.expectIds.join("/")}）`);
}
log(`检索评测通过：${retrievalPass}/${data.retrieval.length}`);

// ---------- 汇总并写报告 ----------
const total = data.scoring.length + data.retrieval.length;
const passed = scoringPass + retrievalPass;
log("");
log(`总计通过：${passed}/${total}`);

const reportPath = path.join(process.cwd(), "reports", "eval-latest.md");
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(
  reportPath,
  `# 评测结果（${new Date().toLocaleString("zh-CN")}）\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`,
  "utf8"
);
console.log("评测明细已写入 reports/eval-latest.md");

process.exit(passed === total ? 0 : 1);
