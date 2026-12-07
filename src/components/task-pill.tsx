// Shared task pills — status and priority are separate facts, shown
// in separate pills. Status never shows priority (a high-priority
// open task is "Open", not "High priority").
import { StatusPill } from "@/components/design-system";

export function taskPill(status: string) {
  if (status === "done") return <StatusPill variant="success">Done</StatusPill>;
  if (status === "in-progress") return <StatusPill variant="info">In progress</StatusPill>;
  return <StatusPill variant="neutral">Open</StatusPill>;
}

export function priorityPill(priority: string) {
  if (priority === "urgent") return <StatusPill variant="danger">Urgent</StatusPill>;
  if (priority === "high") return <StatusPill variant="warning">High</StatusPill>;
  if (priority === "low") return <StatusPill variant="neutral">Low</StatusPill>;
  return <StatusPill variant="neutral">Medium</StatusPill>;
}
