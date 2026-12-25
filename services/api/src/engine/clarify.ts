import { callDeepSeekForRewrite } from "./grammar.js";

export type ClarifyStrength = "light" | "strong";

const INSTRUCTIONS: Record<ClarifyStrength, string> = {
  // Light: correct every error, keeping the author's wording wherever possible.
  light:
    "You correct one sentence. Fix every grammar, spelling, punctuation and word-form error, including subject-verb agreement, " +
    "verb forms, verb tense consistency, pronoun case, missing apostrophes and typos. Keep the author's wording wherever possible and keep the same meaning. Do not change the number of a word the author chose (such as 'data was' or 'data were') unless it is clearly wrong. " +
    "Do not add facts, names, numbers or dates.",
  // Strong: rewrite for clarity and concision, and correct every error.
  strong:
    "You rewrite one sentence so it is correct, clear and concise. Fix every grammar, spelling, punctuation, tense and word-form error. " +
    "You may restructure the sentence and replace wordy phrases with a single precise word where the meaning stays the same. " +
    "Keep the same meaning. Do not add facts, names, numbers or dates.",
};

// Rewrites one whole sentence. Light keeps the author's wording; strong may restructure it.
export async function clarifySentence(sentence: string, strength: ClarifyStrength = "light", context = ""): Promise<string> {
  const messages = [
    {
      role: "system",
      content: INSTRUCTIONS[strength] + " Return only the rewritten sentence, with no quotes and no explanation.",
    },
    // The text before the sentence is only for tense and meaning. It must not be rewritten or returned.
    ...(context ? [{ role: "system", content: "Text before this sentence, for tense and meaning only: " + context }] : []),
    { role: "user", content: sentence },
  ];
  return (await callDeepSeekForRewrite(messages)).trim();
}
