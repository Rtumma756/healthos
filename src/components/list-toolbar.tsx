// Single-toolbar row (Azure DevOps Boards/Backlogs pattern): one compact
// row holding search + filter dropdowns + primary action, with the count
// inline. No stacked filter rows, no stats strip. Server-side filtering
// via GET query params — every control in the form resubmits together,
// so existing filters keep working; selects apply on change.
//
// B-1 (Dec 8 fix round): the search controls live in a <form>, but the
// `action` slot must NOT — a page may pass a form of its own there
// (notifications passes an ActionForm for "Mark all as read"), and
// nested <form>s are invalid HTML: the browser drops the inner form
// tag, so the button submits the outer GET search form instead of its
// own action (and React raises a #418 hydration error). The action,
// count, extra and clear link therefore render as siblings of the
// form inside one outer flex row, so the row looks exactly as before
// with no form nesting anywhere.
"use client";

import { useRef, type ReactNode } from "react";

export interface ToolbarFilter {
  name: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
}

export function ListToolbar({
  searchPlaceholder = "Search",
  searchValue = "",
  filters = [],
  count,
  action,
  extra,
  clearHref,
}: {
  searchPlaceholder?: string;
  searchValue?: string;
  filters?: ToolbarFilter[];
  /** Inline count, e.g. "5 tasks". Rendered at the right end of the row. */
  count?: string;
  /** Primary action (link/button) — the "New" of the ADO pattern. */
  action?: ReactNode;
  /** Extra inline content at the right end (e.g. a status pill). */
  extra?: ReactNode;
  /** Shown when any filter/search is active; clears all params. */
  clearHref?: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <form ref={formRef} method="get" className="flex min-w-0 flex-1 flex-wrap items-center gap-2" role="search">
        <input
          type="search"
          name="q"
          defaultValue={searchValue}
          placeholder={searchPlaceholder}
          aria-label="Search"
          className="min-h-10 min-w-0 flex-1 basis-44 rounded-md border border-border bg-white px-3 py-2 text-sm"
        />
        {filters.map((f) => (
          <select
            key={f.name}
            name={f.name}
            defaultValue={f.value}
            aria-label={f.label}
            onChange={() => formRef.current?.requestSubmit()}
            className="min-h-10 max-w-full rounded-md border border-border bg-white px-3 py-2 text-sm"
          >
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ))}
        <button
          type="submit"
          className="inline-flex min-h-10 cursor-pointer items-center justify-center rounded-md border border-border bg-white px-3 py-2 text-sm font-semibold text-ink hover:bg-muted-surface"
        >
          Search
        </button>
      </form>
      {action}
      {count ? <span className="ml-auto text-sm text-ink-2">{count}</span> : null}
      {extra}
      {clearHref ? (
        <a href={clearHref} className="text-sm font-semibold text-accent">
          Clear
        </a>
      ) : null}
    </div>
  );
}
