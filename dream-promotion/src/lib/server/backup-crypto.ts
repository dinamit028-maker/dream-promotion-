import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * 2.157.0 (security phase 4, migration 20261224009200) — the backups are encrypted: AES-256-GCM with the key in Vercel
 * (BACKUP_ENC_KEY — 32 random bytes, base64), never in the code, the database or a backup. One format for the tables' file of a
 * run and for every file copy (scripts/backup-decrypt.mjs reads the same — keep the two in step):
 *
 *   offset  size  what
 *   0       4     magic "DPBK"
 *   4       1     version (1)
 *   5       1     the key id's length (n, 1..64)
 *   6       n     the key id (ASCII — A-Z a-z 0-9 . _ : -)
 *   6+n     12    the IV (random, per file)
 *   18+n    …     the ciphertext
 *   end-16  16    the GCM tag
 *
 * The header (magic … IV) is the GCM additional data: a changed key id or IV fails the tag like a changed byte of the content.
 * The key id says which key sealed a file (backup_runs.key_id / backup_files.key_id): the first 8 hex of the key's sha-256, or
 * BACKUP_ENC_KEY_ID. A file of an older key opens with BACKUP_ENC_KEY_PREVIOUS (comma separated, base64) after a rotation.
 */
export const MAGIC = Buffer.from('DPBK', 'ascii');
export const VERSION = 1;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
const KEY_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export interface BackupKey { id: string; key: Buffer }

/** the id of a key: the first 8 hex of its sha-256 */
export const keyIdOf = (key: Buffer) => createHash('sha256').update(key).digest('hex').slice(0, 8);

/** a base64 key of exactly 32 bytes, else null */
export function parseKey(b64: string | undefined | null): Buffer | null {
  const t = String(b64 ?? '').trim();
  if (!t || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return null;
  const key = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return key.length === 32 ? key : null;
}

export type KeyProblem = '' | 'missing' | 'invalid' | 'duplicate_id';

/**
 * the key that seals new backups (BACKUP_ENC_KEY), and every key that may open one (+ BACKUP_ENC_KEY_PREVIOUS).
 * { key: null, problem } when it is not set ('missing') or not 32 bytes of base64 ('invalid') — never the key in the problem.
 * Every key id is unique: the same key twice is kept once; two DIFFERENT keys with one id ('duplicate_id' — a file's header
 * could not say which opens it) — refused: no key seals anything until it is fixed (the super admin is told by the timer).
 */
export function backupKeys(env: Record<string, string | undefined> = process.env): { key: BackupKey | null; all: BackupKey[]; problem: KeyProblem } {
  const raw = env.BACKUP_ENC_KEY;
  const key = parseKey(raw);
  const named = String(env.BACKUP_ENC_KEY_ID ?? '').trim();
  const current = key ? { id: KEY_ID.test(named) ? named : keyIdOf(key), key } : null;
  // each: base64, or "<key id>:<base64>" for a key that had its own BACKUP_ENC_KEY_ID (base64 has no ':')
  const previous = String(env.BACKUP_ENC_KEY_PREVIOUS ?? '').split(',').map((x) => x.trim()).filter(Boolean).flatMap((x) => {
    const at = x.lastIndexOf(':');
    const id = at > 0 ? x.slice(0, at) : '', k = parseKey(at > 0 ? x.slice(at + 1) : x);
    return k ? [{ id: KEY_ID.test(id) ? id : keyIdOf(k), key: k }] : [];
  });
  const all: BackupKey[] = [];
  for (const k of [...(current ? [current] : []), ...previous]) {
    const same = all.find((x) => x.id === k.id);
    if (!same) { all.push(k); continue; }
    if (!same.key.equals(k.key)) return { key: null, all: [], problem: 'duplicate_id' };   // one id, two keys — refused
  }
  return { key: current, all, problem: current ? '' : raw && raw.trim() ? 'invalid' : 'missing' };
}

/** the header of a sealed file (also the additional data of its tag) */
export function header(keyId: string, iv: Buffer): Buffer {
  if (!KEY_ID.test(keyId)) throw new Error('backup_key_id');
  if (iv.length !== IV_BYTES) throw new Error('backup_iv');
  const id = Buffer.from(keyId, 'ascii');
  return Buffer.concat([MAGIC, Buffer.from([VERSION, id.length]), id, iv]);
}

/** seal: header ‖ ciphertext ‖ tag */
export function seal(plain: Uint8Array, k: BackupKey, iv: Buffer = randomBytes(IV_BYTES)): Buffer {
  const head = header(k.id, iv);
  const c = createCipheriv('aes-256-gcm', k.key, iv);
  c.setAAD(head);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([head, body, c.getAuthTag()]);
}

/** what the header of a sealed file says (null: not one of ours) — no key needed */
export function readHeader(file: Uint8Array): { version: number; keyId: string; iv: Buffer; headLength: number } | null {
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (b.length < 6 || !b.subarray(0, 4).equals(MAGIC)) return null;
  const version = b[4], n = b[5];
  if (version !== VERSION || n < 1 || n > 64 || b.length < 6 + n + IV_BYTES + TAG_BYTES) return null;
  const keyId = b.subarray(6, 6 + n).toString('ascii');
  if (!KEY_ID.test(keyId)) return null;
  return { version, keyId, iv: Buffer.from(b.subarray(6 + n, 6 + n + IV_BYTES)), headLength: 6 + n + IV_BYTES };
}

export const isSealed = (file: Uint8Array) => readHeader(file) !== null;

/** open a sealed file with the key its header names (one of `keys`) — throws 'backup_not_sealed' / 'backup_key_unknown' / a GCM failure */
export function open(file: Uint8Array, keys: BackupKey[]): { plain: Buffer; keyId: string } {
  const h = readHeader(file);
  if (!h) throw new Error('backup_not_sealed');
  const k = keys.find((x) => x.id === h.keyId);
  if (!k) throw new Error('backup_key_unknown');
  const b = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const d = createDecipheriv('aes-256-gcm', k.key, h.iv);
  d.setAAD(b.subarray(0, h.headLength));
  d.setAuthTag(b.subarray(b.length - TAG_BYTES));
  const plain = Buffer.concat([d.update(b.subarray(h.headLength, b.length - TAG_BYTES)), d.final()]);
  return { plain, keyId: h.keyId };
}

export const sha256hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
