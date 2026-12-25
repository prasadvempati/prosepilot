import { callDeepSeekForRewrite } from "./grammar.js";

// Rewrites one whole sentence so it reads clearly. Unlike the grammar checker and rewrite
// (which only refine and keep the author's wording), this may restructure the sentence,
// but it must keep the same meaning and must not add facts.
export async function clarifySentence(sentence: string): Promise<string> {
  const messages = [
    {
      role: "system",
      content:
        "You rewrite one sentence so it is clear, natural and grammatically correct. " +
        "Keep the same meaning. Do not add facts, names, numbers or dates. " +
        "Return only the rewritten sentence, with no quotes and no explanation.",
    },
    { role: "user", content: sentence },
  ];
  return (await callDeepSeekForRewrite(messages)).trim();
}
