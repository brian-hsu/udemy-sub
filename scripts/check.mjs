import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const extension = join(root, 'extension');
const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
const metadata = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, metadata.version);
assert.deepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting']);
assert.deepEqual(manifest.optional_permissions, ['nativeMessaging', 'identity']);
assert.deepEqual(manifest.optional_host_permissions, ['https://notebook.googleapis.com/*', 'https://oauth2.googleapis.com/*']);
assert.match(manifest.key, /^[A-Za-z0-9+/]+=*$/, 'manifest key pins the extension ID used by OAuth redirects');
assert(!JSON.stringify(manifest).includes('<all_urls>'));
const paths = [manifest.background.service_worker, manifest.action.default_popup, ...Object.values(manifest.action.default_icon),
  ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap(item => [...(item.js ?? []), ...(item.css ?? [])])];
for (const path of paths) assert(existsSync(resolve(extension, path)), `Missing runtime file: ${path}`);
function check(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) check(path);
    else if (/\.m?js$/.test(entry.name)) execFileSync(process.execPath, ['--check', path]);
  }
}
check(extension);
console.log('Manifest version, references, permissions and JavaScript syntax passed.');
