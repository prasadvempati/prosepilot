import type { FastifyInstance } from "fastify";
import { and, eq, gte, sql } from "drizzle-orm";
import { verifyRequest } from "../middleware/auth.js";
import { generateFromPrompt, GENERATE_TONES } from "../engine/generate.js";
import { db } from "../db/index.js";
import { users, usageEvents } from "../db/schema.js";

const MAX_PROMPT_CHARS = 2000;
// Monthly limit for signed-in users, same as the grammar check (routes/check.ts).
const MONTHLY_LIMIT = 100000;

export async function generateRoutes(app: FastifyInstance) {
  // POST /v1/generate - draft text from a short prompt. Sign-in required.
  app.post("/v1/generate", { preHandler: [verifyRequest] }, async (request, reply) => {
    const clerkUserId: string | null = (request as any).auth?.userId ?? null;
    if (!clerkUserId) {
      return reply.status(401).send({ error: "SIGN_IN_REQUIRED", message: "Sign in to use Generate" });
    }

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
      // Usage limit: checked up front. Skipped if the DB is unavailable or the user has no
      // row yet, matching the grammar check.
      let userDbId: string | null = null;
      try {
        const userRows = await db.select({ id: users.id }).from(users).where(eq(users.clerkId, clerkUserId)).limit(1);
        userDbId = userRows[0]?.id ?? null;
        if (userDbId) {
          const periodStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
          const usageResult = await db
            .select({ totalChars: sql<number>`coalesce(sum(${usageEvents.characterCount}), 0)` })
            .from(usageEvents)
            .where(and(eq(usageEvents.actorId, userDbId), gte(usageEvents.createdAt, periodStart)));
          const charsUsed = Number(usageResult[0]?.totalChars || 0);
          if (charsUsed + prompt.length > MONTHLY_LIMIT) {
            return reply.status(429).send({
              error: "USAGE_LIMIT_EXCEEDED",
              message: `Monthly character limit reached. Used ${charsUsed.toLocaleString()} of ${MONTHLY_LIMIT.toLocaleString()} characters.`,
              charactersUsed: charsUsed,
              charactersLimit: MONTHLY_LIMIT,
            });
          }
        }
      } catch {
        // DB unavailable — skip usage enforcement, allow request through
      }

      const startedAt = Date.now();
      const text = await generateFromPrompt({ prompt: prompt.trim(), tone, length });

      // Record usage: prompt plus generated characters. Best-effort, so a failed write
      // doesn't fail the request.
      if (userDbId) {
        try {
          await db.insert(usageEvents).values({
            actorId: userDbId,
            feature: "generate",
            characterCount: prompt.length + text.length,
            latencyMs: Date.now() - startedAt,
          });
        } catch {
          // Usage recording is best-effort
        }
      }

      return reply.send({ text });
    } catch {
      return reply.status(500).send({ error: "INTERNAL_ERROR", message: "Generation failed" });
    }
  });
}
