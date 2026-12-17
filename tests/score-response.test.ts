import { expect, it, vi } from "vitest";
import { evaluateAnswer } from "../src/lib/scoring.ts";

// 只替换 HTTP 传输，保留 DeepSeek 消息转换和 LangChain 结构化解析。
const transport = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/model.ts", async () => {
  const { ChatDeepSeek } = await import("@langchain/deepseek");
  return {
    scoringModel: new ChatDeepSeek({
      model: "deepseek-chat", apiKey: "offline", maxRetries: 0,
      configuration: { fetch: transport },
    }),
    buildScorePrompt: () => "test",
  };
});

const d = { score: 9, reason: "正确" };
const score = {
  dimensions: { accuracy: d, coverage: d, depth: d, practice: d, clarity: { ...d, score: 8 } },
  referenceAnswer: "type A = { x: string }", strengths: [], weaknesses: [], followUpHint: "如何扩展？",
};
const valid = JSON.stringify(score);
function reply(args: string) {
  transport.mockReset().mockResolvedValueOnce(Response.json({
    id: "test", model: "deepseek-chat", object: "chat.completion", created: 1,
    choices: [{ index: 0, finish_reason: "tool_calls", message: {
      role: "assistant", content: null,
      tool_calls: [{ id: "test", type: "function", function: { name: "score_answer", arguments: args } }],
    } }],
  }));
}

it.each(["", "}", "}  \n"])("有效评分及单个多余括号均只调用一次 %j", async suffix => {
  reply(valid + suffix);
  const result = await evaluateAnswer("问题", "回答");
  expect(result).toMatchObject({ ...score, score: 8.9 });
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([valid.slice(0, -1), valid + "}}", valid + valid, '{"dimensions":{}}}', valid.replace('"score":9','"score":99') + "}"])(
  "拒绝截断、拼接或字段异常的结果 %#", async args => {
    reply(args);
    await expect(evaluateAnswer("问题", "回答")).rejects.toThrow("评分结果格式异常");
  }
);
