# HealthOS — Token Verification (Stage A, redesign/design-system-migration)

Dec 10, 2026. Every proposed token from the user brief (§2) was checked
against the codebase before being applied. Contrast ratios were computed
with the WCAG relative-luminance formula (script in `/tmp/contrast.mjs`,
re-runnable); the bar is **4.5:1 for normal text** (3:1 for large text /
non-text UI). "Old value" is what the token was on `main` @ f4f5ae3.

## Verdicts

| # | Token (brief §2) | Proposed | Contrast (measured) | Verdict | Applied value / adaptation |
|---|---|---|---|---|---|
| 1 | Primary background | `#FFFFFF` | — (surface) | **Adopted as proposed** | `--bg-page: #FFFFFF` (was `#f6f7f9` grey). `--color-page: #FFFFFF` in `@theme`. |
| 2 | Secondary background | `#EFF7FF` | `#0B2348` on it 14.40:1; `#0068F5` on it 4.52:1; `#5b6577` on it 5.44:1 | **Adopted as proposed** | `--bg-muted: #EFF7FF` (was `#f2f4f7`); `--brand-accent-tint: #EFF7FF` (was `#e6f4f1`); `--color-muted-surface / --color-accent-tint: #EFF7FF`. |
| 3 | Primary blue | `#0068F5` | On white 4.89:1; white on it 4.89:1 | **Adopted as proposed** | `--brand-accent: #0068F5` (was teal `#0e6b62`, 6.37:1). See rationale below. Hover `--brand-accent-hover: #0057D2` (6.38:1; white on it 6.38:1) — a darker blue, not the old teal-dark `#0b564e`. |
| 4 | Deep navy | `#0B2348` | On white 15.58:1; white on it 15.58:1; on `#EFF7FF` 14.40:1; on mint `#DCFCE7` 14.18:1 | **Adopted as proposed** | `--brand-navy: #0B2348` (was `#1b2a4a`); new `--color-navy: #0B2348`. Headings / dark text. |
| 5 | Soft teal | `#14B8A6` | On white 2.49:1; white on it 2.49:1 — **FAILS as text and as a button background** | **Adopted with adaptation** | Kept as `--accent-teal: #14B8A6` / `--color-teal` for **fills, icons and decorative accents only**, always paired with navy text (`#0B2348` on `#14B8A6` = 6.26:1). Teal **text** must use `--accent-teal-text: #0b564e` (8.55:1 on white — the old teal-dark, retained for this purpose). Never use `#14B8A6` as text or as a white-text button. |
| 6 | Mint green | `#DCFCE7` | `#0B2348` on it 14.18:1; `#177245` on it 5.42:1; `#0068F5` on it 4.45:1 (just under — do not pair blue text on mint) | **Adopted as proposed** | New `--mint: #DCFCE7` / `--color-mint`. Success-tint fill only; text on it is navy or `--success #177245`. It does **not** replace `--success-bg #e6f4ec`. |
| 7 | Border | `#DCE7F2` | — (non-text) | **Adopted as proposed** | `--border: #DCE7F2` (was `#d9dee6`); `--brand-accent-tint-border: #DCE7F2` (was `#bfe0d8`); `--color-border: #DCE7F2`. |
| 8 | Secondary text | `#64748B` | On white 4.76:1 ✓; **on `#EFF7FF` 4.40:1 — FAILS** the 4.5:1 bar on the secondary background | **Adopted with adaptation** | `#64748B` is kept as `--text-slate` for **white surfaces only**. The working `--text-secondary` token **stays `#5b6577`** (5.88:1 on white, 5.44:1 on `#EFF7FF` — passes on both surfaces). Secondary text on any ice-blue (`#EFF7FF`) surface must use `#5b6577`, never `#64748B`. |
| 9 | Warning | `#F59E0B` | On white 2.15:1; white on it 2.15:1 — **FAILS as text** (as flagged in the brief) | **Adopted with adaptation** | Kept as `--warning-fill: #F59E0B` for **fills / icons only**, always paired with dark text (`#0B2348` on `#F59E0B` = 7.25:1) or a text label. Warning **text** stays `--warning: #8a5a00` (5.93:1 on white, 5.36:1 on `#fdf3d7`). "Status never colour alone" is unchanged. |
| 10 | Error | `#DC2626` | On white 4.83:1; white on it 4.83:1 | **Adopted as proposed** | `--danger: #DC2626` (was `#b42318`, 6.57:1 — also passed; the change is palette alignment, not a contrast fix). `--danger-bg #fdecea` unchanged. |
| 11 | (existing) Success | `#177245` (kept) | 5.95:1 on white; 5.42:1 on mint | **Kept** | No brief change proposed; retained. |
| 12 | (existing) Info | `#3d4b63` (kept) | 8.80:1 on white | **Kept** | No brief change proposed; retained. |
| 13 | (existing) Tertiary text `#8a94a6` | — | 3.06:1 on white — **below 4.5:1** | **Kept, pre-existing constraint** | Already documented in `tokens.json`: meta text only, never body copy. Unchanged by this stage; not a new failure. |

## Resolved conflicts

### Teal `#0e6b62` → blue `#0068F5` primary
The teal was deliberate and contrast-verified (Dec 6, 2026: 6.37:1 on white,
chosen to be distinct from OneDocket blue `#1d4ed8`). The user directed the
blue reference (hero image + brief §2) on Dec 10, 2026, so blue is adopted
**only on that direction**, and the change is recorded here rather than made
silently. The new primary `#0068F5` passes at 4.89:1 both as text on white
and for white button text on blue — a smaller margin than teal's 6.37:1, so
later stages must not lighten the primary further. Teal survives as a
secondary accent (`--accent-teal #14B8A6`, fill-only; `--accent-teal-text
#0b564e` for teal text) so the clinical-teal identity is not erased.
**Where changed:** the registry — `~/workspace/design-system/tokens-healthos.css`
— then re-synced into the app (`npm run sync:design-system`), plus the
`@theme` block in `src/app/globals.css`. Not in the app copy alone, so the
next sync cannot wipe it. The shared `tokens.css` was intentionally **not**
changed: its `--brand-accent #1a6b3c` is IndiaInvest's green (shared file),
and HealthOS overrides it in its own layer. `tokens.json` was likewise not
changed — it is the Style Dictionary source for the shared file; the
HealthOS override lives in `tokens-healthos.css` by design.

### "Subtle light-blue gradients" vs quality bar "No gradients"
`QUALITY-BAR.md` (line 192) and `globals.css` both state "No gradients".
Adaptation: **all app surfaces stay flat**; the only gradient permitted is a
very subtle ice-blue wash (`#FFFFFF` → `#EFF7FF`) on the **hero only**
(Stage B, `.hos-hero`), implemented as a background wash, never on cards,
buttons, or app screens. Recorded here so a later stage does not read the
brief as permission to gradient the whole app.

### Dark hero variant — kept
The signed-in app is light-only; the hero has a `prefers-color-scheme: dark`
variant (`.hos-hero` overrides in `globals.css`). It is **kept**, re-tokened
for the blue palette: dark accent is light blue `#93c5fd` (10.38:1 on the
dark page `#0b1410`; `#0068F5` itself is only 3.83:1 on dark — it must never
be used as text on dark), dark buttons use `#93c5fd` fill with `#0B2348`
text (8.64:1), dark page background becomes deep navy `#0B2348` with surface
`#123058` / muted `#1B3A66` / border `#2A4A73` (navy tints; text `#e2e8f0`
12.63:1, secondary `#a7b3a9` 7.17:1 on `#0B2348`). The `.dark` block in
`tokens-healthos.css` is updated to match (accent `#93c5fd`, hover `#60a5fa`,
tint `#0B2348`, tint-border `#1e3a5f`).

### Status never colour alone — unchanged
Every status token keeps its text label (StatusPill always renders text;
`--status-*` pairs are unchanged apart from `--danger #DC2626`). No token
in this migration may be used as the sole carrier of meaning.

## Token map (old → new, light theme)

| Token | Old (main) | New (Stage A) | Where |
|---|---|---|---|
| `--brand-accent` | `#0e6b62` | `#0068F5` | registry `tokens-healthos.css` + `@theme --color-accent` |
| `--brand-accent-hover` | `#0b564e` | `#0057D2` | registry + `@theme --color-accent-dark` |
| `--accent-dark` (light) | `#5cc9b8` | `#60a5fa` (light-blue, dark-surface use) | registry |
| `--brand-accent-tint` | `#e6f4f1` | `#EFF7FF` | registry + `@theme --color-accent-tint` |
| `--brand-accent-tint-border` | `#bfe0d8` | `#DCE7F2` | registry |
| `--brand-navy` | `#1b2a4a` | `#0B2348` | registry + new `@theme --color-navy` |
| `--bg-page` | `#f6f7f9` | `#FFFFFF` | registry override + `@theme --color-page` |
| `--bg-muted` | `#f2f4f7` | `#EFF7FF` | registry override + `@theme --color-muted-surface` |
| `--border` | `#d9dee6` | `#DCE7F2` | registry override + `@theme --color-border` |
| `--text-secondary` | `#5b6577` | `#5b6577` (kept; proposed `#64748B` kept as `--text-slate`, white-only) | registry + `@theme --color-ink-2` |
| `--danger` / `--color-bad` | `#b42318` | `#DC2626` | registry + `@theme` |
| `--warning` (text) | `#8a5a00` | `#8a5a00` (kept) | registry + `@theme --color-warn` |
| `--warning-fill` (new) | — | `#F59E0B` (fills/icons only) | registry |
| `--accent-teal` (new) | — | `#14B8A6` (fills/icons only) | registry + `@theme --color-teal` |
| `--accent-teal-text` (new) | — | `#0b564e` (teal text) | registry |
| `--mint` (new) | — | `#DCFCE7` (success-tint fill) | registry + `@theme --color-mint` |
| `--text-slate` (new) | — | `#64748B` (white surfaces only) | registry |
| `--color-accent-contrast` | `#5cc9b8` | `#93c5fd` (dark-hero accent) | `@theme` only |
| `--text`, `--success`, `--info`, `--color-ink`, `--color-ink-3` | unchanged | unchanged | — |

Type scale (15px body / H1 24px), 4px base unit, radii (8/6/12px), shadows,
and motion tokens are unchanged.
