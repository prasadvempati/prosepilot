import type { FastifyInstance } from "fastify";
import { verifyRequest } from "../middleware/auth.js";
import { generateFromPrompt, GENERATE_TONES } from "../engine/generate.js";

const MAX_PROMPT_CHARS = 2000;

export async function generateRoutes(app: FastifyInstance) {
  // POST /v1/generate - draft text from a short prompt
  app.post("/v1/generate", { preHandler: [verifyRequest] }, async (request, reply) => {
    const { prompt, tone = "professional", length = "medium" } = (request.body ?? {}) as any;

    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      return reply.status(400).send({ error: "PROMPT_REQUIRED", message: "Prompt is required" });
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      return reply.status(400).send({ error: "PROMPT_TOO_LARGE", message: `Prompt exceeds ${MAX_PROMPT_CHARS} characters` });
    }
    if (!(GENERATE_TONES as readonly string[]).includes(tone)) {
      return reply.status(400).send({ error: "INVALID_TONE", message: `Invalid tone. Must be one of: ${GENERATE_TONES.join(", ")}` });
    }
    if (!["short", "medium", "long"].includes(length)) {
      return reply.status(400).send({ error: "INVALID_LENGTH", message: "Length must be short, medium or long" });
    }

    try {
      const text = await generateFromPrompt({ prompt: prompt.trim(), tone, length });
      return reply.send({ text });
    } catch {
      return reply.status(500).send({ error: "INTERNAL_ERROR", message: "Generation failed" });
    }
  });
}
