import type { FastifyInstance } from "fastify";
import { and, desc, eq, isNull } from "drizzle-orm";
import { verifyRequest } from "../middleware/auth.js";
import { db } from "../db/index.js";
import { apiKeys, users } from "../db/schema.js";
import { API_KEY_PREFIX, generateApiKey, hashApiKey } from "../lib/apiKeys.js";
import { ensureUserRow } from "../lib/users.js";
import { isProUser } from "../lib/plans.js";

const MAX_ACTIVE_KEYS = 5;

// Keys are created, listed and revoked with a normal sign-in only. A key cannot manage keys.
function signedInClerkId(request: any): string | null {
  const header: string = request.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token.startsWith(API_KEY_PREFIX)) return null;
  return request.auth?.userId ?? null;
}

export async function apiKeyRoutes(app: FastifyInstance) {
  // POST /v1/api-keys - create a key. The full key is returned once and cannot be shown again.
  app.post("/v1/api-keys", { preHandler: [verifyRequest] }, async (request, reply) => {
    const clerkId = signedInClerkId(request);
    if (!clerkId) {
      return reply.status(401).send({ error: "SIGN_IN_REQUIRED", message: "Sign in on prosepilot.io to create a key" });
    }

    const { name } = ((request.body ?? {}) as any);
    const keyName = typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : "Google Docs add-on";

    const userId = await ensureUserRow(clerkId);
    if (!userId) {
      return reply.status(404).send({ error: "USER_NOT_FOUND", message: "Account not found. Sign in again." });
    }

    if (!(await isProUser(userId))) {
      return reply.status(403).send({ error: "PLAN_REQUIRED", message: "Google Docs add-on keys are for Pro users. Upgrade on prosepilot.io." });
    }

    const activeRows = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));
    if (activeRows.length >= MAX_ACTIVE_KEYS) {
      return reply.status(400).send({ error: "TOO_MANY_KEYS", message: `You can have up to ${MAX_ACTIVE_KEYS} keys. Revoke one first.` });
    }

    const key = generateApiKey();
    const [row] = await db
      .insert(apiKeys)
      .values({ userId, name: keyName, keyHash: hashApiKey(key), prefix: key.slice(0, 8) })
      .returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, createdAt: apiKeys.createdAt });

    return reply.send({ ...row, key });
  });

  // GET /v1/api-keys - list keys without their secrets.
  app.get("/v1/api-keys", { preHandler: [verifyRequest] }, async (request, reply) => {
    const clerkId = signedInClerkId(request);
    if (!clerkId) {
      return reply.status(401).send({ error: "SIGN_IN_REQUIRED", message: "Sign in on prosepilot.io" });
    }
    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        createdAt: apiKeys.createdAt,
        lastUsedAt: apiKeys.lastUsedAt,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .innerJoin(users, eq(apiKeys.userId, users.id))
      .where(eq(users.clerkId, clerkId))
      .orderBy(desc(apiKeys.createdAt));
    return reply.send({ keys: rows });
  });

  // DELETE /v1/api-keys/:id - revoke a key. It stops working immediately.
  app.delete("/v1/api-keys/:id", { preHandler: [verifyRequest] }, async (request, reply) => {
    const clerkId = signedInClerkId(request);
    if (!clerkId) {
      return reply.status(401).send({ error: "SIGN_IN_REQUIRED", message: "Sign in on prosepilot.io" });
    }
    const { id } = request.params as { id: string };
    const userId = await ensureUserRow(clerkId);
    if (!userId) return reply.status(404).send({ error: "USER_NOT_FOUND", message: "Account not found" });

    const updated = await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)))
      .returning({ id: apiKeys.id });
    if (updated.length === 0) {
      return reply.status(404).send({ error: "KEY_NOT_FOUND", message: "Key not found" });
    }
    return reply.send({ ok: true });
  });
}
