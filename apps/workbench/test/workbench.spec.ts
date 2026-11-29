import { test, expect } from "@playwright/test";

const FROZEN_NOW = 1795570200000; // 2026-11-25T09:30:00+08:00

test.beforeEach(async ({ page }, testInfo) => {
  const theme = testInfo.project.name.includes("dark") ? "dark" : "light";
  await page.addInitScript(
    ([fixed, t]) => {
      Date.now = () => fixed as number;
      try {
        localStorage.clear();
        localStorage.setItem("folio-theme", t as string);
      } catch {
        /* private mode */
      }
    },
    [FROZEN_NOW, theme] as const,
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test.describe("Workbench 功能路径", () => {
  test("五页导航：侧边栏切换 + hash 路由", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".wb-page-title")).toHaveText("今日简报");

    const nav = [
      [/决策收件箱/, "决策收件箱", "#/workbench/inbox"],
      [/作品知识/, "作品知识", "#/workbench/knowledge"],
      [/执行记录/, "执行记录", "#/workbench/activity"],
      [/AI 工作区/, "AI 工作区", "#/workbench/chat"],
    ] as const;
    for (const [label, title, hash] of nav) {
      await page.getByRole("link", { name: label }).click();
      await expect(page).toHaveURL(new RegExp(hash.replace("/", "\\/") + "$"));
      await expect(page.locator(".wb-page-title")).toHaveText(title);
    }
  });

  test("今日简报：KPI / 风险 / 推荐行动渲染，风险可跳转收件箱", async ({ page }) => {
    await page.goto("/#/workbench/today");
    await expect(page.locator(".wb-page-title")).toHaveText("今日简报");
    await expect(page.getByText("核心指标")).toBeVisible();
    await expect(page.getByText("风险与异常")).toBeVisible();
    await expect(page.getByText("AI 推荐行动")).toBeVisible();
    // KPI 不允许假 0：缺数据显示 N/A
    await expect(page.locator(".wb-kpi-grid")).toBeVisible();
    // 风险行 → 收件箱（上下文传递：decision_id 路由参数）
    await page.locator(".wb-risk-row .wb-btn").first().click();
    await expect(page).toHaveURL(/#\/workbench\/inbox\?decision_id=/);
    await expect(page.locator(".wb-page-title")).toHaveText("决策收件箱");
  });

  test("决策收件箱：批准流（Dialog 确认 → 状态机 → 已批准）", async ({ page }) => {
    await page.goto("/#/workbench/inbox");
    await page.locator(".wb-decision-item").first().click();
    await expect(page.locator(".wb-detail-title")).toBeVisible();

    await page.getByRole("button", { name: "批准", exact: true }).click();
    await expect(page.getByRole("heading", { name: "确认批准" })).toBeVisible();
    await page.getByRole("button", { name: "确认批准" }).click();
    // 提交后刷新：状态 Pill 变为已批准
    await expect(page.locator(".wb-detail").getByText("已批准")).toBeVisible({ timeout: 5000 });
  });

  test("作品知识：行点击打开作品 Drawer（三段式画像）", async ({ page }) => {
    await page.goto("/#/workbench/knowledge");
    const work = page.getByRole("button", { name: "葬送的芙莉莲 第二季", exact: true });
    await work.focus();
    await work.press("Enter");
    await expect(page.locator(".wb-drawer")).toBeVisible();
    // 三段式：知识画像（完整度+一句话）→ 知识资产 → 缺口结构/分组明细
    await expect(page.locator(".wb-profile-pct")).toBeVisible();
    await expect(page.locator(".wb-drawer").getByText("知识资产")).toBeVisible();
    await expect(page.locator(".wb-drawer").getByText("缺口结构 · 8 项")).toBeVisible();
    await expect(page.locator(".wb-drawer").getByText("第 6–8 集暂无已验证的分集内容。")).toBeVisible();
    await expect(page.locator(".wb-gap-group").first()).toBeVisible();
    await expect(page.locator(".wb-gap-row").first()).toBeVisible();
  });

  test("执行记录：详情含 Usage（耗时/Token/成本）", async ({ page }) => {
    await page.goto("/#/workbench/activity");
    await page.locator(".wb-run-item").first().click();
    await expect(page.locator(".wb-usage-grid")).toBeVisible();
    await expect(page.locator(".wb-usage-grid").getByText("成本")).toBeVisible();
    await expect(page.getByText("回放执行过程")).toBeVisible();
  });

  test("AI 工作区：建议网格 → 流式生成 → 停止 → 已停止", async ({ page }) => {
    // 需要真实流式过程（reducedMotion 下 AgentMessage 会瞬时完成，停止控件不出现）
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/#/workbench/chat");
    await expect(page.getByText("从一句业务语言开始")).toBeVisible();
    await page.locator(".wb-suggest", { hasText: "生成执行计划" }).click();

    // 用户气泡 + 停止控件出现（编排开始）
    await expect(page.locator(".wb-user-msg")).toBeVisible();
    // 流式期间按钮随内容下移且节点可能被替换，直接派发点击
    await page.getByRole("button", { name: "停止生成" }).dispatchEvent("click");
    await expect(page.getByText("已停止")).toBeVisible();
    await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  });

  test("全局 PromptBar：任意页面发送意图 → 跳转 chat 并生成", async ({ page }) => {
    await page.goto("/#/workbench/knowledge");
    const prompt = page.locator(".wb-prompt textarea, .wb-prompt [contenteditable], .wb-prompt input").first();
    await prompt.click();
    await prompt.fill("评估全库知识覆盖");
    await prompt.press("Enter");
    await expect(page).toHaveURL(/#\/workbench\/chat/);
    await expect(page.locator(".wb-user-msg").first()).toBeVisible();
  });
});
