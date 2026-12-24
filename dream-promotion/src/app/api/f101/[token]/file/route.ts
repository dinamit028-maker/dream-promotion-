import { businessOpen } from '@/lib/server/business';
import { MINUTE, PUBLIC_LIMITS, sharedRateLimited } from '@/lib/server/rate-limit';
import { hashToken, isToken, sha256 } from '@/lib/server/declarations';
import { adminDb } from '@/lib/server/admin';
import { ATTACH_TYPES, FORM101_BUCKET, MAX_FILE_BYTES, MAX_LINK_FILES, linkGone, linkJson, openRequest, pendingFolder, sniffAttachment } from '@/lib/server/form101';
import { ATTACH_LABEL } from '@/features/attendance/form101';
import { checkFactor, factorRefusal, factorUnavailable } from '@/lib/server/link-factor';

export const runtime = 'nodejs';

/**
 * An attachment of טופס 101 (a photo of the ID, a certificate) — one file per request, before the form is signed: into the private
 * bucket, in the link's own folder; the answer is its path, which the signing POST names (and checks is really there). A photo
 * arrives resized by the page; the type is read from the file's first bytes, never from what the browser says.
 * 2.154.0: at most MAX_LINK_FILES (20) files in a link's folder.
 * 2.157.0: the second factor's answer comes with the file (the form field `answer`) and is checked before anything is kept.
 */

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const limited = await sharedRateLimited(req, 'form101-file', PUBLIC_LIMITS.form101File, MINUTE);
  if (limited) return limited;
  if (!isToken(token)) return linkGone('not_found');
  const got = await openRequest(hashToken(token), businessOpen);
  if ('error' in got) return got.error;
  let form: FormData;
  try { form = await req.formData(); } catch { return linkJson(400, { code: 'bad_request', message: 'הקובץ לא הגיע. נסו שוב.' }); }
  const given = form.get('answer');
  const answer = typeof given === 'string' && given.trim() ? given.trim().slice(0, 320) : null;
  const check = await checkFactor(adminDb(), 'f101', hashToken(token), answer);
  if ('error' in check) return factorUnavailable();
  if (!check.legacy && check.answer.result !== 'ok') return factorRefusal(check.answer.result === 'ask' ? { ...check.answer, result: 'bad_answer' } : check.answer);
  const kind = String(form.get('kind') ?? '');
  const file = form.get('file');
  if (!(kind in ATTACH_LABEL) || !(file instanceof File)) return linkJson(400, { code: 'bad_request', message: 'הקובץ לא הגיע. נסו שוב.' });
  if (file.size > MAX_FILE_BYTES) return linkJson(413, { code: 'too_big', message: 'הקובץ גדול מדי (עד 4MB). צלמו שוב או שלחו PDF קטן יותר.' });
  const bytes = Buffer.from(await file.arrayBuffer());
  const type = sniffAttachment(bytes);
  if (!type) return linkJson(415, { code: 'bad_type', message: 'אפשר לצרף רק תמונה (JPG / PNG / HEIC) או PDF.' });
  const folder = pendingFolder(got.r);
  const { data: had, error: listErr } = await adminDb().storage.from(FORM101_BUCKET).list(folder, { limit: MAX_LINK_FILES + 1 });
  if (listErr) return linkJson(500, { code: 'server_error', message: 'הקובץ לא נשמר. נסו שוב.' });
  if ((had ?? []).length >= MAX_LINK_FILES) return linkJson(429, { code: 'too_many_files', message: `אפשר לצרף עד ${MAX_LINK_FILES} קבצים בטופס אחד.` });
  const path = `${folder}/${crypto.randomUUID()}.${ATTACH_TYPES[type]}`;
  const { error } = await adminDb().storage.from(FORM101_BUCKET).upload(path, bytes, { contentType: type, upsert: false });
  if (error) return linkJson(500, { code: 'server_error', message: 'הקובץ לא נשמר. נסו שוב.' });
  return linkJson(200, { path, kind, name: String(file.name ?? '').slice(0, 120), sha256: sha256(bytes), type, size: bytes.byteLength });
}
