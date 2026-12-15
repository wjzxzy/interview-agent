// 根布局（layout）：包住所有页面的外壳，Next.js 会把每个页面的内容放进 children 位置。
// 这里的文件用 .tsx 后缀，因为里面写了 JSX（在 TS 里直接写类似 HTML 的标签）。

import type { ReactNode } from "react";
import "./globals.css"; // 引入全局样式（普通 CSS 文件），类名在 page.tsx 里使用

export const metadata = {
  title: "AI 模拟面试官",
  description: "基于 LangGraph + DeepSeek 的多 Agent 模拟面试与能力评估",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
