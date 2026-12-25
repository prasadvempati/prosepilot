import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { apiKeys, users } from "../db/schema.js";
import { isProUser } from "./plans.js";

export const API_KEY_PREFIX = "pp_";

// A new key: "pp_" followed by 32 random bytes encoded as URL-safe text.
export function generateApiKey(): string {
  return API_KEY_PREFIX + randomBytes(32).toString("base64url");
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

// Returns the Clerk user id that owns an active key, or null if the key is unknown or revoked.
// Also records when the key was last used.
export async function clerkIdForApiKey(key: string): Promise<string | null> {
  const rows = await db
    .select({ keyId: apiKeys.id, userId: users.id, clerkId: users.clerkId })
    .from(apiKeys)
    .innerJoin(users, eq(apiKeys.userId, users.id))
    .where(and(eq(apiKeys.keyHash, hashApiKey(key)), isNull(apiKeys.revokedAt)))
    .limit(1);
  const row = rows[0];
  // Keys are for Pro accounts. A key stops working as soon as its account is no longer on Pro.
  if (!row || !(await isProUser(row.userId))) return null;
  await db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, row.keyId));
  return row.clerkId;
}
