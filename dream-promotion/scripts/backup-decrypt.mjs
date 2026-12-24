#!/usr/bin/env node
/**
 * 2.157.0 — opens one encrypted backup file of Dream (docs/BACKUP_RESTORE_HE.md). The same format as
 * src/lib/server/backup-crypto.ts (keep the two in step):
 *   "DPBK" | version 1 | key id length n | key id (n bytes) | IV (12) | ciphertext | GCM tag (16); the header is the additional data.
 *
 * Usage (the key only from the environment — never on the command line, in the shell's history or in a file in the repo):
 *   read -s BACKUP_ENC_KEY; export BACKUP_ENC_KEY        (paste the key — nothing is shown — then Enter)
 *   node scripts/backup-decrypt.mjs <in-file> <out-file> [--gunzip] [--sha256 <hex>]
 *   unset BACKUP_ENC_KEY                                  (when done)
 *   An older key after a rotation: read -s BACKUP_ENC_KEY_PREVIOUS; export BACKUP_ENC_KEY_PREVIOUS ('<base64>' or
 *   '<key id>:<base64>', several separated by commas).
 *
 *   --sha256 <hex>  checks the downloaded file first (backup_runs.sha256 / backup_files.sha256)
 *   --gunzip        a run's file (the tables) is a gzip of JSON inside — writes the JSON itself
 * It prints only the key id, sizes and the hash check — never the content.
 */
import { createDecipheriv, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const [input, output] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--sha256');
if (!input || !output) {
  console.error('usage: read -s BACKUP_ENC_KEY; export BACKUP_ENC_KEY; node scripts/backup-decrypt.mjs <in-file> <out-file> [--gunzip] [--sha256 <hex>]');
  process.exit(2);
}

const KEY_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const parseKey = (b64) => {
  const t = String(b64 ?? '').trim();
  if (!t) return null;
  const k = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return k.length === 32 ? k : null;
};
const idOf = (k) => createHash('sha256').update(k).digest('hex').slice(0, 8);
const keys = [];
const current = parseKey(process.env.BACKUP_ENC_KEY);
if (current) keys.push({ id: KEY_ID.test(String(process.env.BACKUP_ENC_KEY_ID ?? '')) ? process.env.BACKUP_ENC_KEY_ID : idOf(current), key: current });
for (const x of String(process.env.BACKUP_ENC_KEY_PREVIOUS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const at = x.lastIndexOf(':');
  const k = parseKey(at > 0 ? x.slice(at + 1) : x);
  if (k) keys.push({ id: at > 0 && KEY_ID.test(x.slice(0, at)) ? x.slice(0, at) : idOf(k), key: k });
}
if (!keys.length) { console.error('BACKUP_ENC_KEY is not set (or is not 32 bytes of base64). Set it with: read -s BACKUP_ENC_KEY; export BACKUP_ENC_KEY'); process.exit(2); }
// every key id once (as src/lib/server/backup-crypto.ts): two different keys with one id — refused
for (const k of keys) {
  if (keys.some((x) => x !== k && x.id === k.id && !x.key.equals(k.key))) { console.error(`two different keys have the id "${k.id}" — fix BACKUP_ENC_KEY / BACKUP_ENC_KEY_PREVIOUS.`); process.exit(2); }
}

const file = readFileSync(input);
const want = value('--sha256');
if (want) {
  const got = createHash('sha256').update(file).digest('hex');
  if (got !== want.toLowerCase()) { console.error(`sha256 mismatch: the file is not the one recorded (${got}).`); process.exit(1); }
  console.log('sha256: as recorded ✓');
}
if (file.length < 6 || file.subarray(0, 4).toString('ascii') !== 'DPBK') {
  console.error('not an encrypted Dream backup (no "DPBK" header) — a run before 2.157.0 is a plain .json.gz: gunzip it.');
  process.exit(1);
}
const version = file[4], n = file[5];
if (version !== 1 || n < 1 || n > 64 || file.length < 6 + n + 12 + 16) { console.error(`unknown format (version ${version}).`); process.exit(1); }
const keyId = file.subarray(6, 6 + n).toString('ascii');
const iv = file.subarray(6 + n, 6 + n + 12);
const k = keys.find((x) => x.id === keyId);
if (!k) { console.error(`the file was sealed with key "${keyId}", which is not in BACKUP_ENC_KEY / BACKUP_ENC_KEY_PREVIOUS.`); process.exit(1); }
const d = createDecipheriv('aes-256-gcm', k.key, iv);
d.setAAD(file.subarray(0, 6 + n + 12));
d.setAuthTag(file.subarray(file.length - 16));
let plain;
try { plain = Buffer.concat([d.update(file.subarray(6 + n + 12, file.length - 16)), d.final()]); }
catch { console.error('the file does not open with this key (wrong key, or the file was changed).'); process.exit(1); }
const out = flag('--gunzip') ? gunzipSync(plain) : plain;
writeFileSync(output, out, { mode: 0o600 });
console.log(`opened with key ${keyId}: ${file.length} bytes → ${out.length} bytes in ${output}`);
