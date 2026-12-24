# ProsePilot extension — test before uploading

Code: `D:\ProsePilot\apps\extension` (version still 1.0.6 — bump only when you're ready to upload)
Originals: `D:\ProsePilot\_backup\extension-v1.0.6\`

## Load the test build
1. Go to `chrome://extensions`, turn on **Developer mode** (top right).
2. Turn **off** the store version of ProsePilot so the two don't run together.
3. Click **Load unpacked** → pick `D:\ProsePilot\apps\extension`.
4. Reload any open Gmail/Outlook tabs.

## Checks
**Typing / lock-up**
- [ ] Gmail compose: type a long email fast. No lag, cursor never jumps.
- [ ] Outlook web, LinkedIn post box, a plain website textarea: same.
- [ ] Click anywhere in the text, select text, Ctrl+Z — all normal.
- [ ] The Pp icon only shows while you're in a text box.

**Names and noise**
- [ ] "Hi Luis, please ask Prasad and Cecilia Pham to review the LeaseHawk report." → no flags.
- [ ] "I recieved teh lease." → both typos underlined.
- [ ] Click a flagged word → Accept / Ignore / Add to dictionary all work.
- [ ] A word added to the dictionary stays unflagged after reloading the page.
- [ ] No style nitpicks ("very unique", passive voice, etc.).

**Modes and site switch**
- [ ] Auto-correct: typos get fixed after a pause, only behind the cursor, Ctrl+Z undoes it.
- [ ] Pp menu → "Turn off on this site" → stops right away.
- [ ] Toolbar popup → "Turn on for <site>" → comes back.

## If something's wrong
Note the site and what you typed, and send it to Claude. To roll back, copy the files from
`_backup\extension-v1.0.6\` into `apps\extension\` and click reload on `chrome://extensions`.

## When everything passes
Bump `"version"` in `manifest.json` to 1.0.7, zip the `apps\extension` folder, upload.
