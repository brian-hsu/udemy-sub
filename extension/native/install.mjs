import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "org.dual_classroom.chatgpt";
const nativeRoot = dirname(fileURLToPath(import.meta.url));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";

if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("需要 Node.js 22 以上。");
if (!["linux", "darwin"].includes(process.platform)) throw new Error("目前提供 Linux 與 macOS 的安裝程式。");
const [id, customChromeDirectory, customDataDirectory] = process.argv.slice(2);
const unpacked = await realpath(join(nativeRoot, ".."));
// A manifest "key" pins the ID; otherwise Chrome derives an unpacked extension's ID from its folder path.
const manifestKey = JSON.parse(await readFile(join(unpacked, "manifest.json"), "utf8")).key;
const idSource = typeof manifestKey === "string" && manifestKey ? Buffer.from(manifestKey, "base64") : unpacked;
const extensionId = id || createHash("sha256").update(idSource).digest("hex").slice(0, 32)
  .replace(/[0-9a-f]/g, char => String.fromCharCode(97 + parseInt(char, 16)));
if (!/^[a-p]{32}$/.test(extensionId)) throw new Error("請輸入 chrome://extensions 上的 32 字元擴充功能 ID。");
const appDirectory = process.platform === "darwin"
  ? join(homedir(), "Library", "Application Support")
  : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
const chromeDirectory = process.platform === "darwin"
  ? join(appDirectory, "Google", "Chrome")
  : join(process.env.CHROME_CONFIG_HOME || appDirectory, "google-chrome");
const manifestDirectory = join(customChromeDirectory ? resolve(customChromeDirectory) : chromeDirectory, "NativeMessagingHosts");
const dataDirectory = customDataDirectory ? resolve(customDataDirectory) : join(appDirectory, "dual-classroom-chatgpt");
await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
await mkdir(manifestDirectory, { recursive: true });
const launcher = join(dataDirectory, "chatgpt-host");
const manifestPath = join(manifestDirectory, `${HOST}.json`);
const allowed = new Set([`chrome-extension://${extensionId}/`]);
try {
  const previous = JSON.parse(await readFile(manifestPath, "utf8"));
  if (previous.name === HOST && Array.isArray(previous.allowed_origins)) {
    for (const origin of previous.allowed_origins) if (/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin)) allowed.add(origin);
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
await writeFile(`${launcher}.tmp-${process.pid}`, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(nativeRoot, "chatgpt-host.mjs"))} ${quote(dataDirectory)} "$@"\n`, {
  mode: 0o700, flag: "wx",
});
await rename(`${launcher}.tmp-${process.pid}`, launcher);
await writeFile(`${manifestPath}.tmp-${process.pid}`, JSON.stringify({
  name: HOST, description: "Dual Classroom ChatGPT plan helper", path: launcher, type: "stdio", allowed_origins: [...allowed],
}, null, 2) + "\n", { mode: 0o600, flag: "wx" });
await rename(`${manifestPath}.tmp-${process.pid}`, manifestPath);
console.log(`ChatGPT 本機助手已登錄。\n擴充功能 ID：${extensionId}\n登錄檔：${manifestPath}`);
