import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';
import { data } from './data';
import { shared } from './shared-cache';
import { ACCESS_COOKIE, hasAccess } from './access';
import { isPlatformHost, subdomainOf } from './host';
import { dashboardOrigin, EDIT_HEADER, PREVIEW_COOKIE, verifyPreviewToken } from './preview';
import { PLATFORM_STORE_COOKIE } from './host';
import { resolveTheme, type Theme } from './theme';
import { KIT_COOKIE, previewTheme, readKitChoice, type KitChoice } from './kit-preview';
import { isFullStore, type Store, type StoreAny } from './types';
import { SUPPORTED, isLang, langOf, storeLanguages, type Lang } from './i18n/langs';
import { isLocalPath, ownLangTarget, prefixOf, redirectTarget } from './i18n/paths';
import { localizeStore, localizeTheme } from './i18n/content';

/** 2.136: the proxy's headers of a page in another language (/en/…): its language, and its path without the prefix */
export const LANG_HEADER = 'x-sf-lang';
export const LPATH_HEADER = 'x-sf-lpath';

/**
 * The store of this request. Its id comes only from the Host (a domain of store_domains) — or, on the storefront's own
 * addresses, from a preview token the dashboard signed. Never from the address, a header or a form of the browser.
 */
export interface Site {
  host: string;
  storeId: string;
  preview: boolean;          // the store's draft may be shown: a signed preview token, or the password of a store not yet published
  via: 'public' | 'token' | 'password';   // how this visitor sees it: on the air, the owner's preview link, the password
  platform: boolean;         // the storefront's own address (*.vercel.app, the root domain): only a preview lives there
  subdomain: string | null;  // <slug>.<STORE_ROOT_DOMAIN> (2.57.1)
  platformSlug: string | null; // the storefront's own address, opened at /s/<slug> (2.57.2): a store with no domain at all
  isPrimary: boolean;        // www ↔ the bare name, the subdomain ↔ the store's own domain: the other one redirects here
  primaryDomain: string | null;
  origin: string;            // canonical addresses: https://<the primary address>
  store: StoreAny;
  theme: Theme | null;
  live: boolean;             // may be shown: on the air, previewed, or opened with the password
  locked: boolean;           // not open to everyone (before publishing, or locked): never indexed
  passwordPage: boolean;     // "בקרוב" offers the password
  /** a kit's preview (2.64): the owner sees the store in a kit it has not applied — only with the preview token, never saved */
  kitPreview: KitChoice | null;
  /** the dashboard's visual editor (2.61): its origin, when this page was opened with a valid edit token — else null */
  edit: { origin: string; token: string } | null;
  /**
   * 2.136: the page's language (its prefix /en, /ar — none for the store's own), the store's own language, and the languages its
   * site has (its own first; one = a single-language site, exactly as before). `store` and `theme` are already in `lang`
   * (lib/i18n/content.ts); `fallback` — the home page's sections with no translation (shown in the store's own language).
   */
  lang: Lang;
  defaultLang: Lang;
  languages: Lang[];
  prefix: string;
  fallback: Set<string>;
  /** 2.136: the address asked for with a prefix that is not served here: the page answers as it did before (offLang — 404 / a
   *  store_redirects move of the whole address), or 308 to the same page without the store's own language's prefix */
  langGate: null | { kind: 'off'; path: string } | { kind: 'own'; path: string; to: string };
  /** 2.136 (review): the store's name in its own language (`store.name` is in the page's) — the provider's line of an order */
  ownName: string;
}

const seen = new Map<string, number>();

export const getSite = cache(async (host: string): Promise<Site | null> => {
  if (!host || host === '_') return null;
  const jar = await cookies();
  const h = await headers();
  // the visual editor's token (set by the proxy only, after it checked it) comes before a preview cookie
  const editToken = h.get(EDIT_HEADER);
  const editPv = editToken ? verifyPreviewToken(editToken, process.env.STOREFRONT_PREVIEW_SECRET) : null;
  const editOrigin = editPv ? dashboardOrigin(process.env.DASHBOARD_URL) : null;
  const pv = editPv && editOrigin ? editPv : verifyPreviewToken(jar.get(PREVIEW_COOKIE)?.value, process.env.STOREFRONT_PREVIEW_SECRET);
  const slug = subdomainOf(host);
  const resolved = slug ? await data.resolveSlug(slug) : await data.resolveHost(host);
  let storeId: string, token = false, platform = false, isPrimary = true;
  let platformSlug: string | null = null, platformResolved: Awaited<ReturnType<typeof data.resolveSlug>> = null;
  if (resolved) {
    storeId = resolved.store; isPrimary = resolved.primary; token = pv?.store === resolved.store;
  } else if (pv && isPlatformHost(host)) {
    storeId = pv.store; token = true; platform = true;
  } else if (isPlatformHost(host) && (platformSlug = jar.get(PLATFORM_STORE_COOKIE)?.value ?? null)) {
    // the storefront's own address with no domain at all: /s/<slug> chose the store (a cookie of this address)
    platformResolved = await data.resolveSlug(platformSlug);
    if (!platformResolved) return null;
    storeId = platformResolved.store; platform = true; isPrimary = platformResolved.primary;
  } else {
    return null;
  }
  let store = await shared.store(storeId, token);   // 2.74: kept for shoppers (shared-cache.ts)
  if (!store) return null;
  // before migration 3700 there is no access: on the air = public, as before
  const access = store.access ?? { mode: store.status === 'published' ? 'public' : 'closed', key: null };
  const unlocked = !token && access.mode === 'password' && hasAccess(jar.get(ACCESS_COOKIE)?.value, storeId, access.key);
  if (unlocked && store.status !== 'published') store = (await shared.store(storeId, true)) ?? store;   // the draft, behind the password
  // the subdomain: its canonical address is the store's own domain only once that works (the database says which)
  const primaryDomain = slug ? resolved?.primary_domain ?? null : platformResolved ? platformResolved.primary_domain ?? null
    : store.primary_domain ?? resolved?.primary_domain ?? null;
  const proto = h.get('x-forwarded-proto') === 'https' ? 'https' : 'http';
  const origin = primaryDomain && !platform ? `https://${primaryDomain}` : `${proto}://${h.get('host') ?? host}`;
  const editing = Boolean(token && editPv && editOrigin && editPv === pv);
  // the kit's preview: the owner's token only (a shopper's cookie means nothing), and not inside the visual editor
  const kitPreview = token && !editing && isFullStore(store) ? readKitChoice(jar.get(KIT_COOKIE)?.value) : null;
  // 2.136: the page's language — the proxy's prefix, when this store's site has it (the owner's preview and editor: any we speak)
  const defaultLang = langOf(store.lang);
  const languages = storeLanguages(store.lang, (store as { languages?: unknown }).languages);
  const allowed: readonly Lang[] = token ? SUPPORTED : languages;
  const asked = h.get(LANG_HEADER);
  const lpath = h.get(LPATH_HEADER) || '/';
  let lang = defaultLang;
  let langGate: Site['langGate'] = null;
  if (isLang(asked)) {
    const whole = `/${asked}${lpath.split('?')[0] === '/' ? '' : lpath.split('?')[0]}`;
    // 2.136 (review): a path that is another site's ("//evil.test" — the proxy never sends one) is never a language's page
    if (!isLocalPath(lpath)) langGate = { kind: 'off', path: whole };
    else if (asked === defaultLang && allowed.length > 1) langGate = { kind: 'own', path: whole, to: lpath };
    else if (asked !== defaultLang && allowed.includes(asked)) lang = asked;
    else langGate = { kind: 'off', path: whole };
  }
  const baseTheme = !isFullStore(store) ? null
    : kitPreview ? previewTheme(store.template, store.theme.settings, kitPreview, store.name)
    : resolveTheme(store.template, store.theme.settings);
  const localTheme = baseTheme && isFullStore(store) ? localizeTheme(baseTheme, store.theme.settings, lang, defaultLang) : null;
  return {
    host, storeId, preview: token || (unlocked && store.status !== 'published'), via: token ? 'token' : unlocked ? 'password' : 'public',
    platform, subdomain: slug, platformSlug: platformResolved ? platformSlug : null, isPrimary, primaryDomain, origin,
    store: localizeStore(store, lang),
    theme: localTheme?.theme ?? null,
    fallback: localTheme?.fallback ?? new Set<string>(),
    lang, defaultLang, languages, prefix: prefixOf(lang, defaultLang), langGate, ownName: store.name,
    kitPreview,
    live: access.mode === 'public' || token || unlocked,
    locked: access.mode !== 'public',
    passwordPage: access.mode === 'password' && (!platform || Boolean(platformResolved)),
    edit: editing ? { origin: editOrigin!, token: editToken! } : null,
  };
});

/** a domain the storefront served is "active" in the dashboard (once in 10 minutes per instance is plenty) */
export async function markSeen(host: string, slug: string | null = null) {
  const last = seen.get(host) ?? 0;
  if (Date.now() - last < 10 * 60_000) return;
  seen.set(host, Date.now());
  try { await (slug ? data.slugSeen(slug) : data.domainSeen(host)); } catch { seen.delete(host); }
}

/** the host of a page's address segment (the proxy wrote it) */
export function hostOf(param: string): string {
  try { return decodeURIComponent(param); } catch { return ''; }
}
export const decodeSlug = (s: string) => { try { return s.includes('%') ? decodeURIComponent(s) : s; } catch { return s; } };

/** a page of a store that may be shown — else the layout already shows "בקרוב" / 404 */
export async function liveSite(param: string): Promise<Site & { store: Store; theme: Theme }> {
  const site = await getSite(hostOf(param));
  if (!site || !site.live || !isFullStore(site.store) || !site.theme) notFound();
  await langGate(site);
  return site as Site & { store: Store; theme: Theme };
}

/**
 * 2.136: a page asked for with a language prefix it does not serve. The store's own language's prefix (/he/… on a Hebrew store
 * with more languages): a move of store_redirects for the whole address first (/he/old of an old site), else 308 to the same
 * address without it. A language the store does not have (/ar/… while Arabic is off, or any prefix on a single-language
 * store): exactly what the whole address did before — a move of store_redirects, else 404.
 * `keepOff` (2.136 review — the way back from paying and the order's page only): a language turned off while the customer
 * paid is no 404 there — the page is shown in the store's own language (getSite already made it so).
 */
export async function langGate(site: Site, { keepOff = false }: { keepOff?: boolean } = {}): Promise<void> {
  const g = site.langGate;
  if (!g) return;
  // the address as [...rest] read it before 2.136: each segment decoded
  const whole = g.path.split('/').map(decodeSlug).join('/');
  if (g.kind === 'own') {
    const to = await ownLangTarget(whole, g.to, (p) => data.redirect(site.storeId, p));
    if (!to) notFound();
    permanentRedirect(locationOf(to));
  }
  if (keepOff) return;
  await movedOr404({ ...site, prefix: '' }, whole);
}

/** an address that is gone: its 301 (permanent) if it moved, else 404 */
/**
 * 2.132.1: a redirect's target as a Location header — percent-encoded (a header holds ASCII only: "/pages/לייזר" thrown as is
 * made every moved Hebrew address a 500). An address already encoded stays as it is; a broken "%" is encoded, never thrown.
 */
export function locationOf(to: string): string {
  try { return encodeURI(decodeURI(to)); } catch { return encodeURI(to); }
}

export async function movedOr404(site: Site, path: string): Promise<never> {
  const target = await redirectTarget(site, path, (p) => data.redirect(site.storeId, p));
  if (target) permanentRedirect(locationOf(target));
  notFound();
}


