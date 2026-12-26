# ProsePilot: where we are

Last updated: 2026-12-26. Repo: `E:\Projects\ProsePilot`, branch `master`, last commit `9ad9422`, pushed to `origin/master`.

This file replaces the older `NEXT_STEPS.md` for the current state. `NEXT_STEPS.md` is stale (it still lists 1.0.22 as in review).

## Repo layout

- `apps/web`: the website (prosepilot.io), including the editor and sign-in.
- `apps/extension`: the browser extension (Chrome and Edge). Unpacked folder to load: `E:\Projects\ProsePilot\apps\extension`.
- `services/api`: the API behind `/v1/check`, `/v1/feedback`, and the other routes.
- `railway.toml` / `Dockerfile`: Railway runs the API and LanguageTool. Extension changes do not deploy to Railway.

## What shipped in this session (2026-12-25)

Commit `9ad9422` on `master` (pushed):

1. **`apps/extension/background.js`**: `handleCheckInline` used `sender` without receiving it. Every check threw after computing its issues and returned an empty list. This was a regression from 1.0.23. Fixed by passing `sender` through and using `sender?.tab?.id`. The catch block now logs `[ProsePilot] checkInline failed:` to the service worker console so this kind of failure is not silent again.
2. **`apps/extension/manifest.json`**: added `lib/offline-grammar-worker.js` to `web_accessible_resources`. Without it, the offline worker failed on Google pages with a `SecurityError`.
3. **`apps/extension/prosepilot-extension-v1.0.23.zip`**: rebuilt from the source above and committed. It is still version 1.0.23.

Verified in Chrome: Amazon review box and Gmail compose both show the brand fix ("prose pilot" → "ProsePilot"), repeated-issue grouping ("Accept all (2)"), and the style suggestion.

## Open items

1. **Onboarding tab kept reopening on refresh.** Storage showed `prosepilot_onboarding_shown: true` but the tab still opened. Setting `prosepilot_onboarding_complete` and `prosepilot_onboarding_shown` to `true` in the service worker console stopped it. The root cause is not identified. The code gate in `background.js` (around line 163) looks right, so check the running build if it returns.
2. **Edge 1.0.23 is untested.** Test on Edge before any Edge store upload.
3. **Store upload needs a version bump.** Chrome and Edge reject a version that already exists. 1.0.22 is live in Edge, so bump to 1.0.24 in `manifest.json` before uploading 1.0.23 changes to a store.
4. **Untracked zips.** `prosepilot-extension-v1.0.20.zip` and `prosepilot-extension-v1.0.22.zip` are not committed. Decide whether to keep them in git.
5. **Railway auto-deploy is unverified.** The push to `origin/master` may have triggered an API rebuild. Check the Railway dashboard.
6. **Carried over from `NEXT_STEPS.md`:**
   - Stripe is in test mode. Live mode needs live keys and a live webhook.
   - Price mismatch: checkout charges $5, the site says $7.
   - Stray Railway service `prosepilotio-production` has no DeepSeek key. Delete or update.
   - Docs checker still misses some errors. Clarify is conservative.
   - Usage database tests must run one file at a time.

## Debugging lessons from this session

- The extension can look dead when the background silently returns an empty list. Check the service worker console first (`chrome://extensions` → ProsePilot → "service worker").
- After changing the manifest or background, reload the extension on `chrome://extensions` and refresh every open tab. Old content scripts keep running in tabs opened before the reload.
- To check the running manifest, run `chrome.runtime.getManifest().web_accessible_resources` in the service worker console. It does not work in a page console.
- Storage commands like `chrome.storage.local.get(null)` also only work in the service worker console, not in a page console.
- Load the extension from `apps\extension`, not from `apps`. The wrong folder gives "Manifest file is missing or unreadable."

## Useful commands

- Syntax check: `node --check apps/extension/background.js`
- Rebuild the zip: see the Python snippet used for `prosepilot-extension-v1.0.23.zip` (17 entries: `manifest.json`, `background.js`, `content.js`, `popup.js`, `popup.html`, `onboarding.html`, plus `icons/`, `lib/`, `sidepanel/`).
- Test sentence used for manual checks: "I am writing to test prose pilot extension installation" (no period). Expected: brand fix on "prose pilot" and a missing-period suggestion.
