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
