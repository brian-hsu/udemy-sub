import { join } from "node:path";
import { homedir } from "node:os";
import { createChatGPTAccount, PlanError } from "./chatgpt-account.mjs";
import { createChatGPTPlan } from "./chatgpt-plan.mjs";

const MAX_MESSAGE = 256 * 1024;
const INSTALLATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const actionTypes = new Set(["status", "signin", "signout", "model", "resume", "translate"]);
const requests = new Map();
const [, , dataDirectory = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dual-classroom-chatgpt"), origin] = process.argv;
let installation = null;
let runtime = null;
let buffered = Buffer.alloc(0);

if (!/^chrome-extension:\/\/[a-p]{32}\/?$/.test(origin || "")) process.exit(1);

function send(message) {
  const payload = Buffer.from(JSON.stringify(message));
  if (payload.length > MAX_MESSAGE) throw new PlanError("INVALID_RESPONSE");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  process.stdout.write(Buffer.concat([header, payload]));
}

async function start(id) {
  let plan;
  function changed(reason) {
    if (reason === "account") plan.accountChanged();
    send({ event: "connection-changed" });
  }
  const account = await createChatGPTAccount({ path: join(dataDirectory, id, "chatgpt.json"), onChange: changed });
  plan = createChatGPTPlan({ account, onChange: changed });
  return { account, plan };
}

async function handle(message) {
  if (!message || typeof message.id !== "string" || message.id.length > 64
    || !INSTALLATION_ID.test(message.installationId || "") || (installation && installation !== message.installationId)) return;
  if (message.action === "cancel") {
    requests.get(message.id)?.abort();
    return;
  }
  if (!actionTypes.has(message.action) || requests.size >= 24 || requests.has(message.id)) {
    send({ id: message.id, ok: false, code: requests.size >= 24 ? "QUEUE_FULL" : "INVALID_REQUEST" });
    return;
  }
  installation = message.installationId;
  runtime ||= start(installation);
  const controller = new AbortController();
  requests.set(message.id, controller);
  try {
    const { account, plan } = await runtime;
    let result;
    switch (message.action) {
      case "status": result = await plan.status(); break;
      case "signin": result = await account.beginSignIn({ newAccount: message.newAccount === true }); break;
      case "signout": result = await account.signOut(); break;
      case "model": await plan.setModel(message.model); break;
      case "resume": plan.resumeUsage(); send({ event: "connection-changed" }); break;
      case "translate": result = { translations: await plan.translate(message.texts, controller.signal, message.language) }; break;
    }
    if (!controller.signal.aborted) send({ id: message.id, ok: true, ...result });
  } catch (error) {
    if (!controller.signal.aborted) send({ id: message.id, ok: false, code: error instanceof PlanError ? error.code : "TEMPORARY" });
  } finally {
    requests.delete(message.id);
  }
}

process.stdin.on("data", chunk => {
  buffered = Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32LE(0);
    if (length > MAX_MESSAGE) process.exit(1);
    if (buffered.length < length + 4) break;
    const payload = buffered.subarray(4, length + 4);
    buffered = buffered.subarray(length + 4);
    try {
      void handle(JSON.parse(payload.toString("utf8"))).catch(() => {});
    } catch {}
  }
});

process.stdin.on("end", () => {
  for (const controller of requests.values()) controller.abort();
  void runtime?.then(({ account }) => account.close()).catch(() => {});
});
process.stdout.on("error", () => process.exit(1));
