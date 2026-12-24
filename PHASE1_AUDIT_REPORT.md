# ProsePilot — Phase 1 Audit Report (audit only, no source changes)

> Prepared: Dec 17, 2026 · Repo: `E:\Projects\ProsePilot` @ `master` (25 files, +1,529/−528 lines uncommitted — untouched)
> Companion files: `PHASE1_AUDIT_PROGRESS.md` (session state) · `PHASE1_COMPETITOR_MATRIX.md` (live-sourced, Dec 16–17)

## 1. P0 routing bug — VERIFIED STALE, REFRAMED

The Nov-4 notes do not match current code (working tree, `git HEAD`, and `git log -S` all checked): no `view` state, no `LandingPage.tsx`, no `onStartWriting` ever existed. Current logic is Clerk `<Show when="signed-in">` → editor (`App.tsx:74`) vs `<Show when="signed-out">` → inline landing (`App.tsx:187`); no router. Signed-in users go **straight to the editor** — opposite of the reported bug.

- **Live evidence:** signed-out flow verified in browser — landing renders, "Start writing free" opens Clerk sign-up modal; only console warning = Clerk dev keys.
- **Not verified:** signed-in round trip (blocked — no Clerk test account exists; `Employee_Testing_Guide.html` has testers self-sign-up).
- **Reframed P0:** confirm current behavior + add automated round-trip tests (needs a test account).

## 2. Severity-ranked findings

### Critical
| # | Finding | Evidence |
|---|---|---|
| C1 | `pnpm typecheck` **fails** — `chrome` global untyped in web app | `App.tsx:43-44` TS2304; no `@types/chrome` in `apps/web` |
| C2 | **Zero automated tests, zero CI** — nothing prevents regressions; round-trip untested | no vitest/playwright/jest; no `.github/`; `pnpm lint` is a no-op (no ESLint config) |
| C3 | **No autosave** — refresh/tab close loses the draft; text lives only in memory | `useGrammarStore.ts:83-84` (zustand, no localStorage/beforeunload) |

### High
| # | Finding | Evidence |
|---|---|---|
| H1 | Clerk JWT pushed to extension every 50 s (postMessage + externally_connectable); token in `chrome.storage.local` | `App.tsx:32-65`, `background.js` |
| H2 | API auth **dev-bypass** if `CLERK_SECRET_KEY` unset — verify prod Railway env has it set | `middleware/auth.ts:15-18`; API won't even boot without `DATABASE_URL` (`db/index.ts:8`, no `.env` in tree) |
| H3 | Production **sourcemaps enabled** (exposes full source in prod bundle) | `vite.config.ts:32` `sourcemap: true` |
| H4 | Extension injects into `<all_urls>` + `all_frames` despite per-site disable existing; no Edge/Firefox build | `manifest.json:28-31`; disable logic `content.js:59-117` |
| H5 | **No feature-flag mechanism** — required by Phase 2 spec, must be built first | repo-wide |
| H6 | ~1,500 lines of uncommitted WIP (extension `content.js` +1,085, API routes, privacy copy) — single large unreviewed changeset | `git diff --stat` |
| H7 | No request timeout/retry/AbortController on grammar calls; offline unsupported | `useGrammarStore.ts` check/rewrite fetches |
| H8 | **Stale Clerk publishable key** — local `apps/web/.env` points to orphaned instance `supreme-horse-20.clerk.accounts.dev` (`ins_1lyWD...`), but the real ProsePilot instance is `ins_3HDu3vJSRZoocPyidrlJs8pPfks` (owner-confirmed). App currently authenticates against the wrong instance locally; check which key the production build bakes in. | decoded `VITE_CLERK_PUBLISHABLE_KEY`, owner confirmation Dec 17 |

### Medium
| # | Finding | Evidence |
|---|---|---|
| M1 | **A11y:** zero `aria-live`/`role=alert`/`aria-label`/`sr-only` anywhere in web src; main editor has no focus indicator (`focus:outline-none focus:ring-0`); VoiceProfile labels lack `htmlFor`; icon buttons rely on `title` only | `index.css:167`, `VoiceProfilePanel.tsx:207,218`, `SuggestionPanel.tsx` |
| M2 | **Perf:** one 347 KB JS chunk, no lazy loading; App subscribes to the whole zustand store → every keystroke re-renders the entire tree (landing + all panels) | `App.tsx:75`, `vite.config.ts` |
| M3 | Single global `ErrorBoundary`; no per-panel recovery; no offline/retry UX | `ErrorBoundary.tsx` |
| M4 | Hardcoded Clerk dev-key fallback in source | `main.tsx:8` |
| M5 | Extension source has no Shadow DOM isolation (injected UI styles may clash with host pages); `content.css` deleted in WIP, styles now inline | `content.js` (no `attachShadow`), git status |

### Low
- No `PROJECT_CONTEXT.md`/`AGENTS.md`/CI; manual test checklists only; root `prosepilot-extension.zip` stale vs source (Jul 28 vs Nov 4); packaging is a manual zip step; Team plan ($4) ships with no team features (see matrix).

### What's already good
Privacy policy thorough (`public/privacy.html`); user text never logged server-side; secrets env-only, `.env` never committed; no remote code in extension (MV3-clean); usage analytics store counts not content.

## 3. Competitor matrix (live-sourced — full file: `PHASE1_COMPETITOR_MATRIX.md`)

28 features × 9 competitors (Grammarly, QuillBot, Wordtune, PWA, LanguageTool, Jasper, Notion AI, MS Copilot, Gemini in Docs), each cell source-URL-verified Dec 16–17, 2026.

**Top gaps:** team features (we charge Team $4, ship no seats/style guide) · plagiarism checker (4 rivals sell it as upsell) · citations · Word/Docs add-ins + Edge/mobile distribution · generate-from-prompt (category baseline; we only rewrite) · usage analytics dashboard (data already logged) · autosave before offline.
**Differentiators:** $5 Pro vs $8–69 rivals bundling grammar+rewrite+doc-check · hard no-training guarantee (rivals train by default) · Voice Profile → applied brand voice.

## 4. Proposed Phase 2 work plan (ordered, effort S/M/L/XL) — FOR APPROVAL

**Wave 0 — foundations (do first, all S–M):** fix C1 typecheck · CI + vitest + one Playwright round-trip test (needs test account) · feature-flag mechanism · decide WIP-commit strategy (H6) · decide router/LandingPage extraction · disable prod sourcemaps (H3).
**Wave 1 — resilience:** autosave (C3, S) · fetch timeout/retry (H7, S) · verify prod env secrets (H2, S) · error-boundary + offline banner (M3, M).
**Wave 2 — quality:** a11y pass (M1, M) · perf: store selectors + lazy routes (M2, M) · lint setup (M).
**Wave 3 — extension:** permission review + Edge listing prep + Shadow DOM + packaging script (H4/M5, M).
**Wave 4 — features (flag-gated, one small commit each):** in matrix-gap order — team basics (L) · generate-from-prompt (L) · citations (M) · plagiarism via API (L) · analytics dashboard (M) · humanizer (M) · then remaining matrix rows.

Estimated Wave 0–3 ≈ 1–2 weeks before feature work begins.

## 5. Decisions needed from owner

1. **Clerk test account** (email+password) to verify signed-in round trip — or authorize creating one.
2. Approve Wave 0–4 order? Any features pulled forward?
3. WIP (+1,529 lines): commit as-is first, or review/drop parts?
4. Router/LandingPage extraction now or later?
5. Confirm pricing/privacy wording (Team plan gap) before feature build.
