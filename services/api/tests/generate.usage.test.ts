import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { eq, and, sql } from "drizzle-orm";
import { generateRoutes } from "../src/routes/generate.ts";
import { db } from "../src/db/index.ts";
import { users, usageEvents } from "../src/db/schema.ts";

// Needs a real database (DATABASE_URL) and dev auth (CLERK_SECRET_KEY empty), which makes
// the request user "dev-user". The test creates that user's row and cleans up afterwards.
const CLERK_ID = "dev-user";

async function usedChars(userDbId: string) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${usageEvents.characterCount}), 0)` })
    .from(usageEvents)
    .where(eq(usageEvents.actorId, userDbId));
  return Number(row?.total || 0);
}

let userDbId: string;

before(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK_ID));
  const [row] = await db
    .insert(users)
    .values({ clerkId: CLERK_ID, email: "usage-test@example.invalid" })
    .returning({ id: users.id });
  userDbId = row.id;
});

after(async () => {
  await db.delete(usageEvents).where(eq(usageEvents.actorId, userDbId));
  await db.delete(users).where(eq(users.id, userDbId));
  // Close the pool so the test process can exit.
  await (db as any).$client.end();
});

test("usage: request over the monthly limit is rejected with 429", async () => {
  await db.insert(usageEvents).values({ actorId: userDbId, feature: "check", characterCount: 99990 });
  const f = Fastify();
  await f.register(generateRoutes);
  // 20 prompt characters on top of 99,990 used is over the 100,000 limit.
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "a".repeat(20) } });
  assert.equal(res.statusCode, 429);
  assert.equal(res.json().error, "USAGE_LIMIT_EXCEEDED");
  assert.equal(res.json().charactersUsed, 99990);
  await db.delete(usageEvents).where(eq(usageEvents.actorId, userDbId));
});

test("usage: successful generation is recorded as feature 'generate'", async () => {
  assert.equal(await usedChars(userDbId), 0);
  const f = Fastify();
  await f.register(generateRoutes);
  const prompt = "Say that the pool is open.";
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt, length: "short" } });
  assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode}: ${res.body}`);
  const text: string = res.json().text;
  const rows = await db
    .select({ feature: usageEvents.feature, characterCount: usageEvents.characterCount })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorId, userDbId), eq(usageEvents.feature, "generate")));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].characterCount, prompt.length + text.length);
});
