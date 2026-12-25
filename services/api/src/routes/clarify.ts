import type { FastifyInstance } from "fastify";
import { and, eq, gte, sql } from "drizzle-orm";
import { verifyRequest } from "../middleware/auth.js";
import { userRowsFor } from "../lib/users.js";
import { clarifySentence } from "../engine/clarify.js";
import { db } from "../db/index.js";
import { usageEvents } from "../db/schema.js";

const MAX_SENTENCE_CHARS = 1000;
// Same monthly limit as the other AI features (routes/generate.ts, routes/check.ts).
const MONTHLY_LIMIT = 100000;

export async function clarifyRoutes(app: FastifyInstance) {
  // POST /v1/clarify - rewrite one sentence for clarity. Sign-in required.
  app.post("/v1/clarify", { preHandler: [verifyRequest] }, async (request, reply) => {
    const clerkUserId: string | null = (request as any).auth?.userId ?? null;
    if (!clerkUserId) {
      return reply.status(401).send({ error: "SIGN_IN_REQUIRED", message: "Sign in to use Clarify" });
    }

    const { text, strength = "light", context = "" } = (request.body ?? {}) as any;
    const contextText = typeof context === "string" ? context.slice(0, 500) : "";
    if (strength !== "light" && strength !== "strong") {
      return reply.status(400).send({ error: "INVALID_STRENGTH", message: "strength must be light or strong" });
    }
    if (!text || typeof text !== "string" || !text.trim()) {
      return reply.status(400).send({ error: "TEXT_REQUIRED", message: "Sentence is required" });
    }
    if (text.length > MAX_SENTENCE_CHARS) {
      return reply.status(400).send({ error: "TEXT_TOO_LARGE", message: `Sentence exceeds ${MAX_SENTENCE_CHARS} characters` });
    }

    try {
      // Usage limit, checked before the model call. Skipped if the DB is unavailable or the
      // user has no row yet, matching the other routes.
      let userDbId: string | null = null;
      try {
        const userRows = await userRowsFor(clerkUserId);
        userDbId = userRows[0]?.id ?? null;
        if (userDbId) {
          const periodStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
          const usageResult = await db
            .select({ totalChars: sql<number>`coalesce(sum(${usageEvents.characterCount}), 0)` })
            .from(usageEvents)
            .where(and(eq(usageEvents.actorId, userDbId), gte(usageEvents.createdAt, periodStart)));
          const charsUsed = Number(usageResult[0]?.totalChars || 0);
          if (charsUsed + text.length > MONTHLY_LIMIT) {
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
      const clarified = await clarifySentence(text.trim(), strength, contextText);

      // Record usage for signed-in users: sentence plus rewritten characters.
      if (userDbId) {
        try {
          await db.insert(usageEvents).values({
            actorId: userDbId,
            feature: "clarify",
            characterCount: text.length + clarified.length,
            latencyMs: Date.now() - startedAt,
          });
        } catch {
          // Usage recording is best-effort
        }
      }

      return reply.send({ text: clarified });
    } catch {
      return reply.status(500).send({ error: "INTERNAL_ERROR", message: "Clarify failed" });
    }
  });
}
