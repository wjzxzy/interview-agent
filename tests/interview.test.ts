import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemorySaver, Command } from "@langchain/langgraph";
import { buildInterviewGraph } from "../src/lib/graph.ts";
import { ComprehensiveJdSchema, initialInterviewState, type InterviewStateType } from "../src/lib/state.ts";
import { appendSession, getHistorySession } from "../src/lib/memory.ts";

import { POST } from "../src/app/api/interview/route.ts";

let failGeneration = false;
let scoreQueue: number[] = [];
vi.mock("../src/lib/model.ts", () => ({
  model: {
    withStructuredOutput: (_: unknown, opts: {name: string}) => ({
      invoke: async () => opts.name === "analyze_jd_comprehensive"
        ? { topics: ["RAG", "TypeScript", "Agent"] }
        : { focus: "RAG", searchKeywords: [] },
    }),
    invoke: async () => {
      if (failGeneration) throw new Error("generation failed");
      return { content: "question or report" };
    },
  },
  scoringModel: {
    withStructuredOutput: () => ({
      invoke: async () => {
        const score = scoreQueue.shift();
        if (score === undefined) throw new Error("score queue empty");
        const d = { score, reason: "evidence" };
        return { parsed: {
          dimensions: { accuracy: d, coverage: d, depth: d, practice: d, clarity: d },
          referenceAnswer: "example", strengths: [], weaknesses: [], followUpHint: "hint",
        } };
      },
    }),
  },
  buildScorePrompt: () => "score prompt",
  PASS_SCORE: 7,
  MAX_ROUNDS: 3,
}));

vi.mock("../src/lib/memory.ts", () => ({
  appendSession: vi.fn(),
  getHistorySession: vi.fn(),
  memoryPreview: async () => ({ sessionCount: 0, weaknesses: [] }),
}));

async function runInterview(mode: "practice" | "comprehensive", scores: number[]) {
  scoreQueue = [...scores];
  const graph = buildInterviewGraph(new MemorySaver());
  const config = { configurable: { thread_id: "test" } };
  await graph.invoke({ ...initialInterviewState, mode, jd: "test" }, config);
  const snapshots: InterviewStateType[] = [];
  for (const score of scores) {
    const snapshot = await graph.getState(config);
    expect(snapshot.next).toContain("humanAnswer");
    const values = snapshot.values as InterviewStateType;
    snapshots.push(values);
    if (values.followUp) expect(values.bankRefs).toEqual([]);
    await graph.invoke(new Command({ resume: "answer " + score }), config);
  }
  const finalState = await graph.getState(config);
  expect(finalState.next).toEqual([]);
  expect(finalState.values.report).toBeTruthy();
  expect(finalState.values.scores).toEqual(scores);
  expect(appendSession).toHaveBeenCalledTimes(1);
  return snapshots;
}

describe("面试工作流", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it("三个方向均达标，按当前方向重新检索", async () => {
    const states = await runInterview("comprehensive", [7, 9, 8]);
    expect(states.map(s => s.topicIndex)).toEqual([0, 1, 2]);
    expect(states.map(s => s.bankRefs[0]?.topic)).toEqual(["RAG", "TypeScript", "Agent"]);
  });
  it("持续低分也只追问一次，最多六题", async () => {
    const states = await runInterview("comprehensive", [0, 5, 5, 5, 5, 5]);
    expect(states.map(s => s.topicIndex)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(states.map(s => s.followUp)).toEqual([false,true,false,true,false,true]);
  });
  it("混合分数仅在未达标方向追问", async () => {
    const states = await runInterview("comprehensive", [8, 6, 9, 7]);
    expect(states.map(s => s.topicIndex)).toEqual([0, 1, 1, 2]);
  });
  it("专项达标结束", async () => { await runInterview("practice", [7]); });
  it("专项最多三轮", async () => {
    const states = await runInterview("practice", [2, 4, 6]);
    expect(states.map(s => s.followUp)).toEqual([false,true,true]);
  });
  it("拒绝空白或重复的计划方向", () => {
    for (const topics of [["RAG","rag ","TS"], ["RAG"," ","TS"], ["RAG","TS"]]) {
      expect(ComprehensiveJdSchema.safeParse({topics}).success).toBe(false);
    }
  });
});

async function post(body: object) {
  return POST(new Request("http://localhost/api/interview", {
    method: "POST", body: JSON.stringify(body),
  }));
}

async function lastEvent(body: object) {
  const response = await post(body);
  expect(response.status).toBe(200);
  return JSON.parse((await response.text()).trim().split("\n\n").at(-1)!.slice(6));
}

describe("面试恢复接口", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scoreQueue = [];
    failGeneration = false;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return () => { log.mockRestore(); failGeneration = false; };
  });

  it("恢复当前题、阻止重复提交，并可重读已完成的报告", async () => {
    const { threadId } = (await lastEvent({ action: "start" })).data;
    const resume = { action: "resume", threadId };
    expect((await lastEvent(resume)).data).toMatchObject({ round: 1, rounds: [] });
    scoreQueue = [5, 9];
    const first = { action: "answer", threadId, round: 1, answer: "第一次回答" };
    const results = await Promise.all([post(first), post(first)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    await Promise.all(results.map(r => r.text()));
    expect((await post(first)).status).toBe(409);
    expect((await lastEvent(resume)).data).toMatchObject({
      round: 2, rounds: [{ answer: "第一次回答", evaluation: { score: 5 } }],
    });
    await lastEvent({ ...first, round: 2, answer: "补充" });
    expect((await lastEvent(resume)).data.status).toBe("report");
    expect(appendSession).toHaveBeenCalledTimes(1);
  });

  it("评分失败后使用已保存的回答重试", async () => {
    const { threadId } = (await lastEvent({ action: "start" })).data;
    expect(await lastEvent({ action: "answer", threadId, round: 1, answer: "原文" })).toEqual({ type: "error", message: "本次处理未完成，请稍后重试。" });
    scoreQueue = [9];
    const result = await lastEvent({ action: "resume", threadId });
    expect(result.data).toMatchObject({ status: "report", rounds: [{ answer: "原文" }] });
  });

  it.each([4, 9])("评分 %i 后生成失败，只重试出题或报告", async score => {
    const { threadId } = (await lastEvent({ action: "start" })).data;
    scoreQueue = [score];
    failGeneration = true;
    expect(await lastEvent({ action: "answer", threadId, round: 1, answer: "原文" })).toEqual({ type: "error", message: "本次处理未完成，请稍后重试。" });
    failGeneration = false;
    const result = await lastEvent({ action: "resume", threadId });
    expect(result.data).toMatchObject({
      status: score < 7 ? "question" : "report", rounds: [{ answer: "原文", evaluation: { score } }],
    });
  });

  it("从报告重练使用新线程，分数独立，旧报告保持不变", async () => {
    const { threadId } = (await lastEvent({ action: "start", level: "校招" })).data;
    const retry = { threadId, round: 1 };
    expect((await post({ action: "start", retry })).status).toBe(404);
    scoreQueue = [8, 9];
    const first = await lastEvent({ action: "answer", threadId, round: 1, answer: "第一次" });
    failGeneration = true; // 重练第一题不需要模型重新出题
    const replay = (await lastEvent({ action: "start", retry })).data;
    expect(replay.threadId).not.toBe(threadId);
    expect(replay).toMatchObject({ question: first.data.rounds[0].question, level: "校招", round: 1, bankRefs: [] });
    failGeneration = false;
    const second = await lastEvent({ action: "answer", threadId: replay.threadId, round: 1, answer: "第二次" });
    expect(second.data.rounds).toMatchObject([{ previousScore: 8, evaluation: { score: 9 } }]);
    expect((await lastEvent({ action: "resume", threadId })).data).toEqual(first.data);
  });

  it("历史重练使用本人记录，保留零分，拒绝不存在的题号", async () => {
    vi.mocked(getHistorySession).mockResolvedValue({
      level: "实习", focus: "TS", date: "", report: "原报告", weaknesses: [], scores: [0],
      rounds: [{ round: 1, answer: "不会", question: "泛型是什么？",
        evaluation: { score: 0, strengths: [], weaknesses: [], followUpHint: "" } }],
    });
    const retry = { historyId: "0", round: 1 };
    const replay = (await lastEvent({ action: "start", retry })).data;
    expect(getHistorySession).toHaveBeenCalledWith("local", "0");
    expect(replay.question).toBe("泛型是什么？");
    expect((await post({ action: "start", retry: { ...retry, round: 2 } })).status).toBe(404);
    scoreQueue = [8];
    const result = await lastEvent({ action: "answer", threadId: replay.threadId, round: 1, answer: "新答" });
    expect(result.data.rounds[0].previousScore).toBe(0);
  });

  it("保存失败时仍可取回报告及保存失败提示", async () => {
    vi.mocked(appendSession).mockRejectedValueOnce(new Error("write failed"));
    const { threadId } = (await lastEvent({ action: "start" })).data;
    scoreQueue = [8];
    const result = await lastEvent({ action: "answer", threadId, round: 1, answer: "回答" });
    expect(result.data).toMatchObject({ status: "report", reportSaved: false });
    expect((await lastEvent({ action: "resume", threadId })).data).toEqual(result.data);
  });

  it("存档不存在时返回 404，并释放锁", async () => {
    for (let i = 0; i < 2; i++) {
      expect((await post({ action: "resume", threadId: "missing" })).status).toBe(404);
    }
  });
});
