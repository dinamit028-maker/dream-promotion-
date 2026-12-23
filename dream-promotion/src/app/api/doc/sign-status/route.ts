import { NextResponse } from 'next/server';
import { userFromRequest } from '@/lib/server/admin';
import { readBlockedFor } from '@/lib/server/business';
import { certificateInfo } from '@/lib/server/sign-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Is the document-signing certificate set (Vercel env), whose is it and until when — never the key itself. */
export async function GET(req: Request) {
  const userId = await userFromRequest(req);
  if (!userId) return NextResponse.json({ code: 'no_session' }, { status: 401 });
  const blocked = await readBlockedFor(userId);
  if (blocked) return NextResponse.json(blocked, { status: 403 });
  return NextResponse.json(certificateInfo());
}
