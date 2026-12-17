// S5：命令行完整版入口——选级别 → 跑面试 → 自动把报告存成 markdown 文件。
// 这一版不再写死图：图、状态、节点都从 lib/ 里 import，和之后的网页版共用同一套代码。

import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";
import { Command } from "@langchain/langgraph";
import { initialInterviewState, type InterviewStateType } from "./lib/state.ts";
// 默认岗位描述、图单例、"从暂停结果取问题"的辅助函数都在 lib/runtime.ts，和网页后端共用
import { DEFAULT_JD, getInterviewGraph, getInterruptPayload } from "./lib/runtime.ts";
import { hasDatabase } from "./lib/db.ts";
import { rubric } from "./lib/rubric.ts";

// 配了 DATABASE_URL 会连 Postgres 存档，否则内存存档
console.log(`存储模式：${hasDatabase ? "Postgres（DATABASE_URL）" : "本地内存 + data/memory.json"}`);
const graph = await getInterviewGraph();

// 同一场面试必须用同一个 thread_id，恢复暂停时才能找到对应的存档
const config = { configurable: { thread_id: `interview-${Date.now()}` } };

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
async function ask(prompt: string): Promise<string> {
  try {
    return (await rl.question(prompt)).trim();
  } catch {
    return "q"; // 输入流关闭时当退出处理
  }
}

// 把报告写进 reports/ 文件夹，文件名带时间戳，避免覆盖
function saveReport(state: InterviewStateType): string {
  const dir = path.resolve("reports");
  fs.mkdirSync(dir, { recursive: true });

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const file = path.join(dir, `interview-${stamp}.md`);

  const content = `# 模拟面试评估报告

- 面试级别：${state.level}
- 考察方向：${state.focus}
- 面试轮数：${state.round}
- 生成时间：${now.toLocaleString("zh-CN")}

## 评估报告

${state.report}

## 问答记录

${state.history}
`;
  fs.writeFileSync(file, content, "utf8");
  return file;
}

// ---------- 1. 开场：选面试级别 ----------
const levelInput = await ask("面试级别（实习 / 校招，直接回车默认「实习」）：");
const level = levelInput === "校招" ? "校招" : "实习";
console.log(`\n本次面试级别：${level}，正在分析岗位描述……`);

// ---------- 2. 第一次启动：图会跑到 humanAnswer 的 interrupt 处暂停 ----------
let result = await graph.invoke({ ...initialInterviewState, jd: DEFAULT_JD, level }, config);

const first = result as InterviewStateType;
console.log("考察方向：", first.focus);

// ---------- 3. 暂停 → 读输入 → 恢复，直到图不再暂停 ----------
while (true) {
  const payload = getInterruptPayload(result);
  if (!payload) break;

  const snapshot = await graph.getState(config);
  console.log(`\n———— 第 ${payload.round} 轮 · 图暂停在节点 [${snapshot.next.join(", ")}] ————`);
  console.log(`面试官：${payload.question}\n`);

  const answer = await ask("你来回答（输入完按回车；输入 q 退出）：");
  if (!answer) continue;
  if (answer.toLowerCase() === "q") {
    console.log("已退出（本场进度在内存存档里，程序关闭即清空）。");
    break;
  }

  result = await graph.invoke(new Command({ resume: answer }), config);

  const ev = (result as InterviewStateType).evaluation;
  if (ev) {
    console.log(`\n评分官：${ev.score} 分`);
    if (ev.dimensions) {
      for (const { key, label, weight } of rubric) {
        const dim = ev.dimensions[key];
        console.log(`  ${label}（${weight}%）：${dim.score}/10 · ${dim.reason}`);
      }
    }
    if (ev.referenceAnswer) console.log("  参考答案（AI 生成）：", ev.referenceAnswer);
    console.log("  亮点：", ev.strengths.join("；"));
    console.log("  薄弱点：", ev.weaknesses.join("；"));
    console.log("  建议追问：", ev.followUpHint);
  }
}

rl.close();

// ---------- 4. 结束：打印报告并存文件 ----------
const finalState = result as InterviewStateType;
if (!getInterruptPayload(result) && finalState.report) {
  console.log("\n========== 评估报告 ==========\n" + finalState.report);
  const file = saveReport(finalState);
  console.log("\n报告已保存到：" + file);
}
