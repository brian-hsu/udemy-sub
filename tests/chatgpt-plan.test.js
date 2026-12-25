import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyIdentity } from "../extension/native/chatgpt-account.mjs";
import { readCompletedText, parseTranslations, createChatGPTPlan } from "../extension/native/chatgpt-plan.mjs";

test("ID token verification requires the published signature, audience and nonce", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test" };
  const encode = payload => Buffer.from(JSON.stringify(payload)).toString("base64url");
  const claims = { sub: "test-subject", iss: "https://auth.openai.com", aud: "oaiapp_test", nonce: "callback-nonce",
    exp: Date.now() / 1000 + 300, email: "test@example.com" };
  const token = values => {
    const signed = `${encode({ alg: "RS256", kid: "test" })}.${encode(values)}`;
    return `${signed}.${sign("RSA-SHA256", Buffer.from(signed), privateKey).toString("base64url")}`;
  };
  const fetchJwks = async url => {
    assert.equal(url, "https://auth.openai.com/.well-known/jwks.json");
    return Response.json({ keys: [jwk] });
  };
  assert.deepEqual(await verifyIdentity(token(claims), claims.aud, claims.nonce, fetchJwks),
    { subject: "test-subject", email: "test@example.com" });
  for (const invalid of [{ nonce: "wrong" }, { aud: "another-app" }, { exp: 1 }, { iss: "https://example.com" }]) {
    await assert.rejects(verifyIdentity(token({ ...claims, ...invalid }), claims.aud, claims.nonce, fetchJwks), { code: "INVALID_IDENTITY" });
  }
});

function streaming(...events) {
  const buffer = Buffer.from(events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""));
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < buffer.length; i += 13) controller.enqueue(buffer.subarray(i, i + 13));
      controller.close();
    },
  });
}

test("ChatGPT captions require a completed response and exactly one result per input ID", async () => {
  const delta = { type: "response.output_text.delta", delta: '[{"id":1,"text":"第二句"},{"id":0,"text":"第一句"}]' };
  const text = await readCompletedText(streaming(delta, { type: "response.completed" }));
  assert.deepEqual(parseTranslations(text, 2), ["第一句", "第二句"]);
  assert.throws(() => parseTranslations('[{"id":0,"text":"這句"},{"id":0,"text":"重複"}]', 2), { code: "INVALID_TRANSLATION" });
  await assert.rejects(readCompletedText(streaming(delta)), { code: "TRANSLATION_FAILED" });
  await assert.rejects(readCompletedText(streaming(delta, {
    type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } },
  })), { code: "PLAN_USAGE_LIMIT" });
});

test("ChatGPT plan requests use the account OAuth token, and pause after a subscription limit", async () => {
  const calls = [];
  const account = {
    authorization: async () => "test-oauth-token",
    connection: () => ({ connected: true, sharing: true }),
    model: () => undefined,
  };
  const plan = createChatGPTPlan({
    account,
    fetchImpl: async (url, options) => {
      calls.push([url, options]);
      if (url.endsWith("/models")) return Response.json({ models: [
        { slug: "hidden", visibility: "none" },
        { slug: "trial-model", display_name: "Trial Model", visibility: "list" },
      ] });
      return new Response(streaming({
        type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } },
      }));
    },
  });
  const { signal } = new AbortController();
  await assert.rejects(plan.translate(["こんにちは"], signal, "ja"), { code: "PLAN_USAGE_LIMIT" });
  await assert.rejects(plan.translate(["Again"], signal), { code: "PLAN_USAGE_LIMIT" });
  assert.equal(calls.length, 2);
  assert.equal((await plan.status()).issue, "PLAN_USAGE_LIMIT");
  const [url, options] = calls[1];
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(options.headers.Authorization, "Bearer test-oauth-token");
  const request = JSON.parse(options.body);
  assert.deepEqual([request.model, request.store, request.stream], ["trial-model", false, true]);
  assert.match(request.instructions, /Japanese subtitle texts into idiomatic Traditional Chinese/);
  assert.deepEqual(JSON.parse(request.input[0].content), [{ id: 0, text: "こんにちは" }]);
  plan.resumeUsage();
  await assert.rejects(plan.translate(["안녕하세요"], signal, "ko"), { code: "PLAN_USAGE_LIMIT" });
  assert.match(JSON.parse(calls[2][1].body).instructions, /Korean subtitle texts into idiomatic Traditional Chinese/);
  assert.equal(calls.length, 3);
});
