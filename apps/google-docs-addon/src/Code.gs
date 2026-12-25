/**
 * ProsePilot Google Docs Add-on — Server-side Code
 * Handles document operations and communicates with ProsePilot API
 */

const API_BASE = 'https://prosepilot.io';
const PROSEPILOT_SIDEBAR_ID = 'prosepilot-sidebar';

/**
 * Triggered when the add-on is opened from the Google Docs add-on menu
 */
function onHomepageOpen(e) {
  return createSidebarCard();
}

/**
 * Triggered when file scope is granted
 */
function onFileScopeGranted(e) {
  return createSidebarCard();
}

/**
 * Opens the ProsePilot sidebar
 */
function openSidebar() {
  const ui = DocumentApp.getUi();
  const html = HtmlService.createHtmlOutputFromFile('sidebar')
    .setTitle('ProsePilot')
    .setWidth(360);
  ui.showSidebar(html);
}

/**
 * Creates the main sidebar card for the add-on home page
 */
function createSidebarCard() {
  const card = CardService.newCardBuilder();
  
  const header = CardService.newCardHeader()
    .setTitle('ProsePilot')
    .setSubtitle('Your Writing Co-Pilot')
    .setImageUrl('https://prosepilot.io/icons/icon128.png')
    .setImageStyle(CardService.ImageStyle.CIRCLE);
  
  const section = CardService.newCardSection()
    .setHeader('Write like you. Only better.')
    .addWidget(CardService.newTextParagraph()
      .setText('ProsePilot fixes grammar, spelling, and punctuation — without changing your voice. We only refine, never rewrite.'))
    .addWidget(CardService.newButtonSet()
      .addButton(CardService.newTextButton()
        .setText('Open ProsePilot')
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setOnClickAction(CardService.newAction()
          .setFunctionName('openSidebar'))))
    .addWidget(CardService.newButtonSet()
      .addButton(CardService.newTextButton()
        .setText('Check Document')
        .setOnClickAction(CardService.newAction()
          .setFunctionName('checkDocument'))))
    .addWidget(CardService.newTextParagraph()
      .setText('Voice Preservation Score: 94% — Most tools would change ~40% of your style. We keep you sounding like you.')
      .setWrapText(true));
  
  card.setHeader(header).addSection(section);
  return card.build();
}

/**
 * Checks the current document for grammar issues
 */
function checkDocument() {
  const doc = DocumentApp.getActiveDocument();
  const text = doc.getBody().getText();

  if (!text || text.trim().length < 10) {
    showNotification('Document is too short to check');
    return [];
  }

  // The sidebar's Check button receives these and renders them (onCheckSuccess in sidebar.html).
  return applyBrandRules(dedupeIssues(checkTextWithAPI(text)), text);
}

const IGNORED_WORDS_KEY = 'prosepilot_ignored_words';

/**
 * Words the user chose to ignore, stored per user so they stay ignored in every document.
 */
function getIgnoredWordList() {
  try {
    return JSON.parse(PropertiesService.getUserProperties().getProperty(IGNORED_WORDS_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

/**
 * Adds a word to the ignore list. Called from the sidebar Ignore button.
 */
function ignoreWord(word) {
  const key = String(word || '').trim().toLowerCase();
  if (!key) return { ok: false, message: 'Nothing to ignore.' };
  const list = getIgnoredWordList();
  if (list.indexOf(key) < 0) list.push(key);
  PropertiesService.getUserProperties().setProperty(IGNORED_WORDS_KEY, JSON.stringify(list));
  return { ok: true };
}

const PROTECTED_SENTENCES_KEY = 'prosepilot_protected_sentences';

/**
 * Sentences the user accepted from Clarify. Issues inside them are not shown again while the
 * sentence is still in the document, so an accepted rewrite is not picked apart again.
 */
function getProtectedSentences() {
  try {
    return JSON.parse(PropertiesService.getUserProperties().getProperty(PROTECTED_SENTENCES_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function protectSentence(sentence) {
  const text = String(sentence || '').trim();
  if (!text) return { ok: false, message: 'Nothing to protect.' };
  const list = getProtectedSentences().filter((s) => s !== text);
  list.push(text);
  PropertiesService.getUserProperties().setProperty(PROTECTED_SENTENCES_KEY, JSON.stringify(list.slice(-200)));
  return { ok: true };
}

const BRAND_TERMS = { prosepilot: 'ProsePilot', adara: 'Adara', grammarly: 'Grammarly', deepseek: 'DeepSeek', languagetool: 'LanguageTool' };

/**
 * Brand names get their correct capitals. A suggestion that splits a brand name (for example
 * "prose pilot") is dropped, and any wrong spelling of a brand name is added as an issue.
 */
function applyBrandRules(issues, text) {
  // Word boundary, built from a character code so the escaping cannot be lost in editing.
  const B = String.fromCharCode(92);
  const kept = (issues || []).filter((issue) => {
    const squashed = String(issue.original || '').toLowerCase().split(' ').join('');
    const canonical = BRAND_TERMS[squashed];
    return !(canonical && issue.replacement !== canonical);
  });
  const found = [];
  // Split form of the brand name, for example "prose pilot" with one or more spaces.
  const splitRe = new RegExp(B + 'bprose[ ]+pilot' + B + 'b', 'gi');
  let sm;
  while ((sm = splitRe.exec(text)) !== null) {
    found.push({ original: sm[0], replacement: 'ProsePilot', category: 'spelling', explanation: 'Brand name: write it as one word, ProsePilot.', confidence: 0.99 });
  }
  Object.keys(BRAND_TERMS).forEach((key) => {
    const canonical = BRAND_TERMS[key];
    const re = new RegExp(B + 'b' + key + B + 'b', 'gi');
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] !== canonical) {
        found.push({ original: m[0], replacement: canonical, category: 'spelling', explanation: 'Brand name: write it as ' + canonical + '.', confidence: 0.99 });
      }
    }
  });
  // Brand corrections are not hidden by the ignore list, which only applies to ordinary words.
  const seen = {};
  const byKey = {};
  const merged = [];
  kept.concat(found).forEach((issue) => {
    const key = issue.original + '|' + issue.replacement;
    if (byKey[key]) {
      byKey[key].count += issue.count || 1;
      return;
    }
    byKey[key] = Object.assign({ count: 1 }, issue);
    merged.push(byKey[key]);
  });
  return merged;
}

/**
 * Removes repeated suggestions (same wording and same fix), keeping the first one.
 */
function dedupeIssues(issues) {
  const ignored = getIgnoredWordList();
  // Only sentences that are still in the document count.
  const bodyText = DocumentApp.getActiveDocument().getBody().getText();
  const protectedNow = getProtectedSentences().filter((t) => bodyText.indexOf(t) >= 0);
  const byKey = {};
  const result = [];
  (issues || []).forEach((issue) => {
    // A suggestion that changes nothing is not an issue.
    if (!issue.original || issue.original === issue.replacement) return;
    // Words the user chose to ignore are never flagged again.
    if (ignored.indexOf(String(issue.original).trim().toLowerCase()) >= 0) return;
    // Issues inside a sentence the user accepted from Clarify are not shown again.
    if (protectedNow.some((t) => t.indexOf(issue.original) >= 0)) return;
    // The same wording and fix counts as one issue, shown with how many times it appears.
    const key = issue.original + '|' + issue.replacement;
    if (byKey[key]) {
      byKey[key].count += 1;
      return;
    }
    byKey[key] = Object.assign({}, issue, { count: 1 });
    result.push(byKey[key]);
  });
  return result;
}

/**
 * Replaces every occurrence of original with replacement, up to the number the sidebar counted.
 * Called from the sidebar Accept all button. Returns { ok, count } or { ok:false, message }.
 */
function applyFixAll(original, replacement, expected) {
  if (!original) return { ok: false, message: 'Nothing to replace.' };
  const B = String.fromCharCode(92);
  const SPECIAL = '.*+?^${}()|[]' + B;
  let pattern = '';
  for (const ch of original) {
    pattern += SPECIAL.indexOf(ch) >= 0 ? B + ch : ch;
  }
  const body = DocumentApp.getActiveDocument().getBody();
  const limit = Math.min(Math.max(1, Number(expected) || 1), 100);
  let count = 0;
  while (count < limit) {
    const found = body.findText(pattern);
    if (!found) break;
    const element = found.getElement().asText();
    const start = found.getStartOffset();
    const end = found.getEndOffsetInclusive();
    element.deleteText(start, end);
    element.insertText(start, replacement);
    count += 1;
  }
  if (count === 0) {
    return { ok: false, message: 'This text is no longer in the document. Run Check Document again.' };
  }
  return { ok: true, count: count };
}

/**
 * Replaces the first occurrence of original with replacement in the document body.
 * Called from the sidebar Accept button. Returns { ok, message }.
 */
function applyFix(original, replacement) {
  if (!original) return { ok: false, message: 'Nothing to replace.' };
  const body = DocumentApp.getActiveDocument().getBody();
  // Escape regex special characters one by one (built from char codes, no backslash literals).
  const BACKSLASH = String.fromCharCode(92);
  const SPECIAL = '.*+?^${}()|[]' + BACKSLASH;
  let pattern = '';
  for (const ch of original) {
    pattern += SPECIAL.indexOf(ch) >= 0 ? BACKSLASH + ch : ch;
  }
  const found = body.findText(pattern);
  if (!found) {
    return { ok: false, message: 'This text is no longer in the document. Run Check Document again.' };
  }
  const element = found.getElement().asText();
  const start = found.getStartOffset();
  const end = found.getEndOffsetInclusive();
  element.deleteText(start, end);
  element.insertText(start, replacement);
  return { ok: true };
}

/**
 * Checks text with ProsePilot API
 */
function checkTextWithAPI(text) {
  try {
    const response = UrlFetchApp.fetch(`${API_BASE}/v1/check`, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ text, mode: 'review' }),
      muteHttpExceptions: true,
      headers: {
        'Authorization': `Bearer ${getAuthToken()}`
      }
    });
    
    if (response.getResponseCode() === 200) {
      const data = JSON.parse(response.getContentText());
      return data.issues || [];
    }
  } catch (e) {
    console.error('API check failed:', e);
  }
  
  // Fallback to local grammar check
  return localGrammarCheck(text);
}

const API_KEY_PROPERTY = 'prosepilot_api_key';

/**
 * Saves the personal key from the settings page. Keys start with "pp_".
 */
function saveApiKey(key) {
  const value = String(key || '').trim();
  if (!value.startsWith('pp_')) {
    return { ok: false, message: 'That does not look like a ProsePilot key. It starts with pp_.' };
  }
  PropertiesService.getUserProperties().setProperty(API_KEY_PROPERTY, value);
  return { ok: true };
}

/**
 * Tells the settings page whether a key is saved, without revealing it.
 */
function hasApiKey() {
  return { set: !!PropertiesService.getUserProperties().getProperty(API_KEY_PROPERTY) };
}

/**
 * Finds the whole sentence that contains original, rewrites it for clarity via the API, and
 * returns both. Called from the sidebar Clarify button. Returns { ok, sentence, clarified } or { ok:false, message }.
 */
function clarifyAround(original, strength) {
  const body = DocumentApp.getActiveDocument().getBody().getText();
  const at = body.indexOf(original);
  if (!original || at < 0) {
    return { ok: false, message: 'This text is no longer in the document. Run Check Document again.' };
  }
  let start = 0;
  for (let k = at - 1; k >= 0; k--) {
    if ('.!?\n'.indexOf(body.charAt(k)) >= 0) { start = k + 1; break; }
  }
  let end = body.length - 1;
  for (let k = at + original.length; k < body.length; k++) {
    if ('.!?\n'.indexOf(body.charAt(k)) >= 0) { end = k; break; }
  }
  const sentence = body.slice(start, end + 1).trim();

  const response = UrlFetchApp.fetch(`${API_BASE}/v1/clarify`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ text: sentence, strength: strength === 'strong' ? 'strong' : 'light', context: body.slice(Math.max(0, start - 300), start).trim() }),
    muteHttpExceptions: true,
    headers: { 'Authorization': `Bearer ${getAuthToken()}` },
  });
  let data = {};
  try { data = JSON.parse(response.getContentText()); } catch (e) { /* not JSON */ }
  if (response.getResponseCode() !== 200 || !data.text) {
    return { ok: false, message: data.message || 'Clarify failed. Check that your ProsePilot key is saved in Settings.' };
  }
  return { ok: true, sentence: sentence, clarified: data.text };
}

/**
 * Gets the auth token for API calls
 */
function getAuthToken() {
  // The personal key from Settings takes priority; the sign-in token is kept as a fallback.
  const props = PropertiesService.getUserProperties();
  return props.getProperty('prosepilot_api_key') || props.getProperty('prosepilot_clerk_token') || '';
}

/**
 * Local grammar check fallback (mirrors API rules)
 */
function localGrammarCheck(text) {
  const issues = [];
  
  const rules = [
    // Capitalization
    { pattern: /([.!?]\s+)([a-z])/g, replacement: (_m, p1, p2) => p1 + p2.toUpperCase(), category: 'grammar', explanation: 'Capitalize the first word of a new sentence.' },
    { pattern: /^([a-z])/, replacement: (_m, letter) => letter.toUpperCase(), category: 'grammar', explanation: 'Capitalize the first word of a sentence.' },
    { pattern: /\bProsepilot\b/g, replacement: 'ProsePilot', category: 'spelling', explanation: "Proper noun 'ProsePilot' should be capitalized correctly." },
    { pattern: /\bGrammarly\b/gi, replacement: 'Grammarly', category: 'spelling', explanation: "Proper noun 'Grammarly' should be capitalized correctly." },
    { pattern: /\bMicrosoft\b/gi, replacement: 'Microsoft', category: 'spelling', explanation: "Proper noun 'Microsoft' should be capitalized correctly." },
    { pattern: /\bGoogle\b/gi, replacement: 'Google', category: 'spelling', explanation: "Proper noun 'Google' should be capitalized correctly." },
    { pattern: /\bOpenai\b/g, replacement: 'OpenAI', category: 'spelling', explanation: "Proper noun 'OpenAI' should be capitalized correctly." },
    { pattern: /\bDeepseek\b/g, replacement: 'DeepSeek', category: 'spelling', explanation: "Proper noun 'DeepSeek' should be capitalized correctly." },
    
    // Punctuation
    { pattern: /(\w) ,/g, replacement: '$1,', category: 'punctuation', explanation: 'Remove space before comma.' },
    { pattern: /(\w) \./g, replacement: '$1.', category: 'punctuation', explanation: 'Remove space before period.' },
    { pattern: /(\w) ;/g, replacement: '$1;', category: 'punctuation', explanation: 'Remove space before semicolon.' },
    { pattern: /(\w) :/g, replacement: '$1:', category: 'punctuation', explanation: 'Remove space before colon.' },
    { pattern: /(\w) \)/g, replacement: '$1)', category: 'punctuation', explanation: 'Remove space before closing parenthesis.' },
    { pattern: /  +/g, replacement: ' ', category: 'style', explanation: 'Remove extra spaces.' },
    { pattern: /^([A-Z][^.!?}\n"]+)$/m, replacement: '$1.', category: 'punctuation', explanation: 'Sentences should end with a period.' },
    { pattern: /\.\./g, replacement: '...', category: 'punctuation', explanation: 'Use an ellipsis (...) not double periods.' },
    { pattern: /\b(If|When|While|Although|Because|Since|Unless|After|Before|Until|Once|Whenever|Wherever|Whether)\s+([^,]+?)\s+([A-Z][a-z]*)/g, replacement: '$1 $2, $3', category: 'punctuation', explanation: 'Use a comma after an introductory or conditional clause.' },
    
    // Word form errors
    { pattern: /\bour discussing\b/gi, replacement: 'our discussion', category: 'grammar', explanation: 'Use the noun form \'discussion\' after a possessive, not the gerund \'discussing\'.' },
    { pattern: /\btheir discussing\b/gi, replacement: 'their discussion', category: 'grammar', explanation: 'Use the noun form \'discussion\' after a possessive, not the gerund \'discussing\'.' },
    { pattern: /\bthe discussing\b/gi, replacement: 'the discussion', category: 'grammar', explanation: 'Use the noun form \'discussion\' after \'the\', not the gerund \'discussing\'.' },
    { pattern: /\ba discussing\b/gi, replacement: 'a discussion', category: 'grammar', explanation: 'Use the noun form \'discussion\' after \'a\', not the gerund \'discussing\'.' },
    
    // Uncountable nouns
    { pattern: /\bfoods\b/gi, replacement: 'food', category: 'grammar', explanation: '\'Food\' is typically uncountable. Use \'food\' not \'foods\'.' },
    { pattern: /\binformations\b/gi, replacement: 'information', category: 'grammar', explanation: '\'Information\' is uncountable. Use \'information\' not \'informations\'.' },
    { pattern: /\badvices\b/gi, replacement: 'advice', category: 'grammar', explanation: '\'Advice\' is uncountable. Use \'advice\' not \'advices\'.' },
    { pattern: /\bequipments\b/gi, replacement: 'equipment', category: 'grammar', explanation: '\'Equipment\' is uncountable. Use \'equipment\' not \'equipments\'.' },
    { pattern: /\bfurnitures\b/gi, replacement: 'furniture', category: 'grammar', explanation: '\'Furniture\' is uncountable. Use \'furniture\' not \'furnitures\'.' },
    { pattern: /\bstaffs\b/gi, replacement: 'staff', category: 'grammar', explanation: '\'Staff\' is typically uncountable. Use \'staff\' not \'staffs\'.' },
    { pattern: /\bhomeworks\b/gi, replacement: 'homework', category: 'grammar', explanation: '\'Homework\' is uncountable. Use \'homework\' not \'homeworks\'.' },
    
    // Missing object pronoun
    { pattern: /\b(finished|completed|submitted|reviewed|approved|processed|resolved|addressed|handled|finished up|wrapped up) (on time|early|late|before|after|today|yesterday|this week|last week|this month|next week)\b/gi, replacement: '$1 it $2', category: 'grammar', explanation: 'This verb typically needs a direct object. Add \'it\' to clarify what was finished.' },
    
    // Adjective-noun word order
    { pattern: /\bupgrade premium\b/gi, replacement: 'premium upgrade', category: 'style', explanation: 'Adjective before noun: \'premium upgrade\' not \'upgrade premium\'.' },
    { pattern: /\breport inspection\b/gi, replacement: 'inspection report', category: 'style', explanation: 'Adjective before noun: \'inspection report\' not \'report inspection\'.' },
    { pattern: /\binspection site visit\b/gi, replacement: 'site visit inspection', category: 'style', explanation: 'Reorder: \'site visit inspection\' not \'inspection site visit\'.' },
  ];
  
  for (const rule of rules) {
    let match;
    rule.pattern.lastIndex = 0;
    while ((match = rule.pattern.exec(text)) !== null) {
      const fixed = typeof rule.replacement === 'function' 
        ? match[0].replace(rule.pattern, rule.replacement)
        : match[0].replace(rule.pattern, rule.replacement);
      
      if (fixed && fixed !== match[0]) {
        issues.push({
          id: `rule_${issues.length}`,
          original: match[0],
          replacement: fixed,
          category: rule.category,
          explanation: rule.explanation,
          confidence: 0.99,
        });
      }
    }
  }
  
  return issues;
}

/**
 * Shows a notification toast
 */
function showNotification(message) {
  DocumentApp.getUi().alert(message);
}

/**
 * Menu item: Open ProsePilot sidebar
 */
function onOpen(e) {
  DocumentApp.getUi()
    .createAddonMenu()
    .addItem('Open ProsePilot', 'openSidebar')
    .addItem('Check Document', 'checkDocument')
    .addSeparator()
    .addItem('Settings', 'openSettings')
    .addToUi();
}

/**
 * Opens settings sidebar
 */
function openSettings() {
  const html = HtmlService.createHtmlOutputFromFile('settings')
    .setTitle('ProsePilot Settings')
    .setWidth(360);
  DocumentApp.getUi().showSidebar(html);
}

function onInstall(e) {
  onOpen(e);
}

/**
 * Gets ignored words from user properties
 */
function getIgnoredWords() {
  const props = PropertiesService.getUserProperties();
  const words = props.getProperty('prosepilot_ignored_words');
  return words ? JSON.parse(words) : [];
}

/**
 * Adds an ignored word
 */
function addIgnoredWord(word) {
  const words = getIgnoredWords();
  if (!words.includes(word)) {
    words.push(word);
    PropertiesService.getUserProperties().setProperty('prosepilot_ignored_words', JSON.stringify(words));
  }
  return getIgnoredWords();
}

/**
 * Removes an ignored word
 */
function removeIgnoredWord(word) {
  const words = getIgnoredWords();
  const filtered = words.filter(w => w !== word);
  PropertiesService.getUserProperties().setProperty('prosepilot_ignored_words', JSON.stringify(filtered));
  return getIgnoredWords();
}

/**
 * Opens a URL in a new tab
 */
function openUrl(url) {
  return HtmlService.createHtmlOutput(
    `<script>window.open('${url}'); google.script.host.close();</script>`
  ).setWidth(100).setHeight(100);
}

/**
 * Rewrites the sentence where the cursor is, even when the checker found nothing. Uses the
 * word at the cursor to locate the sentence. Returns { ok, sentence, clarified } or { ok:false, message }.
 */
function clarifyAtCursor(strength) {
  const doc = DocumentApp.getActiveDocument();
  const cursor = doc.getCursor();
  const element = cursor ? cursor.getElement() : null;
  if (!element || element.getType() !== DocumentApp.ElementType.TEXT) {
    return { ok: false, message: 'Click inside the sentence you want to clarify, then try again.' };
  }
  const text = element.asText().getText();
  const at = Math.min(cursor.getOffset(), text.length);
  let s = at;
  let e = at;
  while (s > 0 && /[A-Za-z']/.test(text.charAt(s - 1))) s--;
  while (e < text.length && /[A-Za-z']/.test(text.charAt(e))) e++;
  const word = text.slice(s, e).trim();
  if (!word) {
    return { ok: false, message: 'Click on a word inside the sentence you want to clarify.' };
  }
  return clarifyAround(word, strength);
}

