import { describe, expect, it } from "vitest";
import {
  clearSessionCookie,
  getRequestUser,
  hashPassword,
  isSecureRequest,
  parseSessionToken,
  registerUser,
  sessionCookie,
  verifyLogin,
  verifyPassword,
} from "../src/lib/auth.ts";

describe("密码哈希", () => {
  it("同一密码每次哈希不同（随机盐），格式为 salt:hash", () => {
    const a = hashPassword("test123456");
    const b = hashPassword("test123456");
    expect(a).not.toBe(b);
    expect(a.split(":")).toHaveLength(2);
    expect(a.split(":")[1]).toMatch(/^[0-9a-f]{128}$/);
  });

  it("正确密码校验通过，错误密码/损坏数据不通过", () => {
    const stored = hashPassword("test123456");
    expect(verifyPassword("test123456", stored)).toBe(true);
    expect(verifyPassword("test123457", stored)).toBe(false);
    expect(verifyPassword("test123456", "not-a-valid-format")).toBe(false);
  });
});

describe("注册参数校验（无数据库模式下也在校验后才判断环境）", () => {
  it("用户名太短 / 太长 / 含非法字符被拒绝", async () => {
    expect((await registerUser("a", "test123456")).ok).toBe(false);
    expect((await registerUser("a".repeat(21), "test123456")).ok).toBe(false);
    expect((await registerUser("bad name!", "test123456")).ok).toBe(false);
  });

  it("密码少于 6 位被拒绝", async () => {
    const r = await registerUser("tester", "123");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("密码长度");
  });

  it("本地模式无数据库时，合法参数返回“本地模式”提示而不是崩溃", async () => {
    const r = await registerUser("tester", "test123456");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("本地模式");
    expect(await verifyLogin("tester", "test123456")).toBeNull();
    expect(await getRequestUser(new Request("http://localhost/api/auth/me"))).toBeNull();
  });
});

describe("Cookie 与请求辅助", () => {
  it("parseSessionToken 能从 Cookie 头里取出会话 token", () => {
    const req = new Request("http://localhost/api/interview", {
      headers: { cookie: "foo=bar; interview_session=abc123; other=x" },
    });
    expect(parseSessionToken(req)).toBe("abc123");
    expect(parseSessionToken(new Request("http://localhost/"))).toBeUndefined();
  });

  it("sessionCookie 带 HttpOnly / SameSite=Lax，Secure 按请求协议决定", () => {
    const httpCookie = sessionCookie("tok", 3600, false);
    expect(httpCookie).toContain("interview_session=tok");
    expect(httpCookie).toContain("HttpOnly");
    expect(httpCookie).toContain("SameSite=Lax");
    expect(httpCookie).not.toContain("Secure");
    expect(sessionCookie("tok", 3600, true)).toContain("Secure");
  });

  it("clearSessionCookie 立即过期", () => {
    expect(clearSessionCookie(false)).toContain("Max-Age=0");
  });

  it("isSecureRequest 识别反向代理的 x-forwarded-proto", () => {
    const httpsReq = new Request("http://localhost/api/auth/login", {
      headers: { "x-forwarded-proto": "https" },
    });
    expect(isSecureRequest(httpsReq)).toBe(true);
    expect(isSecureRequest(new Request("https://example.com/"))).toBe(true);
    expect(isSecureRequest(new Request("http://localhost:3000/"))).toBe(false);
  });
});
