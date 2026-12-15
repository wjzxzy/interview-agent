// S0：用 TypeScript 调一次 DeepSeek，确认环境和 API key 都通了。
// 每行上面的注释是给 0 基础看的说明，看完可以删掉注释自己重写一遍。

import "dotenv/config"; // 读取项目根目录 .env 里的变量，放进 process.env
import { ChatDeepSeek } from "@langchain/deepseek"; // 从包里取出 DeepSeek 的聊天模型类

// 定义一个“配置对象”的类型：告诉 TS 这个对象必须长这样，写错字段名会直接报错
interface HelloConfig {
  role: string;
  temperature: number;
}

// const 声明一个不会再被重新赋值的变量；: HelloConfig 是类型标注
const config: HelloConfig = {
  role: "大模型应用开发实习生",
  temperature: 0.9, // 0 最稳定、1 最发散，面试官评分这类任务要偏低
};

// new 创建一个模型实例，后面所有请求都通过这个对象发出
const model = new ChatDeepSeek({
  model: "deepseek-chat",
  temperature: config.temperature,
});

// 反引号包起来的字符串叫模板字符串，${} 里可以直接塞变量
const prompt = `你正在面试「${config.role}」岗位。用一句话做一个开场白。`;

// await 表示“等这一步异步结果回来再往下走”，和 Python 的 await 一样
const reply = await model.invoke(prompt);

// 模型返回的是一个消息对象，content 字段里才是真正的文本
console.log("模型回复：", reply.content);

// usage_metadata 是这次调用的 token 用量（token = 模型计费的最小单位）
console.log("token 用量：", reply.usage_metadata);
