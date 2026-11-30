import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, writeFile, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), "dual-classroom-chatgpt-test-"));
const extension = join(scratch, "extension");
const profile = join(scratch, "profile");
const storage = join(scratch, "native-data");
const nonceFile = join(scratch, "nonce");
const apiLog = join(scratch, "api.ndjson");
const mockPath = join(scratch, "mock.mjs");
let context;

try {
  await cp(join(root, "extension"), extension, { recursive: true });
  const manifestPath = join(extension, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.permissions.push("nativeMessaging");
  delete manifest.optional_permissions;
  await writeFile(manifestPath, JSON.stringify(manifest));
  const install = execFileSync(process.execPath, [join(extension, "native", "install.mjs"), "", profile, storage], { encoding: "utf8" });
  const extensionId = /[a-p]{32}/.exec(install)?.[0];
  assert(extensionId);

  await writeFile(mockPath, `
    import assert from "node:assert/strict";
    import { generateKeyPairSync, sign, createHash } from "node:crypto";
    import { readFile, appendFile } from "node:fs/promises";
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    let creditsUsed = false;
    globalThis.fetch = async (url, options = {}) => {
      if (url === "https://auth.openai.com/.well-known/jwks.json") {
        return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test-key" }] });
      }
      if (url === "https://auth.openai.com/api/accounts/oauth/token") {
        const values = options.body;
        assert.equal(values.get("resource"), "https://api.openai.com/v1");
        assert.equal(values.get("client_id"), "oaiapp_fixture");
        if (values.get("grant_type") === "refresh_token") {
          assert.equal(values.get("refresh_token"), "fixture-refresh");
          return Response.json({ access_token: "fixture-renewed-oauth", refresh_token: "fixture-renewed-refresh", expires_in: 3600 });
        }
        const { nonce, challenge, redirect } = JSON.parse(await readFile(${JSON.stringify(nonceFile)}, "utf8"));
        assert.equal(values.get("redirect_uri"), redirect);
        assert.equal(createHash("sha256").update(values.get("code_verifier")).digest("base64url"), challenge);
        const header = encode({ alg: "RS256", kid: "test-key" });
        const claims = encode({ exp: Date.now() / 1000 + 600, nonce, iss: "https://auth.openai.com",
          aud: "oaiapp_fixture", sub: "fixture-subject", email: "fixture@example.test" });
        const unsigned = header + "." + claims;
        return Response.json({ access_token: "fixture-oauth", refresh_token: "fixture-refresh", expires_in: 1,
          scope: "openid offline_access resource.invoke chatgpt.tokens.use.direct",
          id_token: unsigned + "." + sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url") });
      }
      if (url === "https://auth.openai.com/api/accounts/oauth/revoke") {
        assert.equal(options.body.get("token"), "fixture-renewed-refresh");
        return new Response("");
      }
      assert.equal(options.headers.Authorization, "Bearer fixture-renewed-oauth");
      if (url === "https://api.openai.com/v1/models") return Response.json({ models: [
        { slug: "fixture-model", visibility: "list", display_name: "Fixture Model" },
      ] });
      assert.equal(url, "https://api.openai.com/v1/responses");
      const request = JSON.parse(options.body);
      assert.deepEqual([request.model, request.store, request.stream], ["fixture-model", false, true]);
      const batch = JSON.parse(request.input[0].content);
      await appendFile(${JSON.stringify(apiLog)}, JSON.stringify(batch.map(row => row.text)) + "\\n");
      if (batch.some(row => row.text === "Quota" || row.text === "Would spend quota")) creditsUsed = true;
      const terminal = creditsUsed
        ? { type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } }
        : { type: "response.completed" };
      const delta = { type: "response.output_text.delta", delta: JSON.stringify(batch.map(row => ({
        id: row.id, text: "繁中：" + row.text,
      })).reverse()) };
      return new Response([delta, terminal].map(event => "data: " + JSON.stringify(event) + "\\n\\n").join(""));
    };
  `);

  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chromium" }),
    env: { ...process.env, NODE_OPTIONS: `--import=${mockPath}` },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-sandbox"],
    ignoreDefaultArgs: ["--disable-extensions"],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  assert.equal(new URL(worker.url()).hostname, extensionId);
  await worker.evaluate(() => {
    chrome.tabs.create = async ({ url }) => { globalThis.fixtureAuthorization = url; };
  });
  await context.route("https://www.udemy.com/**", route => route.fulfill({
    contentType: "text/html", body: '<section data-purpose="video-player"><video width="640" height="360"></video><div lang="en" data-purpose="captions-cue-text"></div></section>',
  }));
  const video = await context.newPage();
  await video.goto("https://www.udemy.com/course/chatgpt-fixture");
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await popup.locator("#translationProvider").selectOption("chatgpt");
  await popup.getByRole("button", { name: "Continue with ChatGPT" }).click();
  await popup.locator("#chatgptStatus").filter({ hasText: "請在登入分頁完成 ChatGPT 授權" }).waitFor();
  const authUrl = new URL(await worker.evaluate(() => globalThis.fixtureAuthorization));
  assert.equal(authUrl.origin + authUrl.pathname, "https://auth.openai.com/api/accounts/authorize");
  const params = authUrl.searchParams;
  assert.equal(params.get("client_id"), "dynamic_agent_client");
  assert.match(params.get("ext_agent_host_id"), /^urn:uuid:/);
  assert(params.get("scope").split(" ").includes("chatgpt.tokens.use.direct"));
  const redirect = params.get("redirect_uri");
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  await writeFile(nonceFile, JSON.stringify({ nonce: params.get("nonce"), challenge: params.get("code_challenge"), redirect }));
  const target = new URL(redirect);
  target.search = new URLSearchParams({ code: "fixture-code", client_id: "oaiapp_fixture", state: params.get("state") });
  const authorization = await context.newPage();
  await authorization.goto(target.href);
  try {
    await authorization.getByText("ChatGPT 登入已完成").waitFor({ timeout: 15000 });
  } catch (error) {
    const url = new URL(authorization.url());
    console.error("OAuth fixture:", url.origin, url.pathname, await authorization.locator("body").innerText().catch(() => ""));
    console.error("ChatGPT panel:", await popup.locator("#chatgptStatus").textContent().catch(() => ""));
    throw error;
  }
  await authorization.close();
  await popup.getByRole("dialog").getByRole("button", { name: "知道了" }).click();
  await popup.getByText("使用 ChatGPT 訂閱用量").first().waitFor();
  assert.equal(await popup.locator("#chatgptModel").inputValue(), "fixture-model");

  const session = await context.newCDPSession(video);
  const worlds = [];
  session.on("Runtime.executionContextCreated", ({ context: world }) => worlds.push(world));
  await session.send("Runtime.enable");
  const world = worlds.find(item => item.origin === `chrome-extension://${extensionId}`);
  assert(world);
  async function send(message) {
    const evaluated = await session.send("Runtime.evaluate", { contextId: world.id, awaitPromise: true, returnByValue: true,
      expression: `chrome.runtime.sendMessage(${JSON.stringify(message)})` });
    assert(!evaluated.exceptionDetails);
    return evaluated.result.value;
  }
  assert.equal((await send({ type: "CHATGPT_STATUS" })).code, "FORBIDDEN");
  const lines = ["Prepare a first subtitle", "Prepare a second subtitle"];
  assert.deepEqual((await send({ type: "PREFETCH", provider: "chatgpt", texts: lines, context: "fixture" })).results,
    lines.map(source => ({ source, text: `繁中：${source}` })));
  assert.deepEqual((await readFile(apiLog, "utf8")).trim().split("\n").map(JSON.parse), [lines]);
  await video.locator("[data-purpose=captions-cue-text]").evaluate((element, line) => { element.textContent = line; }, lines[0]);
  await video.locator(".subtitle-translation").filter({ hasText: `繁中：${lines[0]}` }).waitFor({ state: "visible" });
  assert.equal((await send({ type: "TRANSLATE", provider: "chatgpt", text: "Quota" })).code, "PLAN_USAGE_LIMIT");
  assert.equal((await send({ type: "TRANSLATE", provider: "chatgpt", text: "Would spend quota" })).code, "PLAN_USAGE_LIMIT");
  assert(!((await readFile(apiLog, "utf8")).includes("Would spend quota")));
  await popup.getByRole("button", { name: "恢復翻譯" }).waitFor();
  assert.equal(await popup.getByRole("link", { name: "管理用量" }).getAttribute("href"), "https://chatgpt.com/settings/usage");
  const browserStorage = await popup.evaluate(async () => ({
    local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null),
  }));
  assert(!JSON.stringify(browserStorage).includes("fixture-renewed"));
  await popup.getByRole("button", { name: "登出", exact: true }).click();
  await popup.getByRole("button", { name: "Continue with ChatGPT" }).waitFor();
  const [accountId] = (await readdir(storage, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name);
  const accountFile = join(storage, accountId, "chatgpt.json");
  assert.equal((await stat(accountFile)).mode & 0o777, 0o600);
  const record = JSON.parse(await readFile(accountFile, "utf8"));
  assert.equal(record.clientId, "oaiapp_fixture");
  assert.equal(record.refreshToken, undefined);
  console.log("PASS Chrome native messaging, OAuth PKCE, subscription grant, token refresh, batch subtitle display, usage limit and sign-out");
} finally {
  await context?.close();
  await rm(scratch, { recursive: true, force: true });
}
