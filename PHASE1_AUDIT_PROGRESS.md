# Phase 1 Audit — Progress Context (resumable)

> Purpose: if the session/token dies, read this file first, then continue where marked.
> Rule: Phase 1 is AUDIT ONLY — no source edits until owner approves the plan.
> This file itself is the only exception (owner requested it).

## Session state as of last update

- **Status:** Phase 1 ~95% done. Deliverables written: `PHASE1_AUDIT_REPORT.md` (findings + work plan) and `PHASE1_COMPETITOR_MATRIX.md` (live-sourced). PAUSED by owner Dec 17, 2026 — resuming later.
- **Note:** a background dev server may still be running (log: `_audit_dev.log`, web :3000); API :3001 won't boot without `DATABASE_URL`. Kill it if still alive.

## WHERE WE STOPPED — signed-in round-trip test (the ONLY unfinished audit item)

Goal: verify signed-in → editor and sign-out → landing, with evidence, to close the reframed P0.

**What was tried (Dec 17):**
- Headless browse session works: `C:\Users\JSK\.claude\skills\gstack\browse\dist\browse.exe` (chromium-headless-shell installed; commands: `goto`, `snapshot -i`, `click @ref`, `fill @ref`, `text`, `screenshot`, `console`, `network`).
- Signed-out flow VERIFIED: landing renders, "Start writing free" (@e6) opens Clerk sign-up modal.
- Automated sign-up BLOCKED: Cloudflare Turnstile captcha spins forever in headless Chrome (form stuck in `cl-loading`, `inert`). Clerk dev magic (`+clerk_test` email + OTP `424242`) never reached — captcha is the gate, not email.
- Cookie import of dashboard.clerk.com FAILED: DPAPI decryption error (Chrome/Edge app-bound encryption).
- **H8 finding (already in report):** `apps/web/.env` publishable key decodes to `supreme-horse-20.clerk.accounts.dev` (instance `ins_1lyWD...`) but owner confirmed the REAL instance is `ins_3HDu3vJSRZoocPyidrlJs8pPfks` (dashboard: https://dashboard.clerk.com/apps/app_3H3xKeMekmwKanaNbml6C9WOdNX/instances/ins_3HDu3vJSRZoocPyidrlJs8pPfks). Local key is stale.

**Owner agreed (Dec 17):**
1. Dashboard-link instance is the real one → `.env` key must be swapped (local config only, not source).
2. Owner will create a test user in the dashboard (Users → Create user) and provide email + password.

**Next session — do in order:**
1. Get from owner: (a) test user email + password, (b) correct `pk_test_...` publishable key (Dashboard → API Keys). Owner did NOT know where these are — walk them through it simply.
2. Swap key in `apps/web/.env`, restart `pnpm dev` (cmd wrapper: `cmd /c pnpm dev > _audit_dev.log 2>&1` from repo root).
3. In browse: `goto http://localhost:3000` → Sign in with creds → verify editor view (signed-in `<Show>` App.tsx:74), header auth state, no console errors → sign out → verify landing returns (App.tsx:187). Screenshot each state.
4. If sign-in also hits Turnstile: ask owner to disable Bot protection/Captcha in dashboard (dev instance) OR verify manually in their own browser and report back.
5. Record evidence in `PHASE1_AUDIT_REPORT.md` §1 (change "Not verified" → verified with dates/screenshots), mark this checklist done, then STOP for Phase 2 approval (report §5 decisions still open).
- **Repo:** E:\Projects\ProsePilot (git `master`, many uncommitted modifications — do NOT commit/revert anything).
- **Canonical doc:** `PROJECT_CONTEXT.md` DOES NOT EXIST — searched repo, `E:\Projects\ProsePilot.zip` (contains no such file), Downloads, Documents. Audit proceeds from code; README.md is next-best context.

## STEP 0 findings (answered)

- Tech stack (from README + code): React 19 + Vite 6 + Tailwind + Zustand web app; Fastify 5 + Drizzle + PostgreSQL API; Clerk auth; Stripe billing; DeepSeek + LanguageTool grammar engine; Railway/Docker deploy; plain-JS MV3 extension (no build step, manual zip).
- Stack in the audit prompt matches actual stack (Clerk, Stripe, DeepSeek confirmed). Pricing table exists in README (Free/Pro $5/Team $4).

## P0 routing bug — VERIFIED, NOTES ARE STALE

The Nov 4 notes do not match current code (checked working tree AND `git HEAD`, AND `git log -S` across all refs):

- No `view` state ("home" | "tool") in App.tsx — zero hits for `isSignedIn`, `onStartWriting`, `setView`, `LandingPage` anywhere in repo history.
- No router (no react-router dep). View switching = Clerk `<Show when="signed-in">` (App.tsx:74, editor) vs `<Show when="signed-out">` (App.tsx:187, landing inline). LandingPage.tsx never existed; landing is inlined in App.tsx (407 lines).
- Signed-in CTA: `SignUpButton mode="modal"` at App.tsx:217-224 ("Start writing free"); sign-in at :225-229. Header: Header.tsx:29/:37.
- Current behavior = signed-in users go STRAIGHT TO EDITOR (opposite of reported bug). Round trip still never e2e-tested (zero test infra exists).
- **Action:** verify live behavior in browser during audit; reframe P0 as "confirm current routing + add round-trip tests" rather than "fix missing LandingPage".

## Structural map (from explore agent — trust but re-verify line numbers when citing)

- **web:** src/App.tsx (407 ln, landing+shell mixed), components/ (Editor, SuggestionPanel, RewritePanel, DocumentChecker, VoiceProfilePanel, Header, HeroDemo, HowItWorks, Pricing, SocialProof), hooks/useGrammarStore.ts (zustand, 213 ln), ErrorBoundary.tsx (only one, whole-app), main.tsx (ClerkProvider; **hardcoded dev Clerk publishable key fallback at main.tsx:8**). pages/, lib/ EMPTY.
- **extension:** apps/extension/ = source IS the shippable extension (no package.json, no bundler, no dist). manifest.json MV3 v1.0.6, perms: activeTab, scripting, storage, contextMenus; host_permissions: api.languagetool.org + prosepilot.io; content.js matches `<all_urls>`, all_frames:true. background.js 315ln, content.js 33KB, popup.js 10KB. Clerk token stored in chrome.storage.local, pushed every 50s from App.tsx:32-65. Root prosepilot-extension.zip STALE (Jul 28 vs source Nov 4). Rollback copy: _backup/extension-v1.0.6/.
- **api:** services/api/src/index.ts (server, serves SPA fallback :100-106, no-body logging :30-42), middleware/auth.ts (Clerk verifyToken; dev bypass if no CLERK_SECRET_KEY :15-18), engine/grammar.ts (DEEPSEEK_API_KEY, LANGUAGETOOL_URL), routes: check/rewrite/facts (check.ts), documents, usage, billing (Stripe), voice-profile, health, clerk-webhook. Secrets from env only (good). User text deliberately never logged (index.ts:18-42); usage_events stores counts only; voice profile stores stats not text; docx uploads in-memory Map 5-min TTL.
- **packages:** writing-core (types, facts, offsets, voice-profile), config (ts only).

## Audit gaps already confirmed (for report)

1. **Zero automated tests** — no vitest/playwright/jest anywhere, no `test` script, no turbo test task, no .github/CI. Manual checklists only (TESTING_extension_fixes.md, Employee_Testing_Guide.html).
2. **No feature-flag mechanism** — Phase 2 requires flags; must be built first.
3. **No autosave/offline** — editor text is in-memory zustand only (useGrammarStore.ts:83-84); refresh loses everything. No localStorage/debounce/beforeunload. No navigator.onLine, no retries.
4. **Error handling:** single global ErrorBoundary; per-panel catch strings only (useGrammarStore.ts:121-127, :151-156).
5. **Extension `<all_urls>` content script** = over-broad permission vs prompt's "minimal permissions / load only on enabled sites" requirement; no per-site toggle yet (storage of disabled-sites noted in content.js but verify).
6. **No remote code** in extension (good, MV3-compliant so far) — verify during audit.
7. **Stale zip** vs source; manual packaging step.
8. **No PROJECT_CONTEXT.md / AGENTS.md / CLAUDE.md / CI.**
9. **apps/web/.env and root .env.local in working tree** — check .gitignore tracking status before flagging as committed secrets.

## Remaining Phase 1 work (do in this order)

1. [ ] .gitignore / secret exposure check (are .env files tracked?) — quick.
2. [ ] Run the app (`pnpm dev`) + exercise routing round trip signed-in/out; note actual behavior with evidence.
3. [ ] Performance pass: bundle size (dist/), Editor re-render per keystroke (plain textarea — check if SuggestionPanel etc. re-render), lazy loading (none seen), long-doc handling (100k char soft limit Editor.tsx:106-107, server rejects check.ts:18-20).
4. [ ] A11y pass: keyboard, focus in Clerk modals, ARIA on suggestion panels, contrast, live-region announcements for AI results.
5. [ ] Extension pass: permissions justification, MV3 remote-code check, Edge compatibility notes, per-site control existence.
6. [ ] Security/privacy: data-use statement exists? (public/privacy.html exists — read it), what text is sent/stored (mostly clean per above).
7. [ ] Competitor feature matrix via LIVE web search (Grammarly, QuillBot, Wordtune, ProWritingAid, LanguageTool, Jasper, Notion AI, MS Copilot, Google Gemini) — NOT from memory. Columns: feature | competitors with it | ProsePilot has? | build effort | can PP do it better.
8. [ ] Final deliverable: severity-ranked findings with file:line, competitor matrix, ordered work plan w/ effort estimates. Then STOP and wait for approval before Phase 2.

## Owner-decision items (surface in final report)

- Pricing, model provider, privacy wording (per prompt deliverable 4).
- Whether to add router/extract LandingPage (structural refactor vs current inline approach).
- Extension store release batching (block all uploads until sign-off; ~20 updates already pushed).

## Notes

- Prompt source: owner pasted it in chat; said PROJECT_CONTEXT.md would exist (it doesn't) and Nov-4 routing-bug notes may be stale (confirmed stale).
- Do not publish extension builds. Small reviewable commits only AFTER approval (Phase 2).
