import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // 单测全部离线：强制清空 DATABASE_URL（避免读到本地 .env 连真实数据库），
    // DEEPSEEK_API_KEY 给占位值（模型对象构造需要，但单测不会真的发请求）
    env: {
      DATABASE_URL: "",
      DEEPSEEK_API_KEY: "test-dummy-key",
    },
  },
});
