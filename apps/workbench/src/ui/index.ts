/**
 * UI 基座层（Base Layer）—— 项目对 @ui-sdk 的唯一入口。
 *
 * 规则：
 * 1. 业务代码（features/）与设计系统组件（components/）只允许从 `@/ui`
 *    导入底层 primitive，禁止直接 import "@ui-sdk/*"。
 * 2. 新增 primitive 时在此显式 re-export（刻意收敛 API 面，而非全量透传），
 *    使 ui-sdk 升级/替换时的影响面可控、可审计。
 * 3. 本层不做样式封装：样式归各组件的 CSS Module（token 驱动）。
 *    本层只做「选型 + 统一入口」。
 *
 * 由 `pnpm lint:base`（scripts/check-base-imports.mjs）机械性保证。
 */

// —— 悬浮预览（ToolCall diff 卡等）——
export {
  HoverCard,
  HoverCardArrow,
  HoverCardContent,
  HoverCardTrigger,
} from "@ui-sdk/react/hover-card";

// —— 页签（InsightCards pager、后续功能页签）——
export {
  Tabs,
  TabsIndicator,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@ui-sdk/react/tabs";

// —— 开关（主题切换、设置项）——
export { Switch, SwitchThumb } from "@ui-sdk/react/switch";

// —— 滚动区（侧边栏、长列表）——
export {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaCorner,
  ScrollAreaScrollbar,
  ScrollAreaScrollToEnd,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";

// —— 模态确认（审批最终确认等）——
export {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";

// —— 抽屉（作品详情 / 证据详情）——
export {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerOutlet,
  DrawerTitle,
} from "@ui-sdk/react/drawer";

// —— 菜单（会话切换、过滤器）——
export {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";
