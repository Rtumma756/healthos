// Shared task status pill — one place for the status + priority rule
// (done > urgent > high > in-progress > open), used by the task list,
// task detail, and facility detail.
import { StatusPill } from "@/components/design-system";

export function taskPill(status: string, priority: string) {
  if (status === "done") return <StatusPill variant="success">Done</StatusPill>;
  if (priority === "urgent") return <StatusPill variant="danger">Urgent</StatusPill>;
  if (priority === "high") return <StatusPill variant="warning">High priority</StatusPill>;
  if (status === "in-progress") return <StatusPill variant="info">In progress</StatusPill>;
  return <StatusPill variant="neutral">Open</StatusPill>;
}
