// Server-action helpers — one funnel for every mutation.
// NEXT_REDIRECT errors are rethrown (a redirect swallowed into a generic
// failure state breaks the flow and can double-submit — OneDocket 4b
// BUG 2). Permission/tenant errors become plain-words field errors;
// anything else becomes a generic failure (never leak internals).
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { PermissionDeniedError } from "./permissions";
import { TenantAccessError } from "./access";

export interface ActionState {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
}

export function toActionState(error: unknown): ActionState {
  if (isRedirectError(error)) throw error;
  if (error instanceof PermissionDeniedError || error instanceof TenantAccessError) {
    return { ok: false, message: error.message };
  }
  if (error instanceof Error) {
    return { ok: false, message: error.message };
  }
  return { ok: false, message: "Something went wrong. Try again." };
}

export function okState(message: string): ActionState {
  return { ok: true, message };
}
