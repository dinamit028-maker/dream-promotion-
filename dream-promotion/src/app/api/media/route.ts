import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { blockedFor, workBusiness } from '@/lib/server/business';
import { failed } from '@/lib/server/fail';

export const runtime = 'nodejs';

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

/**
 * User uploads, in two steps so large files never pass through this function:
 *  action "sign"     → a one-time upload link into the user's own folder
 *  action "register" → after the browser uploaded the file: a long-lived read link + a row in `media`
 * Works without any storage policies, because the server hands out the link.
 */
/** Allowed upload types (by extension, then checked again against what storage recorded). */
const EXT_FAMILY: Record<string, 'image' | 'video' | 'audio' | 'json'> = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', heic: 'image', heif: 'image',
  mp4: 'video', mov: 'video', webm: 'video', m4v: 'video',
  mp3: 'audio', m4a: 'audio', aac: 'audio', wav: 'audio', ogg: 'audio',
  json: 'json', // the caption pack of the reel renderer (never registered as media)
};
const MAX_BYTES = { image: 25 * 1024 * 1024, video: 200 * 1024 * 1024, audio: 50 * 1024 * 1024, json: 30 * 1024 * 1024 };

export async function POST(req: Request) {
  if (!URL_ || !SERVICE) return NextResponse.json({ code: 'no_cloud', message: 'Supabase is not configured' }, { status: 503 });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return NextResponse.json({ code: 'no_session', message: 'sign in required' }, { status: 401 });

  const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  const { data: u } = await admin.auth.getUser(token);
  const user = u?.user;
  if (!user) return NextResponse.json({ code: 'bad_session', message: 'sign in required' }, { status: 401 });
  // a locked business or a register-only member doesn't spend storage or import (2.52.1)
  const blocked = await blockedFor(user.id);
  if (blocked) return NextResponse.json(blocked, { status: 403 });

  try {
    const body = await req.json();
    if (body.action === 'sign') {
      const ext = String(body.ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
      const family = EXT_FAMILY[ext];
      if (!family) return NextResponse.json({ code: 'bad_type', message: `סוג קובץ לא נתמך (.${ext})` }, { status: 400 });
      const size = Number(body.size);
      if (Number.isFinite(size) && size > MAX_BYTES[family]) {
        return NextResponse.json({ code: 'too_large', message: `הקובץ גדול מדי. עד ${Math.round(MAX_BYTES[family] / 1024 / 1024)} MB.` }, { status: 413 });
      }
      const path = `${user.id}/upload/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { data, error } = await admin.storage.from('assets').createSignedUploadUrl(path);
      if (error || !data) return failed('media.sign', error ?? 'no link', 'sign_failed');
      return NextResponse.json({ path, token: data.token });
    }

    if (body.action === 'register') {
      const path = String(body.path || '');
      if (!path.startsWith(`${user.id}/`)) return NextResponse.json({ code: 'forbidden', message: 'not your file' }, { status: 403 });
      if (path.includes('..') || path.split('/').length !== 3 || path.split('/')[1] !== 'upload') {
        return NextResponse.json({ code: 'forbidden', message: 'not an upload path' }, { status: 403 });
      }
      // what actually landed in storage — not what the browser says it is
      const folder = path.slice(0, path.lastIndexOf('/'));
      const fileName = path.slice(path.lastIndexOf('/') + 1);
      const listed = await admin.storage.from('assets').list(folder, { search: fileName, limit: 5 });
      const obj = listed.data?.find((o) => o.name === fileName);
      if (!obj) return NextResponse.json({ code: 'not_uploaded', message: 'the file was not uploaded' }, { status: 400 });
      const mime = String((obj.metadata as any)?.mimetype || '').toLowerCase();
      const bytes = Number((obj.metadata as any)?.size || 0);
      const family = mime.split('/')[0] as 'image' | 'video' | 'audio';
      const extFamily = EXT_FAMILY[fileName.split('.').pop() || ''];
      if (!['image', 'video', 'audio'].includes(family) || (extFamily && extFamily !== family) || bytes > MAX_BYTES[family]) {
        await admin.storage.from('assets').remove([path]);
        return NextResponse.json({ code: 'bad_file', message: 'הקובץ נדחה: סוג או גודל לא מתאימים.' }, { status: 400 });
      }
      const kind = family;
      const signed = await admin.storage.from('assets').createSignedUrl(path, 60 * 60 * 24 * 365);
      if (!signed.data?.signedUrl) return failed('media.read_link', signed.error ?? 'no link', 'read_link_failed');
      // the business is the server's (2.154.0) — never the database's default for a row written by the service role
      const row = await admin.from('media').insert({
        user_id: user.id, business_id: await workBusiness(user.id), url: signed.data.signedUrl, storage_path: path,
        name: String(body.name || '').slice(0, 200), kind, source: 'upload',
      }).select('id').single();
      if (row.error) return failed('media.row', row.error, 'row_failed');
      return NextResponse.json({ id: row.data.id, url: signed.data.signedUrl });
    }

    return NextResponse.json({ code: 'bad_request', message: 'unknown action' }, { status: 400 });
  } catch (e: any) {
    return failed('media', e, 'media_error');
  }
}
