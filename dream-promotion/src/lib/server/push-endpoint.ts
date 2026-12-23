/**
 * 2.154.0: a device's push address must be one of the browsers' push services — never any https address (the server
 * would POST to it with its VAPID signature on every notification). Chrome / Edge / Android: FCM; Safari: Apple;
 * Firefox: Mozilla; Windows: WNS.
 */
const EXACT = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const SUFFIX = ['.push.apple.com', '.notify.windows.com'];

export function pushEndpointAllowed(endpoint: string): boolean {
  if (!/^https:\/\/\S{10,2000}$/.test(endpoint)) return false;
  let u: URL;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return EXACT.has(host) || SUFFIX.some((s) => host.endsWith(s) && host.length > s.length);
}
