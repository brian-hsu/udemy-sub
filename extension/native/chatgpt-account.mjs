import { randomBytes, randomUUID, createHash, createPublicKey, verify } from "node:crypto";
import { createServer } from "node:http";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const RESOURCE = "https://api.openai.com/v1";
const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const CALLBACK = "/auth/callback";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CLIENT_ID = /^(?!dynamic_agent_client$)[\w.-]{1,200}$/;
const APP_NAME = "雙語課堂";
const BAD_REFRESH = new Set(["invalid_grant", "invalid_refresh_token", "token_expired",
  "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

export class PlanError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function verifyIdentity(token, clientId, nonce, fetchImpl) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || token.length > 32768) throw new Error();
    const [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error();
    const response = await fetchImpl(JWKS, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error();
    const { keys } = await response.json();
    const jwk = keys.find(key => key.kid === header.kid && key.kty === "RSA" && (!key.alg || key.alg === "RS256"));
    const publicKey = createPublicKey({ key: jwk, format: "jwk" });
    if (!verify("RSA-SHA256", Buffer.from(parts.slice(0, 2).join(".")), publicKey, Buffer.from(parts[2], "base64url"))) throw new Error();
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== ISSUER || !audience.includes(clientId)
      || ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId)
      || !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000
      || claims.nonce !== nonce || typeof claims.sub !== "string" || !claims.sub) throw new Error();
    return { subject: claims.sub, email: typeof claims.email === "string" ? claims.email.slice(0, 320) : "" };
  } catch {
    throw new PlanError("INVALID_IDENTITY");
  }
}

function setCredentials(record, data, previous = {}) {
  if (typeof data.access_token !== "string" || !data.access_token
    || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0
    || (data.token_type && typeof data.token_type !== "string")
    || (data.token_type && data.token_type.toLowerCase() !== "bearer")) throw new PlanError("INVALID_CREDENTIALS");
  return {
    ...record,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || previous.refreshToken || "",
    expiresAt: Date.now() + Number(data.expires_in) * 1000,
    scopes: typeof data.scope === "string" ? data.scope.split(/\s+/) : previous.scopes || [],
  };
}

export async function createChatGPTAccount({ path, fetchImpl = globalThis.fetch, onChange = () => {} }) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  let record;
  try {
    record = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    record = { hostId: `urn:uuid:${randomUUID()}` };
  }
  let attempt = null;
  let lastError = "";
  let mutations = Promise.resolve();

  function serialize(operation) {
    const result = mutations.then(operation);
    mutations = result.catch(() => {});
    return result;
  }

  async function save(next) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      await rename(temp, path);
      record = next;
    } finally {
      await unlink(temp).catch(() => {});
    }
  }

  function connection() {
    return {
      connected: Boolean(record.accessToken),
      sharing: Boolean(record.accessToken && record.scopes?.includes(PLAN_SCOPE)),
      email: record.accessToken ? record.email : "",
      signingIn: Boolean(attempt),
      errorCode: lastError,
    };
  }

  async function exchange(params) {
    const response = await fetchImpl(TOKEN, {
      method: "POST", body: new URLSearchParams({ ...params, resource: RESOURCE }),
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = typeof data.error === "string" ? data.error : data.error?.code;
      throw new PlanError(BAD_REFRESH.has(code) ? code : response.status >= 500 ? "TEMPORARY" : "AUTH_FAILED");
    }
    return data;
  }

  function closeAttempt(current) {
    clearTimeout(current.timeout);
    current.server.close();
    if (attempt === current) attempt = null;
  }

  function finishPage(response, success) {
    response.writeHead(success ? 200 : 400, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    });
    response.end(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>雙語課堂</title><h1>雙語課堂</h1><p>${
      success ? "ChatGPT 登入已完成。請回到擴充功能查看訂閱授權。" : "ChatGPT 登入未完成。請回到擴充功能查看狀態。"
    }</p></html>`);
  }

  async function receive(current, request, response) {
    const url = new URL(request.url || "/", current.redirectUri);
    if (request.method !== "GET" || url.pathname !== CALLBACK || url.origin !== new URL(current.redirectUri).origin
      || request.headers.host !== new URL(current.redirectUri).host || url.searchParams.get("state") !== current.state
      || attempt !== current || current.used) {
      response.writeHead(404).end();
      return;
    }
    current.used = true;
    try {
      await serialize(async () => {
        if (attempt !== current) throw new PlanError("SIGN_IN_CANCELLED");
        if (url.searchParams.has("error")) throw new PlanError("SIGN_IN_CANCELLED");
        const code = url.searchParams.get("code");
        const returnedId = url.searchParams.get("client_id");
        const clientId = returnedId || current.clientId;
        if (!code || code.length > 4096 || !CLIENT_ID.test(clientId || "")
          || (current.clientId && clientId !== current.clientId)) throw new PlanError("AUTH_FAILED");
        if (!current.clientId) await save({ ...record, pendingClientId: clientId });
        const data = await exchange({
          grant_type: "authorization_code", client_id: clientId, code, code_verifier: current.verifier,
          redirect_uri: current.redirectUri,
        });
        const identity = await verifyIdentity(data.id_token, clientId, current.nonce, fetchImpl);
        if (current.clientId === record.clientId && record.subject && identity.subject !== record.subject) throw new PlanError("INVALID_IDENTITY");
        await save(setCredentials({ hostId: record.hostId, clientId, ...identity }, data));
        lastError = "";
      });
      finishPage(response, true);
      onChange("account");
    } catch (error) {
      lastError = error instanceof PlanError ? error.code : "AUTH_FAILED";
      finishPage(response, false);
    } finally {
      closeAttempt(current);
    }
  }

  function beginSignIn({ newAccount = false } = {}) {
    return serialize(async () => {
      if (attempt) return { url: attempt.url };
      lastError = "";
      if (!record.clientId && !record.pendingClientId) await save(record);
      const clientId = newAccount ? undefined : record.clientId || record.pendingClientId;
      const current = {
        clientId, state: randomBytes(32).toString("base64url"), nonce: randomBytes(32).toString("base64url"),
        verifier: randomBytes(32).toString("base64url"),
      };
      current.server = createServer((request, response) => {
        void receive(current, request, response).catch(() => response.destroy());
      });
      await new Promise((resolve, reject) => {
        current.server.once("error", reject);
        current.server.listen(0, "127.0.0.1", resolve);
      });
      current.redirectUri = `http://127.0.0.1:${current.server.address().port}${CALLBACK}`;
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: clientId || "dynamic_agent_client", ext_agent_host_id: record.hostId,
        response_type: "code", redirect_uri: current.redirectUri, scope: SCOPES, resource: RESOURCE,
        state: current.state, nonce: current.nonce, code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(current.verifier).digest("base64url"),
      });
      if (!clientId) url.searchParams.set("agent_name_hint", APP_NAME);
      else if (record.accessToken && !connection().sharing) url.searchParams.set("prompt", "consent");
      else if (record.email && clientId === record.clientId) url.searchParams.set("login_hint", record.email);
      current.url = url.href;
      attempt = current;
      current.timeout = setTimeout(() => { lastError = "SIGN_IN_EXPIRED"; closeAttempt(current); }, 5 * 60 * 1000);
      current.timeout.unref();
      return { url: current.url };
    });
  }

  async function clearTokens() {
    const { hostId, clientId, subject, email } = record;
    await save({ hostId, clientId, subject, email });
  }

  function authorization() {
    return serialize(async () => {
      if (!record.accessToken) throw new PlanError("SIGN_IN_REQUIRED");
      if (!connection().sharing) throw new PlanError("PLAN_PERMISSION_REQUIRED");
      if (record.expiresAt - Date.now() > 60000) return record.accessToken;
      if (!record.refreshToken) {
        await clearTokens();
        onChange("account");
        throw new PlanError("SIGN_IN_REQUIRED");
      }
      try {
        const data = await exchange({ grant_type: "refresh_token", client_id: record.clientId, refresh_token: record.refreshToken });
        await save(setCredentials(record, data, record));
      } catch (error) {
        if (BAD_REFRESH.has(error.code)) {
          await clearTokens();
          onChange("account");
          throw new PlanError("SIGN_IN_REQUIRED");
        }
        throw error;
      }
      if (!connection().sharing) {
        onChange("account");
        throw new PlanError("PLAN_PERMISSION_REQUIRED");
      }
      return record.accessToken;
    });
  }

  function signOut() {
    if (attempt) closeAttempt(attempt);
    return serialize(async () => {
      let revoked = !record.refreshToken;
      if (record.refreshToken) {
        try {
          const response = await fetchImpl(REVOKE, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(9000),
            body: new URLSearchParams({ token: record.refreshToken, token_type_hint: "refresh_token", client_id: record.clientId }),
          });
          revoked = response.ok;
        } catch {}
      }
      await clearTokens();
      lastError = revoked ? "" : "REVOCATION_UNCONFIRMED";
      onChange("account");
      return { revoked };
    });
  }

  function selectModel(model) {
    return serialize(() => save({ ...record, model }));
  }

  return { connection, beginSignIn, authorization, signOut, selectModel, model: () => record.model,
    close: () => { if (attempt) closeAttempt(attempt); } };
}
