// AiRecommendation — custom (brief §6: AI-generated recommendations
// requiring human review). No such component existed in the registry or
// the app (NextBestAction lists actions; it does not gate an AI
// suggestion behind a human decision). Rules enforced by construction:
// the suggestion is labelled "AI suggestion" with its source and a
// confidence figure in words; nothing is applied automatically — the
// only way forward is an explicit Approve or Reject, and the decision
// is shown afterwards as a text status pill. The component never calls
// an API and never auto-advances.
"use client";

import type { ReactNode } from "react";
import { StatusPill } from "./status-pill";
import { cn } from "./cn";

export type AiDecision = "pending" | "approved" | "rejected";

export function AiRecommendation({
  title,
  summary,
  rationale,
  source,
  confidence,
  decision = "pending",
  onApprove,
  onReject,
  busy = false,
  className,
}: {
  title: ReactNode;
  summary: ReactNode;
  rationale?: ReactNode;
  /** Where the suggestion came from, e.g. "Genie — handover notes". */
  source?: string;
  /** 0–100; rendered as text ("Confidence: 72%"), never a bare bar. */
  confidence?: number;
  decision?: AiDecision;
  onApprove?: () => void;
  onReject?: () => void;
  busy?: boolean;
  className?: string;
}) {
  const decided = decision !== "pending";
  return (
    <article className={cn("ds-card", "ds-ai-rec", className)} aria-label="AI recommendation awaiting review">
      <div className="ds-ai-rec-head">
        <span className="ds-ai-rec-badge">AI suggestion — needs human review</span>
        {decided ? (
          <StatusPill variant={decision === "approved" ? "success" : "danger"}>
            {decision === "approved" ? "Approved by reviewer" : "Rejected by reviewer"}
          </StatusPill>
        ) : (
          <StatusPill variant="warning">Awaiting review</StatusPill>
        )}
      </div>
      <h3 className="ds-ai-rec-title">{title}</h3>
      <p className="ds-ai-rec-summary">{summary}</p>
      {rationale ? <p className="ds-ai-rec-rationale">{rationale}</p> : null}
      <p className="ds-ai-rec-meta">
        {source ? <span>Source: {source}</span> : null}
        {confidence !== undefined ? <span>Confidence: {confidence}%</span> : null}
      </p>
      {!decided ? (
        <div className="ds-dialog-actions">
          <button type="button" className="ds-btn ds-btn-secondary" onClick={onReject} disabled={busy}>
            Reject
          </button>
          <button type="button" className="ds-btn ds-btn-primary" onClick={onApprove} disabled={busy}>
            {busy ? "Saving…" : "Approve"}
          </button>
        </div>
      ) : (
        <p className="ds-ai-rec-decided">
          This suggestion was {decision === "approved" ? "approved" : "rejected"} by a human reviewer. Nothing
          was applied automatically.
        </p>
      )}
    </article>
  );
}
