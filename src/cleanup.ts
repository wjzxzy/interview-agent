// 手动清理过期的 checkpoint 存档：npm run cleanup [-- 天数]
// 默认按环境变量 CHECKPOINT_RETENTION_DAYS（7 天）；命令行参数优先，例如 npm run cleanup -- 30

import "dotenv/config";
import { getPool, hasDatabase } from "./lib/db.ts";
import { cleanupExpiredThreads, retentionDays } from "./lib/cleanup.ts";

if (!hasDatabase) {
  console.log("未配置 DATABASE_URL：本地内存模式没有需要清理的 checkpoint。");
  process.exit(0);
}

const pool = getPool();
if (!pool) {
  console.error("DATABASE_URL 已配置但连接池创建失败");
  process.exit(1);
}

const argDays = Number(process.argv[2]);
const days = Number.isFinite(argDays) && argDays > 0 ? argDays : retentionDays();

try {
  const { threads } = await cleanupExpiredThreads(pool, days);
  console.log(`已清理 ${threads} 个超过 ${days} 天未活动的面试存档（checkpoints / writes / blobs）。`);
} finally {
  await pool.end();
}
