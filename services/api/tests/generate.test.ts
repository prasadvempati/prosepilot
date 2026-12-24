import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { generateRoutes } from "../src/routes/generate.ts";

// Validation paths only: these never reach DeepSeek.
async function app() {
  const f = Fastify();
  await f.register(generateRoutes);
  return f;
}

test("generate: empty prompt is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "   " } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "PROMPT_REQUIRED");
});

test("generate: prompt over 2000 chars is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "a".repeat(2001) } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "PROMPT_TOO_LARGE");
});

test("generate: unknown tone is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "hi", tone: "pirate" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "INVALID_TONE");
});

test("generate: unknown length is rejected", async () => {
  const f = await app();
  const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "hi", length: "huge" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "INVALID_LENGTH");
});

test("generate: anonymous request is rejected with 401 before any model call", async () => {
  // verifyRequest reads CLERK_SECRET_KEY per request; with a key set and no token the
  // request is anonymous (auth.userId null), which the route must refuse.
  const previous = process.env.CLERK_SECRET_KEY;
  process.env.CLERK_SECRET_KEY = "sk_test_placeholder";
  try {
    const f = await app();
    const res = await f.inject({ method: "POST", url: "/v1/generate", payload: { prompt: "hello" } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, "SIGN_IN_REQUIRED");
  } finally {
    if (previous === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = previous;
  }
});
