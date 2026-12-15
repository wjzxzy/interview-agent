// 数据库连接（可选）：配置了环境变量 DATABASE_URL 才启用 Postgres；
// 没配就自动退回本地模式（MemorySaver 存档 + data/memory.json 文件存储），本地开发零依赖。
//
// 支持两种 Postgres：
//   本机/内网：postgresql://postgres:postgres@localhost:5432/interview   （不加 SSL）
//   托管云数据库（Neon / Supabase / Vercel Postgres）：
//     postgresql://user:pass@host/db?sslmode=require                     （自动开启 SSL）

import "dotenv/config";
import pg from "pg";

const connectionString = process.env.DATABASE_URL?.trim();

export const hasDatabase = Boolean(connectionString);

let pool: pg.Pool | undefined;

// 懒创建连接池：全进程共用一个（连接池 = 复用一批数据库连接，避免每次查询都重新握手）
export function getPool(): pg.Pool | null {
  if (!connectionString) return null;

  if (!pool) {
    const isLocal = /(^|@)(localhost|127\.0\.0\.1)(:|\/|$)/.test(connectionString);
    const enableSsl = !isLocal && !connectionString.includes("sslmode=disable");

    pool = new pg.Pool({
      connectionString,
      max: 5, // 一个进程最多同时开 5 个连接，Serverless 环境下够用且省资源
      // 云数据库自签/中间证书场景下用 rejectUnauthorized:false；只加密不校验证书链
      ssl: enableSsl ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pool;
}
