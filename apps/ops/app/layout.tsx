import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "./ops.css";

export const metadata: Metadata = {
  title: "Folio Ops · 时光视觉工作台",
  description: "制作剧集海报、查看视觉画廊与角色试聊转化。",
};

const themeScript = `try { const t = localStorage.getItem('folio-ops:theme'); document.documentElement.classList.toggle('dark', t === 'dark' || (!t && matchMedia('(prefers-color-scheme: dark)').matches)); } catch {}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>{children}</body>
    </html>
  );
}
