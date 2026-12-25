import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { clarifyRoutes } from "../src/routes/clarify.ts";

// Validation and sign-in paths only: none of these reach DeepSeek.
async function app() {
  const f = Fastify();
  await f.register(clarifyRoutes);
  return f;
}

test("clarify: empty sentence is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/clarify", payload: { text: "   " } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "TEXT_REQUIRED");
});

test("clarify: sentence over 1000 characters is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/clarify", payload: { text: "a".repeat(1001) } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "TEXT_TOO_LARGE");
});

test("clarify: anonymous request is rejected with 401", async () => {
  const previous = process.env.CLERK_SECRET_KEY;
  process.env.CLERK_SECRET_KEY = "sk_test_placeholder";
  try {
    const f = await app();
    const res = await f.inject({ method: "POST", url: "/v1/clarify", payload: { text: "hello there" } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, "SIGN_IN_REQUIRED");
  } finally {
    if (previous === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = previous;
  }
});

test("clarify: unknown strength is rejected", async () => {
  const previous = process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_SECRET_KEY;
  try {
    const f = await app();
    const res = await f.inject({ method: "POST", url: "/v1/clarify", payload: { text: "hello there", strength: "extreme" } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, "INVALID_STRENGTH");
  } finally {
    if (previous !== undefined) process.env.CLERK_SECRET_KEY = previous;
  }
});
