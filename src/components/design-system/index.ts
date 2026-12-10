// Shared design system — registry barrel. Apps copy these files
// into their own tree (registry = source of truth, app copy = working
// copy) and import from the app-local copy.
export { cn } from "./cn";
export {
  MOTION_STORAGE_KEY,
  applyMotionPreference,
  getReducedMotion,
  isLowEndDevice,
  setMotionPreference,
  useReducedMotion,
} from "./use-reduced-motion";
export { NumberTicker } from "./number-ticker";
export { AnimatedCircularProgress } from "./animated-circular-progress";
export { AnimatedList } from "./animated-list";
export { KpiCard } from "./kpi-card";
export { ChartCard } from "./chart-card";
export { DataTable } from "./data-table";
export { StatusPill, type StatusVariant } from "./status-pill";
export { Skeleton } from "./skeleton";
export { NextBestAction, type NextAction } from "./next-best-action";
export { Sparkline } from "./sparkline";
export { BarList, type BarListItem } from "./bar-list";
export { Dialog, ConfirmDialog } from "./dialog";
export { Timeline, type TimelineItem } from "./timeline";
export { MonthCalendar, type CalendarMarker } from "./calendar";
export { AiRecommendation, type AiDecision } from "./ai-recommendation";
export { Toast, ToastStack, type ToastItem, type ToastTone } from "./toast";
export { ActionMenu, type ActionMenuItem } from "./action-menu";
