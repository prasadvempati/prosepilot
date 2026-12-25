import { callDeepSeekForRewrite } from "./grammar.js";

export type ClarifyStrength = "light" | "strong";

const INSTRUCTIONS: Record<ClarifyStrength, string> = {
  // Light: keep the author's wording and change only what is needed for clarity.
  light:
    "You rewrite one sentence so it is clear, natural and grammatically correct. " +
    "Keep the author's wording wherever possible and change only what is needed. " +
    "Keep the same meaning. Do not add facts, names, numbers or dates.",
  // Strong: restructure the sentence and use more precise, shorter words where they keep the meaning.
  strong:
    "You rewrite one sentence so it is as clear and concise as possible. " +
    "You may restructure it and replace wordy phrases with a single precise word where the meaning stays the same. " +
    "Keep the same meaning. Do not add facts, names, numbers or dates.",
};

// Rewrites one whole sentence. Light keeps the author's wording; strong may restructure it.
export async function clarifySentence(sentence: string, strength: ClarifyStrength = "light"): Promise<string> {
  const messages = [
    {
      role: "system",
      content: INSTRUCTIONS[strength] + " Return only the rewritten sentence, with no quotes and no explanation.",
    },
    { role: "user", content: sentence },
  ];
  return (await callDeepSeekForRewrite(messages)).trim();
}
