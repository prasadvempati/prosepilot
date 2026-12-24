import { callDeepSeekForRewrite } from "./grammar.js";

export const GENERATE_TONES = [
  "professional", "executive", "concise", "diplomatic", "formal",
  "affirmative", "friendly", "confident", "empathetic", "persuasive", "casual",
] as const;

export type GenerateTone = (typeof GENERATE_TONES)[number];

export interface GenerateRequest {
  prompt: string;
  tone?: GenerateTone;
  length?: "short" | "medium" | "long";
}

const LENGTH_HINT: Record<NonNullable<GenerateRequest["length"]>, string> = {
  short: "Keep it to about 3 sentences.",
  medium: "Keep it to one or two short paragraphs.",
  long: "Write up to four paragraphs.",
};

// Drafts new text from a request. Output is plain text only (no markdown, no preamble)
// so the editor can insert it directly.
export async function generateFromPrompt({ prompt, tone = "professional", length = "medium" }: GenerateRequest): Promise<string> {
  const messages = [
    {
      role: "system",
      content:
        `You write clear, natural English for a writer. Tone: ${tone}. ${LENGTH_HINT[length]} ` +
        "Return only the text to be used, with no title, no quotes, and no explanation.",
    },
    { role: "user", content: prompt },
  ];
  return (await callDeepSeekForRewrite(messages)).trim();
}
