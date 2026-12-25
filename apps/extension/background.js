// ProsePilot Background Service Worker

// nspell (bundled, browser-global — see lib/nspell.js) needs to be loaded before it's used
// below. importScripts is synchronous and only valid in a classic (non-module) service
// worker, which is what manifest.json declares (no "type": "module").
importScripts("lib/nspell.js");

const API_BASE = "https://prosepilot.io";

// --- Local (instant, offline) spellcheck tier ---
//
// Separate from the AI/LanguageTool pipeline in handleCheckInline below — this exists purely
// to close the latency gap vs. native browser/Microsoft Editor spellcheck (see
// docs/local-spellcheck-scope.md). It only ever flags misspelled words; it never touches
// grammar/tone, and it never gates or replaces the AI call — checkInline below still runs on
// every check, unchanged, so grammar coverage can't get worse. This tier is purely additive.
//
// Lazily initialized (not at top-level) because MV3 service workers get evicted after ~30s
// idle, wiping module-level state — a fresh `await getSpellChecker()` next call just re-runs
// this and re-fetches/re-parses the dictionary (a few hundred ms, one-time per wake), rather
// than assuming a previous initialization is still around.
let spellCheckerPromise = null;
function getSpellChecker() {
  if (!spellCheckerPromise) {
    spellCheckerPromise = (async () => {
      const [affRes, dicRes] = await Promise.all([
        fetch(chrome.runtime.getURL("lib/dictionary/index.aff")),
        fetch(chrome.runtime.getURL("lib/dictionary/index.dic")),
      ]);
      const [aff, dic] = await Promise.all([affRes.text(), dicRes.text()]);
      return self.ProsePilotNSpell(aff, dic);
    })().catch((e) => {
      // Reset so the next call retries instead of permanently caching a failed load.
      spellCheckerPromise = null;
      throw e;
    });
  }
  return spellCheckerPromise;
}

async function handleSpellcheckLocal(words, sendResponse) {
  try {
    const spell = await getSpellChecker();
    const results = (words || []).map((word) => {
      if (spell.correct(word)) return { word, misspelled: false, suggestions: [] };
      return { word, misspelled: true, suggestions: spell.suggest(word).slice(0, 3) };
    });
    sendResponse({ results });
  } catch (e) {
    // Fail safe — the AI/LanguageTool tier still covers spelling either way, this tier is
    // purely a speed bonus, so an init/load failure here should never surface as an error.
    sendResponse({ results: [] });
  }
}

// --- Badge update utility ---
function updateBadge(tabId, count) {
  if (count > 0) {
    chrome.action.setBadgeText({ text: count > 99 ? "99+" : String(count), tabId });
    chrome.action.setBadgeBackgroundColor({ color: "#6366f1", tabId });
  } else {
    chrome.action.setBadgeText({ text: "", tabId });
  }
}

// Set once the onboarding tab has been requested in this background session.
let onboardingOpenedThisSession = false;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "prosepilot-check",
    title: "Check grammar with ProsePilot",
    contexts: ["selection"],
  });
  chrome.contextMenus.create({
    id: "prosepilot-ignore",
    title: "Add \"%s\" to ignored words",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "prosepilot-check") {
    try { chrome.action.openPopup(); } catch(e) { /* Edge doesn't support openPopup */ }
  }
  if (info.menuItemId === "prosepilot-ignore") {
    const word = info.selectionText?.trim().toLowerCase();
    if (word) {
      chrome.storage.local.get("prosepilot_ignored_words", (data) => {
        const words = data.prosepilot_ignored_words || [];
        if (!words.includes(word)) {
          words.push(word);
          chrome.storage.local.set({ prosepilot_ignored_words: words });
        }
      });
    }
  }
});

// Track issue counts per tab for badge
const tabIssueCounts = new Map();

function updateTabBadge(tabId, count) {
  tabIssueCounts.set(tabId, count);
  updateBadge(tabId, count);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "setClerkToken") {
    chrome.storage.local.set({ clerkToken: message.token }, () => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.action === "getClerkToken") {
    chrome.storage.local.get("clerkToken", (data) => {
      sendResponse({ clerkToken: data.clerkToken || null });
    });
    return true;
  }

  if (message.action === "getSelection") {
    handleGetSelection(sendResponse);
    return true;
  }

  if (message.action === "applyFix") {
    handleApplyFix(message.original, message.replacement, sendResponse);
    return true;
  }

  if (message.action === "checkInline") {
    handleCheckInline(message.text, sendResponse, !!message.lightweight, sender);
    return true;
  }

  if (message.action === "spellcheckLocal") {
    handleSpellcheckLocal(message.words, sendResponse);
    return true;
  }

  if (message.action === "rewriteText") {
    handleRewriteText(message.text, message.tone, sendResponse);
    return true;
  }

  if (message.action === "injectContentScript") {
    handleInjectContentScript(sendResponse);
    return true;
  }

  if (message.action === "openOnboarding") {
    // Open onboarding at most once. Every page load calls this until onboarding is marked
    // complete, and a user who closes or skips the page never sets that flag, so without this
    // gate each new page opened another onboarding tab. The in-memory flag stops concurrent
    // calls from several tabs racing past the storage check.
    if (onboardingOpenedThisSession) {
      sendResponse({ success: false, reason: "already opened" });
      return true;
    }
    onboardingOpenedThisSession = true;
    chrome.storage.local.get(["prosepilot_onboarding_complete", "prosepilot_onboarding_shown"], (r) => {
      if (r.prosepilot_onboarding_complete || r.prosepilot_onboarding_shown) {
        sendResponse({ success: false, reason: "already shown" });
        return;
      }
      chrome.storage.local.set({ prosepilot_onboarding_shown: true }, () => {
        chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html") });
        sendResponse({ success: true });
      });
    });
    return true;
  }

  if (message.action === "completeOnboarding") {
    chrome.storage.local.set({ prosepilot_onboarding_complete: true });
    sendResponse({ success: true });
    return true;
  }

  // Unknown message — respond to prevent "receiving end does not exist" errors
  sendResponse({ error: "Unknown action: " + (message.action || "none") });
  return false;
});

async function handleGetSelection(sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      sendResponse({ error: "No active tab found" });
      return;
    }

    if (tab.url && /^(chrome|edge|chrome-extension):\/\//.test(tab.url)) {
      sendResponse({ error: "Cannot check grammar on browser pages." });
      return;
    }

    if (typeof chrome.scripting === "undefined") {
      sendResponse({ error: "Extension API not ready. Please reload the extension." });
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return "";
        return sel.toString();
      }
    });

    sendResponse({ text: results?.[0]?.result || "" });
  } catch (err) {
    sendResponse({ error: "Failed to get selection: " + err.message });
  }
}

async function handleApplyFix(original, replacement, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      sendResponse({ error: "No active tab found" });
      return;
    }

    if (typeof chrome.scripting === "undefined") {
      sendResponse({ error: "Extension API not ready." });
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (orig, repl) => {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return { success: false, reason: "no-selection" };

        const selRange = sel.getRangeAt(0);

        // Collect all text nodes within the selection
        const textNodes = [];
        function collectNodes(node) {
          if (node.nodeType === 3) {
            textNodes.push(node);
          } else {
            for (const child of node.childNodes) collectNodes(child);
          }
        }
        collectNodes(selRange.commonAncestorContainer);

        // Build full text and track each node's position
        let fullText = "";
        const nodeInfo = [];
        for (const node of textNodes) {
          nodeInfo.push({ node, start: fullText.length, end: fullText.length + node.textContent.length });
          fullText += node.textContent;
        }

        // Find the original text in the full selection text
        const idx = fullText.indexOf(orig);
        if (idx === -1) return { success: false, reason: "not-found" };

        // Map the character offsets back to DOM nodes
        let startNode = null, startOffset = 0;
        let endNode = null, endOffset = 0;

        for (const info of nodeInfo) {
          if (startNode === null && idx >= info.start && idx < info.end) {
            startNode = info.node;
            startOffset = idx - info.start;
          }
          if (idx + orig.length > info.start && idx + orig.length <= info.end) {
            endNode = info.node;
            endOffset = idx + orig.length - info.start;
            break;
          }
        }

        if (!startNode || !endNode) return { success: false, reason: "range-error" };

        // Create a range for JUST the original text
        const fixRange = document.createRange();
        fixRange.setStart(startNode, startOffset);
        fixRange.setEnd(endNode, endOffset);

        // Delete only the original text
        fixRange.deleteContents();

        // CRITICAL: execCommand always inserts at the page's *current active selection*,
        // not at the Range object we just built. fixRange.deleteContents() only mutated
        // the DOM — it never touched window.getSelection(), which is still the user's
        // original (much larger) highlighted selection from before "Check Selection" was
        // clicked. Without repointing the active selection at fixRange (now collapsed to
        // exactly where the deletion happened), execCommand below would replace the user's
        // ENTIRE original selection with just this one short replacement — wiping out the
        // rest of their selected paragraph. This was silently destroying user text on
        // every "Accept"/"Accept All Fixes" click.
        sel.removeAllRanges();
        sel.addRange(fixRange);

        // Insert replacement — preserve line breaks as <br>
        if (repl.includes("\n")) {
          const html = repl.replace(/\n/g, "<br>");
          document.execCommand("insertHTML", false, html);
        } else {
          document.execCommand("insertText", false, repl);
        }

        return { success: true };
      },
      args: [original, replacement]
    });

    sendResponse(results?.[0]?.result || { success: false, reason: "script-error" });
  } catch (err) {
    sendResponse({ error: "Failed to apply fix: " + err.message });
  }
}

// --- Inline grammar check (called by content script) ---
const inlineCache = new Map();
const INLINE_CACHE_MAX = 500;

// Bearer token for API calls: the personal key from Settings first, then the sign-in token.
async function getBearerToken() {
  const stored = await chrome.storage.local.get(["prosepilotApiKey", "clerkToken", "prosepilot_clerk_token"]);
  return stored.prosepilotApiKey || stored.clerkToken || stored.prosepilot_clerk_token || null;
}

// Brand names always get their correct capitals. Repeated identical suggestions are counted.
const BRAND_TERMS = { prosepilot: "ProsePilot", adara: "Adara", grammarly: "Grammarly", deepseek: "DeepSeek", languagetool: "LanguageTool" };

function finalizeIssues(issues, text) {
  const B = String.fromCharCode(92);
  const kept = (issues || []).filter((issue) => {
    if (!issue.original || issue.original === issue.replacement) return false;
    // A suggestion spanning two sentences would merge them, so it is dropped.
    const inner = String(issue.original).trim().slice(0, -1);
    if (inner.indexOf(".") >= 0 || inner.indexOf("!") >= 0 || inner.indexOf("?") >= 0) return false;
    // A split brand name ("prose pilot") is never a correct suggestion.
    const canonical = BRAND_TERMS[String(issue.original).toLowerCase().split(" ").join("")];
    return !(canonical && issue.replacement !== canonical);
  });
  const found = [];
  const splitRe = new RegExp(B + "bprose[ ]+pilot" + B + "b", "gi");
  let sm;
  while ((sm = splitRe.exec(text)) !== null) {
    found.push({ id: "brand_" + found.length, original: sm[0], replacement: "ProsePilot", category: "spelling", explanation: "Brand name: write it as one word, ProsePilot.", startUtf16: sm.index, confidence: 0.99, safeAuto: false });
  }
  Object.keys(BRAND_TERMS).forEach((key) => {
    const re = new RegExp(B + "b" + key + B + "b", "gi");
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] !== BRAND_TERMS[key]) {
        found.push({ id: "brand_" + found.length, original: m[0], replacement: BRAND_TERMS[key], category: "spelling", explanation: "Brand name: write it as " + BRAND_TERMS[key] + ".", startUtf16: m.index, confidence: 0.99, safeAuto: false });
      }
    }
  });
  const byKey = {};
  const out = [];
  kept.concat(found).forEach((issue) => {
    const key = issue.original + "|" + issue.replacement;
    if (byKey[key]) { byKey[key].count += issue.count || 1; return; }
    byKey[key] = Object.assign({}, issue, { count: 1 });
    out.push(byKey[key]);
  });
  return out;
}

async function handleCheckInline(text, sendResponse, lightweight = false, sender = null) {
  try {
    // Cache check — don't re-check same text. Namespaced by lightweight/full so a fast
    // rule+LanguageTool-only result can never be handed back to satisfy a later request
    // that expects the full DeepSeek-inclusive check for the same text.
    const cacheKey = (lightweight ? "L:" : "F:") + text.trim().toLowerCase();
    if (inlineCache.has(cacheKey)) {
      sendResponse({ issues: inlineCache.get(cacheKey) });
      return;
    }

    // Try ProsePilot API first
    let issues = [];
    let prosePilotSucceeded = false;
    try {
      const clerkToken = await getBearerToken();
      const headers = { "Content-Type": "application/json" };
      if (clerkToken) headers["Authorization"] = `Bearer ${clerkToken}`;

      const response = await fetch(`${API_BASE}/v1/check`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text, mode: "review", lightweight }),
        // DeepSeek round-trips regularly took 2.3-4.5s in testing, right up against the old
        // 5s ceiling — several requests were observed getting aborted at exactly the 5.0s
        // mark, forcing a silent fallback to the much weaker LanguageTool checker even
        // though the real engine would have answered a moment later. Give it real headroom.
        signal: AbortSignal.timeout(15000),
      });

      if (response.ok) {
        const data = await response.json();
        issues = (data.issues || []).map((i) => ({
          id: i.id,
          category: i.category,
          rule: i.rule ?? null,
          original: i.original,
          replacement: i.replacement,
          explanation: i.explanation,
          startUtf16: i.startUtf16 ?? i.start ?? null,
          confidence: i.confidence ?? 0.85,
          safeAuto: i.safeAuto ?? ((i.category === "spelling" || i.category === "grammar") && (i.confidence ?? 0.85) >= 0.85),
        }));
        // The call succeeded — a legitimately empty array means the AI + rule engine
        // reviewed the text and found nothing wrong. That's a real result, not a failure,
        // and must NOT be treated the same as "the API was unreachable."
        prosePilotSucceeded = true;
      }
    } catch (e) {
      // ProsePilot API unavailable — fall through to LanguageTool
    }

    // Fallback: LanguageTool public API (free, no key needed) — only when the ProsePilot
    // call itself failed (network error, timeout, non-2xx). Previously this also fired
    // whenever ProsePilot succeeded but simply found zero issues, which meant a clean,
    // context-aware "no issues" result from the real engine could get silently overridden
    // by LanguageTool's weaker, non-contextual dictionary spellcheck (e.g. suggesting the
    // capitalized name "Wen" for the typo "wen" instead of recognizing it should be "when").
    if (!prosePilotSucceeded) {
      issues = await checkWithLanguageTool(text);
    }

    // Cache for 60 seconds
    issues = finalizeIssues(issues, text);
    inlineCache.set(cacheKey, issues);
    if (inlineCache.size > INLINE_CACHE_MAX) {
      // Evict oldest entry
      const firstKey = inlineCache.keys().next().value;
      inlineCache.delete(firstKey);
    }
    setTimeout(() => inlineCache.delete(cacheKey), 60000);

    // Update badge for the sender's tab
    if (sender?.tab?.id) {
      updateTabBadge(sender.tab.id, issues.length);
    }
    sendResponse({ issues });
  } catch (err) {
    // Logged so a silent failure here shows up in the service worker console.
    console.error("[ProsePilot] checkInline failed:", err);
    sendResponse({ issues: [] });
  }
}

// --- Rewrite (called by content script's "Rewrite with AI" tone picker) ---
// Unlike handleCheckInline, this has no LanguageTool fallback (LT doesn't do rewrites) and
// no cache — a rewrite is a deliberate, user-initiated one-off action, not a per-keystroke
// check, so there's no repeat-request volume worth caching and no stale-result risk to avoid.
async function handleRewriteText(text, tone, sendResponse) {
  try {
    const clerkToken = await getBearerToken();
    const headers = { "Content-Type": "application/json" };
    if (clerkToken) headers["Authorization"] = `Bearer ${clerkToken}`;

    const response = await fetch(`${API_BASE}/v1/rewrite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text, tone }),
      // Must stay LONGER than the server's own DeepSeek call timeout (30s, see
      // callDeepSeek's AbortSignal.timeout in services/api/src/engine/grammar.ts) — otherwise
      // this client-side abort fires first on a normal-but-slow response, killing a request
      // the server would have completed or failed on its own terms a few seconds later, and
      // showing a false "timed out" error. 60s gives the server's 30s ample room — rewrites
      // produce longer prompts than grammar checks and DeepSeek can take 30-40s on them.
      signal: AbortSignal.timeout(60000),
    });

    if (!response.ok) {
      let message = "Rewrite failed. Please try again.";
      try {
        const errBody = await response.json();
        if (errBody?.message) message = errBody.message;
      } catch (e) { /* non-JSON error body — use default message */ }
      sendResponse({ error: message });
      return;
    }

    const data = await response.json();
    sendResponse({ result: data.result, usage: data.usage });
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    sendResponse({ error: isTimeout ? "Rewrite timed out. Please try again." : "Rewrite failed. Please check your connection." });
  }
}

async function checkWithLanguageTool(text) {
  try {
    const params = new URLSearchParams();
    params.append("text", text);
    params.append("language", "en-US");
    params.append("enabledOnly", "false");

    const response = await fetch("https://api.languagetool.org/v2/check", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) return [];

    const data = await response.json();
    return (data.matches || []).map((match) => {
      const category = mapLTCategory(match.rule?.category?.id || "");
      const confidence = match.replacements?.length > 0 ? 0.95 : 0.7;
      const replacement = match.replacements?.[0]?.value || text.slice(match.offset, match.offset + match.length);

      return {
        id: `lt_${match.rule?.id || "unknown"}`,
        category,
        original: text.slice(match.offset, match.offset + match.length),
        replacement,
        explanation: match.message || "Grammar issue detected",
        startUtf16: match.offset,
        confidence,
        safeAuto: confidence >= 0.85 && (category === "spelling" || category === "grammar") && match.replacements?.length <= 2,
      };
    });
  } catch (e) {
    return [];
  }
}

function mapLTCategory(categoryId) {
  if (!categoryId) return "grammar";
  const id = categoryId.toUpperCase();
  if (id.includes("SPELL") || id.includes("TYPO")) return "spelling";
  if (id.includes("GRAMMAR")) return "grammar";
  if (id.includes("PUNCT")) return "punctuation";
  if (id.includes("STYLE")) return "style";
  if (id.includes("CASING")) return "spelling";
  return "grammar";
}

// --- Inject content script on demand (no host_permissions needed) ---
async function handleInjectContentScript(sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      sendResponse({ error: "No active tab" });
      return;
    }

    if (tab.url && /^(chrome|edge|chrome-extension):\/\//.test(tab.url)) {
      sendResponse({ error: "Cannot run on browser pages" });
      return;
    }

    // Inject content.js into the active tab
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });

    sendResponse({ success: true });
  } catch (err) {
    sendResponse({ error: err.message });
  }
}
