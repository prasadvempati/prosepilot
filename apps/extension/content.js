// ProsePilot Inline Grammar Checker — Content Script (rendering v2)
//
// Design rules (these fix the "browser lock-up" and "names flagged" problems):
//  1. Never insert markup into the page's editor. Underlines are drawn in a separate
//     overlay layer that ignores the mouse, so typing and clicking are never blocked.
//  2. No page-wide MutationObserver. A field is only watched after the user focuses it,
//     and it is only checked after the user pauses typing.
//  3. Fixes are applied with the browser's own editing command (undoable, and editors
//     like Gmail/Outlook/LinkedIn see a normal edit), and the caret is preserved.
//  4. Names, acronyms, URLs, emails, handles and dictionary words are filtered out
//     before anything is shown. Style/tone nitpicks are not shown inline.

// Clerk token handoff from the web app. Runs outside the IIFE so it still works
// on prosepilot.io, where the grammar UI is skipped.
window.addEventListener("message", (event) => {
  if (event.origin !== "https://prosepilot.io") return;
  if (event.data?.type === "CLERK_TOKEN_HANDOFF" && event.data?.token) {
    try { chrome.runtime.sendMessage({ action: "setClerkToken", token: event.data.token }); } catch {}
  }
});

(function () {
  "use strict";

  // Guard against double injection (background.js can inject this file on demand)
  if (window.__prosepilotLoaded) return;
  window.__prosepilotLoaded = true;

  if (window.location.hostname.includes("prosepilot.io")) return;

  // ==================== SETTINGS ====================

  const DEBOUNCE_MS = 1200;          // wait for a real pause in typing
  const MIN_TEXT_LENGTH = 10;
  const MAX_CHECK_LENGTH = 20000;    // LanguageTool's free limit is ~20KB
  const MIN_CONFIDENCE = 0.8;
  const AUTO_CONFIDENCE = 0.9;
  const SHOWN_CATEGORIES = new Set(["spelling", "grammar", "punctuation"]);

  const MODE_KEY = "prosepilot_grammar_mode";
  const DICT_KEY = "prosepilot_dictionary";
  const SITES_KEY = "prosepilot_disabled_sites";

  // Editors we should never touch (code editors, apps with their own checker)
  const BLOCKLIST_SELECTOR = [
    ".CodeMirror", ".cm-editor", ".monaco-editor", ".ace_editor",
    "[data-prosepilot='off']", "[data-gramm='false']", "[data-gramm_editor='false']",
  ].join(",");

  // ==================== STATE ====================

  const monitored = new WeakSet();
  const issueMap = new Map();            // el -> located, filtered issues
  const lastCheckedText = new WeakMap(); // el -> text the issues belong to
  const checkSeq = new WeakMap();        // el -> request counter (drops stale replies)
  const ignored = new Set();             // session-only "Ignore" clicks

  let dictionary = new Set();
  let disabledSites = [];
  let siteDisabled = false;
  let currentMode = "suggest";
  let focusedElement = null;
  let isApplying = false;
  let isExtensionAlive = true;

  let root = null;        // overlay root (fixed, pointer-events:none)
  let layer = null;       // underline marks live here
  let activePopup = null;
  let floatingIcon = null;
  let popover = null;

  // ==================== STORAGE ====================

  async function loadSettings() {
    try {
      const r = await chrome.storage.local.get([MODE_KEY, DICT_KEY, SITES_KEY]);
      currentMode = r[MODE_KEY] || "suggest";
      dictionary = new Set((r[DICT_KEY] || []).map((w) => String(w).toLowerCase()));
      disabledSites = r[SITES_KEY] || [];
    } catch {
      // storage unavailable — keep defaults
    }
    siteDisabled = disabledSites.includes(location.hostname);
  }

  function listenForSettingChanges() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes[MODE_KEY]) currentMode = changes[MODE_KEY].newValue || "suggest";
        if (changes[DICT_KEY]) dictionary = new Set((changes[DICT_KEY].newValue || []).map((w) => String(w).toLowerCase()));
        if (changes[SITES_KEY]) {
          disabledSites = changes[SITES_KEY].newValue || [];
          siteDisabled = disabledSites.includes(location.hostname);
          if (siteDisabled) resetAll();
        }
        if (focusedElement) recheck(focusedElement);
      });
    } catch {}
  }

  async function saveMode(mode) {
    currentMode = mode;
    try { await chrome.storage.local.set({ [MODE_KEY]: mode }); } catch {}
  }

  async function addToDictionary(word) {
    dictionary.add(word.toLowerCase());
    try { await chrome.storage.local.set({ [DICT_KEY]: [...dictionary] }); } catch {}
  }

  async function setSiteDisabled(disabled) {
    const host = location.hostname;
    disabledSites = disabledSites.filter((h) => h !== host);
    if (disabled) disabledSites.push(host);
    siteDisabled = disabled;
    try { await chrome.storage.local.set({ [SITES_KEY]: disabledSites }); } catch {}
    if (disabled) resetAll();
  }

  // ==================== FIELD ELIGIBILITY ====================

  function editableHost(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el.tagName === "TEXTAREA") return el;
    if (!el.isContentEditable) return null;
    // Walk up to the outermost editable element (the editor itself)
    while (el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
    return el;
  }

  function isEligible(el) {
    if (!el) return false;
    if (root && root.contains(el)) return false;
    if (el.tagName === "TEXTAREA" && (el.readOnly || el.disabled)) return false;
    // Single-line <input> fields (names, search boxes, emails) are skipped on purpose
    if (el.tagName === "INPUT") return false;
    if (el.closest(BLOCKLIST_SELECTOR)) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.offsetWidth < 120 || el.offsetHeight < 28) return false;
    return true;
  }

  function deepActiveElement() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  // ==================== TEXT <-> DOM MAPPING ====================

  // Returns the user's text plus a map from text offsets to DOM text nodes.
  // Block boundaries become "\n" so sentences are split correctly for the checker.
  // Stops at an email signature.
  function collectText(el) {
    if (el.tagName === "TEXTAREA") return { text: el.value, segments: null };

    const segments = [];
    let text = "";
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(n) {
        if (n.nodeType === 1) {
          const t = n.tagName;
          if (t === "SCRIPT" || t === "STYLE" || t === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
          if (n.getAttribute("contenteditable") === "false") return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        const tag = node.tagName;
        if (tag === "HR") break;
        const cls = node.getAttribute("class") || "";
        if (/signature/i.test(cls) || /signature/i.test(node.id || "")) break;
        if (/^(BR|DIV|P|LI|H[1-6]|BLOCKQUOTE|TR)$/.test(tag) && text && !text.endsWith("\n")) text += "\n";
        continue;
      }
      const t = node.textContent;
      if (/^\s*(--|—)\s*$/.test(t)) break; // signature separator
      if (!t) continue;
      segments.push({ node, start: text.length, end: text.length + t.length });
      text += t;
    }
    return { text, segments };
  }

  function rangeFor(segments, start, end) {
    let sNode = null, sOff = 0, eNode = null, eOff = 0;
    for (const s of segments) {
      if (!sNode && start >= s.start && start < s.end) { sNode = s.node; sOff = start - s.start; }
      if (sNode && end > s.start && end <= s.end) { eNode = s.node; eOff = end - s.start; break; }
    }
    if (!sNode || !eNode) return null;
    try {
      const r = document.createRange();
      r.setStart(sNode, sOff);
      r.setEnd(eNode, eOff);
      return r;
    } catch {
      return null;
    }
  }

  function caretOffset(el) {
    if (el.tagName === "TEXTAREA") return el.selectionStart;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return -1;
    const { segments } = collectText(el);
    for (const s of segments) {
      if (s.node === sel.anchorNode) return s.start + sel.anchorOffset;
    }
    return -1;
  }

  // ==================== FALSE-POSITIVE FILTERS ====================

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function isSentenceStart(text, start) {
    if (start === 0) return true;
    const before = text.slice(0, start);
    return /^\s*$/.test(before) || /[.!?\n:]\s*$/.test(before);
  }

  // Heuristic: capitalized words that aren't at a sentence start are proper nouns.
  function isLikelyName(text, start, word) {
    // CamelCase / brand names: LeaseHawk, ProsePilot, iPhone, McDonald
    if (/[a-z][A-Z]/.test(word) || /^[a-z]+[A-Z]/.test(word)) return true;
    if (!/^[A-Z]/.test(word)) return false;
    if (!isSentenceStart(text, start)) return true;
    // At a sentence start: still a name if followed by another capitalized word
    // ("Luis Cortez said…") or the same word appears capitalized mid-sentence elsewhere.
    const after = text.slice(start + word.length, start + word.length + 40);
    if (/^\s+[A-Z][a-z]/.test(after)) return true;
    try {
      if (new RegExp("[^.!?\\n:]\\s+" + escapeRe(word) + "\\b").test(text)) return true;
    } catch {}
    return false;
  }

  function tokenAround(text, start, end) {
    let s = start, e = end;
    while (s > 0 && !/\s/.test(text[s - 1])) s--;
    while (e < text.length && !/\s/.test(text[e])) e++;
    return text.slice(s, e);
  }

  function issueKey(issue) { return `${issue.id || ""}|${issue.original}`; }

  function shouldShow(issue, text) {
    const o = (issue.original || "").trim();
    if (!o) return false;
    if (issue.replacement == null || issue.replacement === issue.original) return false;
    if (!SHOWN_CATEGORIES.has(issue.category)) return false;
    if ((issue.confidence ?? 0.85) < MIN_CONFIDENCE) return false;
    if (ignored.has(issueKey(issue))) return false;
    if (dictionary.has(o.toLowerCase())) return false;

    // Numbers, emails, @handles, #tags, URLs, file paths, underscores
    if (/[\d@#/\\_]|https?:|www\./i.test(o)) return false;
    const token = tokenAround(text, issue.start, issue.end);
    if (/[@/\\]|https?:|www\.|\.(com|net|org|io|ai|co|us|edu|gov)\b/i.test(token)) return false;

    // Acronyms and all-caps words: HVAC, DM, RVP, LLC
    if (/^[A-Z]{2,}s?$/.test(o)) return false;

    // Proper nouns (only matters for single-word spelling/casing flags)
    if (issue.category === "spelling" && !/\s/.test(o) && isLikelyName(text, issue.start, o)) return false;

    return true;
  }

  // Attach start/end offsets to each issue and drop the ones we don't want to show
  function locateAndFilter(issues, text) {
    const out = [];
    const usedStarts = new Set();
    for (const raw of issues || []) {
      if (!raw || !raw.original) continue;
      let start = -1;
      const hint = raw.startUtf16;
      if (Number.isInteger(hint) && text.substr(hint, raw.original.length) === raw.original) {
        start = hint;
      } else {
        // Fall back to the first occurrence we haven't already used
        let from = 0;
        while ((start = text.indexOf(raw.original, from)) !== -1 && usedStarts.has(start)) from = start + 1;
      }
      if (start < 0) continue;
      const issue = { ...raw, start, end: start + raw.original.length };
      if (!shouldShow(issue, text)) continue;
      usedStarts.add(start);
      out.push(issue);
    }
    return out.sort((a, b) => a.start - b.start);
  }

  // ==================== OVERLAY (never touches the editor DOM) ====================

  const COLORS = { spelling: "#dc2626", grammar: "#ea580c", punctuation: "#6366f1" };
  const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif";

  function ensureRoot() {
    if (root && root.isConnected) return;
    root = document.createElement("div");
    root.id = "prosepilot-root";
    root.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483646;pointer-events:none;";
    layer = document.createElement("div");
    root.appendChild(layer);
    // documentElement, not body: page frameworks often re-render <body> children
    document.documentElement.appendChild(root);
  }

  function clearOverlay() {
    if (layer) layer.textContent = "";
  }

  function drawOverlay(el) {
    clearOverlay();
    if (!el || el !== focusedElement || currentMode === "none") return;
    const issues = issueMap.get(el);
    if (!issues || issues.length === 0) return;
    ensureRoot();

    if (el.tagName === "TEXTAREA") { drawBadge(el, issues); return; }

    const { text, segments } = collectText(el);
    if (text !== lastCheckedText.get(el)) return; // text changed since the check; wait for the next one

    const box = el.getBoundingClientRect();
    const frag = document.createDocumentFragment();
    for (const issue of issues) {
      const r = rangeFor(segments, issue.start, issue.end);
      if (!r) continue;
      for (const rect of r.getClientRects()) {
        if (rect.width < 1) continue;
        if (rect.bottom < box.top || rect.top > box.bottom) continue; // scrolled out of the editor
        const m = document.createElement("div");
        m.style.cssText =
          `position:fixed;left:${rect.left}px;top:${rect.bottom - 1}px;width:${rect.width}px;height:0;` +
          `border-bottom:2px solid ${COLORS[issue.category] || "#6366f1"};opacity:0.85;pointer-events:none;`;
        frag.appendChild(m);
      }
    }
    layer.appendChild(frag);
  }

  // Textareas can't expose text positions, so show a count badge instead
  function drawBadge(el, issues) {
    const rect = el.getBoundingClientRect();
    const b = document.createElement("div");
    b.textContent = String(issues.length);
    b.title = "ProsePilot suggestions";
    b.style.cssText =
      `position:fixed;left:${rect.right - 26}px;top:${rect.bottom - 26}px;width:20px;height:20px;border-radius:50%;` +
      `background:#6366f1;color:#fff;font:700 11px ${FONT};display:flex;align-items:center;justify-content:center;` +
      `cursor:pointer;pointer-events:auto;box-shadow:0 2px 6px rgba(0,0,0,0.2);`;
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the textarea
    b.addEventListener("click", (e) => { e.stopPropagation(); showIssueList(el); });
    layer.appendChild(b);
  }

  let repositionQueued = false;
  function scheduleRedraw() {
    if (repositionQueued || !focusedElement) return;
    repositionQueued = true;
    requestAnimationFrame(() => {
      repositionQueued = false;
      if (focusedElement) drawOverlay(focusedElement);
    });
  }

  // ==================== POPUPS ====================

  function escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text == null ? "" : String(text);
    return div.innerHTML;
  }

  function hidePopup() {
    if (activePopup) { activePopup.remove(); activePopup = null; }
  }

  function placePopup(popup, anchorRect) {
    const pr = popup.getBoundingClientRect();
    let top = anchorRect.bottom + 6;
    if (top + pr.height > window.innerHeight - 8) top = anchorRect.top - pr.height - 6;
    let left = anchorRect.left;
    if (left + pr.width > window.innerWidth - 8) left = window.innerWidth - pr.width - 8;
    popup.style.top = Math.max(8, top) + "px";
    popup.style.left = Math.max(8, left) + "px";
  }

  function basePopup(width) {
    ensureRoot();
    hidePopup();
    const p = document.createElement("div");
    p.className = "prosepilot-popup";
    p.style.cssText =
      `position:fixed;top:0;left:0;pointer-events:auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;` +
      `padding:12px;box-shadow:0 8px 30px rgba(0,0,0,0.15);font:13px ${FONT};color:#1f2937;width:${width}px;` +
      `max-height:380px;overflow-y:auto;`;
    // Clicking inside the popup must never take focus away from the editor
    p.addEventListener("mousedown", (e) => e.preventDefault());
    root.appendChild(p);
    activePopup = p;
    return p;
  }

  function btn(label, bg, fg) {
    return `<button data-act="${label}" style="flex:1;padding:6px 10px;border:none;border-radius:6px;background:${bg};` +
      `color:${fg};font:500 12px ${FONT};cursor:pointer;">${label}</button>`;
  }

  function issueBodyHtml(issue) {
    const canDict = issue.category === "spelling" && !/\s/.test(issue.original.trim());
    return `
      <div style="font-size:10px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;color:${COLORS[issue.category] || "#6366f1"};margin-bottom:6px;">${escapeHtml(issue.category)}</div>
      <div style="margin-bottom:6px;">
        <span style="color:#dc2626;text-decoration:line-through;">${escapeHtml(issue.original)}</span>
        <span style="color:#9ca3af;margin:0 6px;">&rarr;</span>
        <span style="color:#059669;font-weight:600;">${escapeHtml(issue.replacement)}</span>
      </div>
      <div style="color:#6b7280;font-size:11px;line-height:1.4;margin-bottom:10px;">${escapeHtml(issue.explanation)}</div>
      <div style="display:flex;gap:6px;">
        ${btn("Accept", "#059669", "#fff")}
        ${btn("Ignore", "#f3f4f6", "#374151")}
        ${canDict ? btn("Add to dictionary", "#eef2ff", "#4338ca") : ""}
      </div>`;
  }

  function wireIssueButtons(container, el, issue, after) {
    container.querySelectorAll("button[data-act]").forEach((b) => {
      b.addEventListener("click", async (e) => {
        e.stopPropagation();
        const act = b.dataset.act;
        if (act === "Accept") {
          if (applyFix(el, issue, false)) showToast("✓ Correction applied");
        } else if (act === "Ignore") {
          ignored.add(issueKey(issue));
          dropIssue(el, issue);
        } else if (act === "Add to dictionary") {
          await addToDictionary(issue.original.trim());
          // Remove every flag for that word, not just this one
          const w = issue.original.trim().toLowerCase();
          issueMap.set(el, (issueMap.get(el) || []).filter((i) => i.original.trim().toLowerCase() !== w));
          showToast(`“${issue.original.trim()}” added to your dictionary`, "info");
        }
        drawOverlay(el);
        after();
      });
    });
  }

  function showSuggestionPopup(el, issue, anchorRect) {
    const p = basePopup(300);
    p.innerHTML = issueBodyHtml(issue);
    wireIssueButtons(p, el, issue, hidePopup);
    placePopup(p, anchorRect);
  }

  function showIssueList(el) {
    const issues = issueMap.get(el) || [];
    if (!issues.length) return;
    const p = basePopup(340);
    p.innerHTML = `<div style="font-weight:600;margin-bottom:8px;">ProsePilot — ${issues.length} suggestion${issues.length > 1 ? "s" : ""}</div>` +
      issues.map((_, i) => `<div data-idx="${i}" style="padding:10px;background:#f9fafb;border-radius:8px;margin-bottom:8px;"></div>`).join("");
    issues.forEach((issue, i) => {
      const box = p.querySelector(`[data-idx="${i}"]`);
      box.innerHTML = issueBodyHtml(issue);
      wireIssueButtons(box, el, issue, () => { hidePopup(); if ((issueMap.get(el) || []).length) showIssueList(el); });
    });
    placePopup(p, el.getBoundingClientRect());
  }

  // Open the popup when the user clicks inside a flagged word
  function maybeShowPopupAtCaret(el) {
    if (currentMode === "none") return;
    const issues = issueMap.get(el);
    if (!issues || !issues.length) return;
    const { text } = collectText(el);
    if (text !== lastCheckedText.get(el)) return;
    const off = caretOffset(el);
    if (off < 0) return;
    const issue = issues.find((i) => off >= i.start && off <= i.end);
    if (!issue) { hidePopup(); return; }
    let rect;
    if (el.tagName === "TEXTAREA") {
      rect = el.getBoundingClientRect();
      rect = { left: rect.left, top: rect.bottom - 4, bottom: rect.bottom + 2 };
    } else {
      const r = rangeFor(collectText(el).segments, issue.start, issue.end);
      rect = r ? r.getBoundingClientRect() : el.getBoundingClientRect();
    }
    showSuggestionPopup(el, issue, rect);
  }

  // ==================== APPLYING FIXES ====================

  // Remove an issue and shift the offsets of the ones after it
  function dropIssue(el, issue, delta = 0) {
    const list = (issueMap.get(el) || []).filter((i) => i !== issue);
    if (delta) for (const i of list) if (i.start >= issue.end) { i.start += delta; i.end += delta; }
    issueMap.set(el, list);
  }

  // Replaces just the flagged text. Uses the browser's own editing command so the page's
  // editor (Gmail, Outlook, LinkedIn, React apps) sees a normal, undoable edit.
  function applyFix(el, issue, keepCaret) {
    const { text, segments } = collectText(el);
    if (text.slice(issue.start, issue.end) !== issue.original) return false; // text moved; skip safely
    const delta = issue.replacement.length - issue.original.length;

    isApplying = true;
    try {
      if (el.tagName === "TEXTAREA") {
        const selStart = el.selectionStart, selEnd = el.selectionEnd;
        el.focus();
        el.setSelectionRange(issue.start, issue.end);
        if (!document.execCommand("insertText", false, issue.replacement)) {
          el.setRangeText(issue.replacement, issue.start, issue.end, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (keepCaret) {
          const shift = (p) => (p >= issue.end ? p + delta : p);
          el.setSelectionRange(shift(selStart), shift(selEnd));
        }
      } else {
        const r = rangeFor(segments, issue.start, issue.end);
        if (!r) return false;
        const sel = window.getSelection();
        const saved = keepCaret && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        sel.removeAllRanges();
        sel.addRange(r);
        if (!document.execCommand("insertText", false, issue.replacement)) {
          r.deleteContents();
          r.insertNode(document.createTextNode(issue.replacement));
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        // Live ranges follow DOM edits, so the saved caret is still in the right place
        if (saved) { try { sel.removeAllRanges(); sel.addRange(saved); } catch {} }
      }
    } finally {
      // input events from execCommand fire synchronously; release on the next tick
      setTimeout(() => { isApplying = false; }, 0);
    }

    dropIssue(el, issue, delta);
    lastCheckedText.set(el, collectText(el).text);
    return true;
  }

  // ==================== CHECKING ====================

  function checkText(text) {
    if (!isExtensionAlive) return Promise.resolve([]);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: "checkInline", text }, (response) => {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || "";
            if (/context invalidated|Receiving end does not exist/i.test(msg)) {
              isExtensionAlive = false;
              resetAll();
            }
            resolve([]);
            return;
          }
          resolve(response?.issues || []);
        });
      } catch {
        isExtensionAlive = false;
        resetAll();
        resolve([]);
      }
    });
  }

  function createPerElementDebounce(fn, ms) {
    const timers = new WeakMap();
    return (el) => {
      clearTimeout(timers.get(el));
      timers.set(el, setTimeout(() => fn(el), ms));
    };
  }

  async function runCheck(el) {
    if (!isExtensionAlive || siteDisabled) return;
    if (el !== focusedElement) return; // only the field the user is working in
    if (currentMode === "none") { issueMap.delete(el); clearOverlay(); return; }

    const { text } = collectText(el);
    if (!text || text.trim().length < MIN_TEXT_LENGTH || text.length > MAX_CHECK_LENGTH) {
      issueMap.delete(el);
      lastCheckedText.delete(el);
      clearOverlay();
      return;
    }
    if (lastCheckedText.get(el) === text && issueMap.has(el)) { drawOverlay(el); return; }

    const seq = (checkSeq.get(el) || 0) + 1;
    checkSeq.set(el, seq);
    const raw = await checkText(text);

    // Drop the reply if the user kept typing or a newer check started
    if (checkSeq.get(el) !== seq || collectText(el).text !== text) return;

    const issues = locateAndFilter(raw, text);
    issueMap.set(el, issues);
    lastCheckedText.set(el, text);

    if (currentMode === "auto") {
      const caret = caretOffset(el);
      // Only fix confident spelling/grammar issues that are behind the caret,
      // never the word the user is in the middle of typing.
      const auto = issues
        .filter((i) => (i.safeAuto || i.confidence >= AUTO_CONFIDENCE) &&
          (i.category === "spelling" || i.category === "grammar") &&
          (caret < 0 || i.end < caret - 1))
        .sort((a, b) => b.start - a.start); // end-to-start keeps earlier offsets valid
      let applied = 0;
      for (const issue of auto) if (applyFix(el, issue, true)) applied++;
      if (applied) showToast(`✓ ${applied} correction${applied > 1 ? "s" : ""} applied`);
    }

    drawOverlay(el);
  }

  const triggerCheck = createPerElementDebounce(runCheck, DEBOUNCE_MS);

  function recheck(el) {
    lastCheckedText.delete(el);
    issueMap.delete(el);
    clearOverlay();
    triggerCheck(el);
  }

  function resetAll() {
    hidePopup();
    closePopover();
    clearOverlay();
    hideIcon();
    issueMap.clear();
  }

  // ==================== TOAST ====================

  function showToast(message, type = "success") {
    ensureRoot();
    const old = root.querySelector("#prosepilot-toast");
    if (old) old.remove();
    const t = document.createElement("div");
    t.id = "prosepilot-toast";
    const bg = type === "success" ? "#059669" : type === "info" ? "#6366f1" : "#ef4444";
    t.textContent = message;
    t.style.cssText =
      `position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:${bg};color:#fff;` +
      `padding:9px 18px;border-radius:8px;font:500 13px ${FONT};box-shadow:0 4px 12px rgba(0,0,0,0.15);` +
      `pointer-events:none;transition:opacity .3s;`;
    root.appendChild(t);
    setTimeout(() => { t.style.opacity = "0"; setTimeout(() => t.remove(), 300); }, 2200);
  }

  // ==================== FLOATING ICON + MODE POPOVER ====================

  function createFloatingIcon() {
    ensureRoot();
    if (floatingIcon && floatingIcon.isConnected) return;
    floatingIcon = document.createElement("div");
    floatingIcon.id = "prosepilot-icon-btn";
    floatingIcon.textContent = "Pp";
    floatingIcon.title = "ProsePilot";
    floatingIcon.style.cssText =
      `position:fixed;bottom:24px;right:24px;width:36px;height:36px;border-radius:50%;` +
      `background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;font:700 13px ${FONT};` +
      `display:none;align-items:center;justify-content:center;cursor:pointer;user-select:none;` +
      `box-shadow:0 3px 12px rgba(99,102,241,0.4);opacity:0.75;pointer-events:auto;transition:opacity .2s,transform .2s;`;
    floatingIcon.addEventListener("mouseenter", () => { floatingIcon.style.opacity = "1"; floatingIcon.style.transform = "scale(1.08)"; });
    floatingIcon.addEventListener("mouseleave", () => { floatingIcon.style.opacity = "0.75"; floatingIcon.style.transform = "scale(1)"; });
    floatingIcon.addEventListener("mousedown", (e) => e.preventDefault()); // keep the editor focused
    floatingIcon.addEventListener("click", (e) => { e.stopPropagation(); popover ? closePopover() : openPopover(); });
    root.appendChild(floatingIcon);
  }

  function showIcon() {
    createFloatingIcon();
    floatingIcon.style.display = "flex";
  }

  function hideIcon() {
    if (floatingIcon) floatingIcon.style.display = "none";
    closePopover();
  }

  function openPopover() {
    closePopover();
    ensureRoot();
    const modes = [
      { id: "suggest", label: "Suggest corrections", color: "#f59e0b", desc: "Underline errors, click to fix" },
      { id: "auto", label: "Auto-correct", color: "#10b981", desc: "Fix clear typos after you pause" },
      { id: "none", label: "Off", color: "#ef4444", desc: "No checking" },
    ];
    popover = document.createElement("div");
    popover.style.cssText =
      `position:fixed;bottom:70px;right:24px;width:240px;pointer-events:auto;background:#fff;border:1px solid #e5e7eb;` +
      `border-radius:12px;padding:8px;box-shadow:0 8px 30px rgba(0,0,0,0.12);font:13px ${FONT};color:#1f2937;`;
    popover.addEventListener("mousedown", (e) => e.preventDefault());
    popover.innerHTML =
      `<div style="padding:6px 10px;font-size:11px;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:.5px;">Grammar mode</div>` +
      modes.map((m) => `
        <div data-mode="${m.id}" style="display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:8px;cursor:pointer;${currentMode === m.id ? "background:rgba(99,102,241,0.08);" : ""}">
          <div style="width:10px;height:10px;border-radius:50%;border:2px solid ${m.color};background:${currentMode === m.id ? m.color : "transparent"};"></div>
          <div><div style="font-weight:500;">${m.label}</div><div style="font-size:11px;color:#6b7280;">${m.desc}</div></div>
        </div>`).join("") +
      `<div style="border-top:1px solid #f3f4f6;margin:6px 0;"></div>
       <div data-site="off" style="padding:8px 10px;border-radius:8px;cursor:pointer;font-size:12px;color:#b91c1c;">Turn off on ${escapeHtml(location.hostname)}</div>`;
    root.appendChild(popover);

    popover.querySelectorAll("[data-mode]").forEach((opt) => {
      opt.addEventListener("click", async (e) => {
        e.stopPropagation();
        await saveMode(opt.dataset.mode);
        closePopover();
        if (focusedElement) recheck(focusedElement);
      });
    });
    popover.querySelector("[data-site]").addEventListener("click", async (e) => {
      e.stopPropagation();
      await setSiteDisabled(true);
      showToast(`ProsePilot is off on ${location.hostname}. Turn it back on from the toolbar popup.`, "info");
    });
  }

  function closePopover() {
    if (popover) { popover.remove(); popover = null; }
  }

  // ==================== WIRING ====================

  function observeElement(el) {
    monitored.add(el);
    el.addEventListener("input", () => {
      if (isApplying) return;
      // Old underlines no longer line up with the text: hide them until the next check
      clearOverlay();
      hidePopup();
      triggerCheck(el);
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") hidePopup();
      else if (activePopup && e.key.length === 1) hidePopup();
    });
    el.addEventListener("mouseup", () => setTimeout(() => maybeShowPopupAtCaret(el), 0));
    el.addEventListener("scroll", scheduleRedraw, { passive: true });
  }

  function onFocusIn(e) {
    if (siteDisabled || !isExtensionAlive) return;
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    const el = editableHost(target);
    if (!el || !isEligible(el)) return;
    if (!monitored.has(el)) observeElement(el);
    if (focusedElement !== el) clearOverlay();
    focusedElement = el;
    showIcon();
    if (lastCheckedText.get(el) === collectText(el).text && issueMap.has(el)) drawOverlay(el);
    else triggerCheck(el);
  }

  function onFocusOut() {
    setTimeout(() => {
      if (!focusedElement) return;
      const a = deepActiveElement();
      if (a && (a === focusedElement || focusedElement.contains(a))) return;
      if (popover || activePopup) return;
      clearOverlay();
      hideIcon();
      focusedElement = null;
    }, 250);
  }

  function onDocMouseDown(e) {
    const path = e.composedPath ? e.composedPath() : [e.target];
    if (activePopup && !path.includes(activePopup)) hidePopup();
    if (popover && !path.includes(popover) && !path.includes(floatingIcon)) closePopover();
  }

  async function init() {
    await loadSettings();
    listenForSettingChanges();

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("mousedown", onDocMouseDown, true);
    window.addEventListener("scroll", scheduleRedraw, { capture: true, passive: true });
    window.addEventListener("resize", scheduleRedraw, { passive: true });

    // Field already focused when the script loads
    const a = deepActiveElement();
    if (a) onFocusIn({ target: a });

    try {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg.action === "setMode") {
          saveMode(msg.mode);
          if (focusedElement) recheck(focusedElement);
        } else if (msg.action === "setSiteEnabled") {
          setSiteDisabled(!msg.enabled);
        }
      });
    } catch {}
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
