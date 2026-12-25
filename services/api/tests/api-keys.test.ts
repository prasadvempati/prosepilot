import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { eq } from "drizzle-orm";
import { apiKeyRoutes } from "../src/routes/api-keys.ts";
import { clerkIdForApiKey } from "../src/lib/apiKeys.ts";
import { db } from "../src/db/index.ts";
import { users, apiKeys, organizations, memberships } from "../src/db/schema.ts";

// Needs a real database (DATABASE_URL) and dev auth (CLERK_SECRET_KEY empty): the request
// user is "dev-user". Creates the user row, exercises the key lifecycle, then cleans up.
const CLERK_ID = "dev-user";
let userDbId: string;
let orgId: string;

before(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK_ID));
  const [row] = await db
    .insert(users)
    .values({ clerkId: CLERK_ID, email: "api-key-test@example.invalid" })
    .returning({ id: users.id });
  userDbId = row.id;
  // Pro status comes from the user's organization plan.
  const [org] = await db.insert(organizations).values({ name: "api-key-test-org", plan: "pro" }).returning({ id: organizations.id });
  orgId = org.id;
  await db.insert(memberships).values({ organizationId: orgId, userId: userDbId });
});

after(async () => {
  await db.delete(apiKeys).where(eq(apiKeys.userId, userDbId));
  await db.delete(memberships).where(eq(memberships.userId, userDbId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(eq(users.id, userDbId));
  await (db as any).$client.end();
});

test("api keys: create, use, list without secret, revoke", async () => {
  const f = Fastify();
  await f.register(apiKeyRoutes);

  // Create
  const created = await f.inject({ method: "POST", url: "/v1/api-keys", payload: { name: "Test doc" } });
  assert.equal(created.statusCode, 200, created.body.slice(0, 200));
  const { id, key } = created.json();
  assert.ok(key.startsWith("pp_"), "key has the pp_ prefix");

  // The key identifies the owner
  assert.equal(await clerkIdForApiKey(key), CLERK_ID);

  // Listing shows the key's details but never its secret
  const listed = await f.inject({ method: "GET", url: "/v1/api-keys" });
  assert.equal(listed.statusCode, 200);
  const keys = listed.json().keys;
  assert.equal(keys.length, 1);
  assert.equal(keys[0].id, id);
  assert.equal(keys[0].key, undefined);
  assert.equal(JSON.stringify(keys).includes(key), false, "secret must not appear in the list");

  // Revoke
  const revoked = await f.inject({ method: "DELETE", url: `/v1/api-keys/${id}` });
  assert.equal(revoked.statusCode, 200);

  // A revoked key no longer identifies anyone
  assert.equal(await clerkIdForApiKey(key), null);
});

test("api keys: free accounts cannot create keys", async () => {
  const f = Fastify();
  await f.register(apiKeyRoutes);
  await db.update(organizations).set({ plan: "free" }).where(eq(organizations.id, orgId));
  const res = await f.inject({ method: "POST", url: "/v1/api-keys", payload: { name: "Free try" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error, "PLAN_REQUIRED");
  await db.update(organizations).set({ plan: "pro" }).where(eq(organizations.id, orgId));
});

test("api keys: an unknown key identifies no one", async () => {
  assert.equal(await clerkIdForApiKey("pp_not_a_real_key"), null);
});
