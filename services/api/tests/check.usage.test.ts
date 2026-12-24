import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import { checkRoutes } from "../src/routes/check.ts";
import { db } from "../src/db/index.ts";
import { users, usageEvents } from "../src/db/schema.ts";

// Needs a real database (DATABASE_URL) and dev auth (CLERK_SECRET_KEY empty): the request
// user is "dev-user". The limit check runs before any grammar engine call, so no model is used.
const CLERK_ID = "dev-user";
let userDbId: string;

before(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK_ID));
  const [row] = await db
    .insert(users)
    .values({ clerkId: CLERK_ID, email: "check-usage-test@example.invalid" })
    .returning({ id: users.id });
  userDbId = row.id;
});

after(async () => {
  await db.delete(usageEvents).where(eq(usageEvents.actorId, userDbId));
  await db.delete(users).where(eq(users.id, userDbId));
  await (db as any).$client.end();
});

test("check: signed-in user over the monthly limit gets 429", async () => {
  await db.insert(usageEvents).values({ actorId: userDbId, feature: "generate", characterCount: 99990 });
  const f = Fastify();
  await f.register(checkRoutes);
  const res = await f.inject({ method: "POST", url: "/v1/check", payload: { text: "a".repeat(20), mode: "review" } });
  assert.equal(res.statusCode, 429, `expected 429, got ${res.statusCode}: ${res.body.slice(0, 200)}`);
  assert.equal(res.json().error, "USAGE_LIMIT_EXCEEDED");
  assert.equal(res.json().charactersUsed, 99990);
  await db.delete(usageEvents).where(eq(usageEvents.actorId, userDbId));
});
