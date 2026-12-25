import type { FastifyInstance } from "fastify";
import { verifyRequest } from "../middleware/auth.js";
import { db } from "../db/index.js";
import { feedbackEvents } from "../db/schema.js";
import { userRowsFor } from "../lib/users.js";

const ACTIONS = ["accepted", "dismissed", "reported"];

// POST /v1/feedback - records what a user did with a suggestion (accepted, dismissed, or reported
// as wrong). Sign-in is optional; the record is anonymous without it. Best-effort: never fails the client.
export async function feedbackRoutes(app: FastifyInstance) {
  app.post("/v1/feedback", { preHandler: [verifyRequest] }, async (request, reply) => {
    const { category, rule, action, client } = (request.body ?? {}) as any;
    if (!ACTIONS.includes(action)) {
      return reply.status(400).send({ error: "INVALID_ACTION", message: "action must be accepted, dismissed or reported" });
    }
    const clerkId: string = (request as any).auth?.userId ?? "anonymous";
    try {
      const rows = await userRowsFor(clerkId);
      await db.insert(feedbackEvents).values({
        userId: rows[0]?.id ?? null,
        issueCategory: typeof category === "string" ? category.slice(0, 30) : null,
        issueRule: typeof rule === "string" ? rule.slice(0, 100) : null,
        action,
        client: typeof client === "string" ? client.slice(0, 50) : "extension",
      });
    } catch {
      // Feedback is best-effort
    }
    return reply.send({ ok: true });
  });
}
