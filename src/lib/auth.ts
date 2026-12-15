// 登录与多用户隔离（S9）：
//   仅当配置了 DATABASE_URL 时启用；本地无数据库模式不需要登录（固定单用户 "local"）。
// 实现方式：users 表存用户名 + scrypt 加盐哈希密码；auth_sessions 表存随机会话 token（服务端可撤销），
// 浏览器只拿一个 HttpOnly Cookie 存 token。密码明文和 token 都不进前端代码。

import "dotenv/config";
import crypto from "node:crypto";
import type pg from "pg";
import { getPool, hasDatabase } from "./db.ts";

export interface AuthUser {
  id: number;
  username: string;
}

export const LOCAL_USER_ID = "local";
export const SESSION_COOKIE = "interview_session";
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;

// ---------- 建表 ----------
let authTablesReady: Promise<void> | undefined;
export function ensureAuthTables(pool: pg.Pool): Promise<void> {
  if (!authTablesReady) {
    authTablesReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id serial PRIMARY KEY,
          username text NOT NULL UNIQUE,
          password_hash text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS auth_sessions (
          token text PRIMARY KEY,
          user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at timestamptz NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    })().catch((err) => {
      authTablesReady = undefined;
      throw err;
    });
  }
  return authTablesReady;
}

// ---------- 密码哈希：scrypt + 随机盐（Node 自带，无需额外依赖） ----------
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

// ---------- 用户 ----------
export type AuthResult = { ok: true; user: AuthUser } | { ok: false; error: string };

export async function registerUser(usernameRaw: string, password: string): Promise<AuthResult> {
  const username = usernameRaw.trim();
  if (username.length < 2 || username.length > 20) {
    return { ok: false, error: "用户名需要 2-20 个字符" };
  }
  if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]+$/.test(username)) {
    return { ok: false, error: "用户名只能用字母、数字、下划线或中文" };
  }
  if (password.length < 6 || password.length > 72) {
    return { ok: false, error: "密码长度需要 6-72 位" };
  }

  const pool = getPool();
  if (!pool) return { ok: false, error: "当前是本地模式，不需要注册账号" };
  await ensureAuthTables(pool);

  try {
    const result = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id, username`,
      [username, hashPassword(password)]
    );
    return { ok: true, user: { id: result.rows[0].id as number, username: String(result.rows[0].username) } };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "23505") return { ok: false, error: "用户名已被注册，换一个或直接登录" };
    throw err;
  }
}

export async function verifyLogin(usernameRaw: string, password: string): Promise<AuthUser | null> {
  const pool = getPool();
  if (!pool) return null;
  await ensureAuthTables(pool);

  const result = await pool.query(
    `SELECT id, username, password_hash FROM users WHERE username = $1`,
    [usernameRaw.trim()]
  );
  const row = result.rows[0];
  if (!row) return null;
  if (!verifyPassword(password, String(row.password_hash))) return null;
  return { id: row.id as number, username: String(row.username) };
}

// ---------- 会话 ----------
export async function createSession(userId: number): Promise<{ token: string; maxAge: number }> {
  const pool = getPool();
  if (!pool) throw new Error("数据库未配置");
  await ensureAuthTables(pool);

  const token = crypto.randomBytes(32).toString("hex");
  await pool.query(
    `INSERT INTO auth_sessions (token, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))`,
    [token, userId, SESSION_TTL_DAYS]
  );
  // 顺手清掉过期会话，避免表无限增长
  await pool.query(`DELETE FROM auth_sessions WHERE expires_at < now()`);
  return { token, maxAge: SESSION_TTL_SECONDS };
}

export async function getUserByToken(token: string): Promise<AuthUser | null> {
  const pool = getPool();
  if (!pool) return null;
  await ensureAuthTables(pool);

  const result = await pool.query(
    `SELECT u.id, u.username
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now()`,
    [token]
  );
  const row = result.rows[0];
  return row ? { id: row.id as number, username: String(row.username) } : null;
}

export async function revokeSession(token: string): Promise<void> {
  const pool = getPool();
  if (!pool) return;
  await ensureAuthTables(pool);
  await pool.query(`DELETE FROM auth_sessions WHERE token = $1`, [token]);
}

// ---------- 请求 / Cookie 辅助 ----------
export function parseSessionToken(request: Request): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === SESSION_COOKIE) {
      return part.slice(idx + 1).trim();
    }
  }
  return undefined;
}

export function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return request.url.startsWith("https://");
}

export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

// 从请求里解析当前登录用户（未登录返回 null；本地模式也返回 null，调用方按 hasDatabase 判断是否需要登录）
export async function getRequestUser(request: Request): Promise<AuthUser | null> {
  if (!hasDatabase) return null;
  const token = parseSessionToken(request);
  if (!token) return null;
  try {
    return await getUserByToken(token);
  } catch (err) {
    console.error("[auth] 查询登录态失败:", err);
    return null;
  }
}
