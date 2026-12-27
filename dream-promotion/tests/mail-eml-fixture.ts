/** 2.162.0 — mails built for the tests of forwarded mails (".eml"); every value invented. */
export const PDF = (s: string) => Buffer.from(`%PDF-1.4 ${s}`);
export const b64lines = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/(.{76})/g, '$1\r\n');
export type Part = { type: string; bytes?: Uint8Array; text?: string; disposition?: string; enc?: 'base64' | 'quoted-printable' | '7bit'; cid?: string; raw?: string };
/** a message: headers, then a multipart/mixed of the parts (CRLF, as mail is) */
export function message(subject: string, parts: Part[], boundary = 'b-outer-1'): string {
  const out = ['From: =?UTF-8?B?' + Buffer.from('ספק דמו').toString('base64') + '?= <billing@supplier.example>', 'To: owner@example.test',
    `Subject: ${subject}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '', 'This is a multi-part message in MIME format.'];
  for (const p of parts) {
    out.push(`--${boundary}`);
    if (p.raw !== undefined) { out.push(p.raw); continue; }
    out.push(`Content-Type: ${p.type}`);
    if (p.disposition) out.push(`Content-Disposition: ${p.disposition}`);
    if (p.cid) out.push(`Content-ID: <${p.cid}>`);
    const enc = p.enc ?? (p.bytes ? 'base64' : '7bit');
    out.push(`Content-Transfer-Encoding: ${enc}`, '');
    out.push(p.bytes ? (enc === 'base64' ? b64lines(p.bytes) : Buffer.from(p.bytes).toString('latin1')) : (p.text ?? ''));
  }
  out.push(`--${boundary}--`, '');
  return out.join('\r\n');
}
