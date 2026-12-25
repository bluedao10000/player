import Link from "next/link";
import { HarnessDesk } from "@/components/site/HarnessDesk";

export default function HarnessPage() {
  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: "24px 20px" }}>
      <div style={{ marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Link href="/" style={{ fontSize: 14, textDecoration: "underline" }}>
          ← 返回 Folio Ops 工作台
        </Link>
        <span style={{ fontSize: 12, opacity: 0.7 }}>受保护内部面板 · 不对公开 reader 暴露</span>
      </div>
      <HarnessDesk />
    </main>
  );
}
