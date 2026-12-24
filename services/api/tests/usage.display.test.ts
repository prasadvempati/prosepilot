import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import { usageRoutes } from "../src/routes/usage.ts";
import { db } from "../src/db/index.ts";
import { users, usageEvents } from "../src/db/schema.ts";

// Needs a real database (DATABASE_URL) and dev auth (CLERK_SECRET_KEY empty): the request
// user is "dev-user". Checks that /v1/usage counts events in the billing window.
const CLERK_ID = "dev-user";
let userDbId: string;

before(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK_ID));
  const [row] = await db
    .insert(users)
    .values({ clerkId: CLERK_ID, email: "usage-display-test@example.invalid" })
    .returning({ id: users.id });
  userDbId = row.id;
});

after(async () => {
  await db.delete(usageEvents).where(eq(usageEvents.actorId, userDbId));
  await db.delete(users).where(eq(users.id, userDbId));
  await (db as any).$client.end();
});

test("usage display: /v1/usage totals this user's recent events", async () => {
  await db.insert(usageEvents).values([
    { actorId: userDbId, feature: "check", characterCount: 1200 },
    { actorId: userDbId, feature: "generate", characterCount: 800 },
  ]);
  const f = Fastify();
  await f.register(usageRoutes);
  const res = await f.inject({ method: "GET", url: "/v1/usage" });
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  const body = res.json();
  assert.equal(body.charactersUsed, 2000, JSON.stringify(body).slice(0, 300));
  assert.equal(body.requestsUsed, 2);
});
