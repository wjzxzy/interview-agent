// 模型与全局常量：全项目只在这里创建一次 DeepSeek 模型，其他文件 import 使用。

import "dotenv/config";
import { ChatDeepSeek } from "@langchain/deepseek";

export const model = new ChatDeepSeek({
  model: "deepseek-chat",
  temperature: 0.3,
});

export const MAX_ROUNDS = 3; // 最多面几轮，防止无限追问
export const PASS_SCORE = 7; // 过关分数线
