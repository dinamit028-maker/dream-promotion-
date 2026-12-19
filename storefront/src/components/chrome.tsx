import { responsive } from '@/lib/responsive-image';
import type { ReactNode } from 'react';
import { noStickyCta, safeHref, STICKY_CTA_TEXT } from '@/lib/theme';
import { legalNumberLabel, storeWhatsapp, telHref, whatsappHref, type WhatsappTo } from '@/lib/format';
import type { Site } from '@/lib/site';
import type { Link, PolicyKind, Store } from '@/lib/types';
import { CartBadge } from './CartBadge';
import { UnlockForm } from './UnlockForm';
import { CookieConsent, CookieSettings } from './CookieConsent';
import { isGa4Id, isPixelId } from '@/lib/track';
import { EditBridge } from './EditBridge';
import { A11yMenu } from './A11yMenu';
import { StickyCta } from './StickyCta';
import { HeaderStick } from './HeaderStick';
import { PasswordBar, PreviewBar } from './PreviewBar';
import { editLink } from '@/lib/edit';
import { dirOf } from '@/lib/content';
import { hoursRows, type Business } from '@/lib/business';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf, NATIVE_NAMES, type Lang } from '@/lib/i18n/langs';
import { href as hrefOf, langPath, withPrefix } from '@/lib/i18n/paths';
import { LangSwitch } from './LangSwitch';
import { LangSuggest, type LangOffer } from './LangSuggest';


/**
 * 2.133: the opening hours the business set (settings.business.hours) — days in the store's language (2.134), Sunday first,
 * each time one left-to-right run. Nothing at all when there are none (the footer and the contact section exactly as before).
 */
export function OpeningHours({ business, id, className, lang = 'he' }: { business: Business | null; id: string; className?: string; lang?: Lang }) {
  const rows = hoursRows(business, lang);
  if (!rows.length) return null;
  return (
    <div className={className ? `opening-hours ${className}` : 'opening-hours'}>
      <h3 id={id} className="hours-title">{getT(lang).shell.openingHours}</h3>
      <dl className="hours-list">
        {rows.map((r, i) => <div key={i} className="hours-row"><dt>{r.days}</dt><dd><bdi dir="ltr">{r.time}</bdi></dd></div>)}
      </dl>
    </div>
  );
}

/** a policy's title when the business gave none — in the store's language (2.134) */
export const policyTitle = (kind: PolicyKind, lang: Lang = 'he'): string => getT(lang).shell.policyTitles[kind];

/** a menu link → a safe address ("whatsapp" → the store's WhatsApp); a link that does not fit is dropped. 2.136: a path of the
 *  store in the page's language (prefix: /en, /ar — none for the store's own) */
export function resolveHref(href: string, store: Store, prefix = ''): string | null {
  const h = safeHref(href);
  if (h === 'whatsapp') return whatsappHref(storeWhatsapp(store), getT(store.lang).client.wa.siteGreeting(store.name));
  return h ? withPrefix(prefix, h) : h;
}
const external = (href: string) => /^https:\/\//.test(href);

/** the main menu: the business's, else "all the bags" + the collections */
function mainLinks(store: Store): Link[] {
  if (store.menus.main.length) return store.menus.main;
  const t = getT(store.lang).shell;
  return [{ label: t.allProducts, href: '/collections/all' }, ...store.collections.slice(0, 4).map((c) => ({ label: c.title, href: `/collections/${c.slug}`, ...(c.lang ? { lang: c.lang } : {}) })),
    { label: t.contactUs, href: '#contact' }];
}

function NavLink({ link, store, prefix = '' }: { link: Link; store: Store; prefix?: string }) {
  const href = resolveHref(link.href, store, prefix);
  if (!href) return null;
  return <li><a href={href} {...(external(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {})} {...langAttrs(link.lang)}>{link.label}</a></li>;
}

export function Header({ site, here = '/' }: { site: Site & { store: Store }; here?: string }) {
  const { store, theme, prefix } = site;
  const links = mainLinks(store);
  const ann = theme?.announcement;
  const annHref = ann?.href ? resolveHref(ann.href, store, prefix) : null;
  const e = Boolean(site.edit);
  const t = getT(store.lang).shell;
  // 2.136: not translated into the page's language — its words in the store's own, marked
  const annLang = site.fallback?.has('@announcement') ? langAttrs(site.defaultLang) : {};
  return (
    <>
      {ann?.enabled && ann.text && (
        <div className="announce" role="region" aria-label={t.announcement} {...editLink(e, 'announcement')}>{annHref ? <a href={annHref} {...annLang}>{ann.text}</a> : site.fallback?.has('@announcement') ? <span {...annLang}>{ann.text}</span> : ann.text}</div>
      )}
      {/* 2.133: see-through over the home page's full-image hero at the top, stuck to the top with a surface once scrolled */}
      {theme?.chrome.header === 'transparent-overlay' && <HeaderStick />}
      <header className="site-header" {...editLink(e, 'menus:main')}>
        <div className="wrap header-row">
          <details className="menu">
            <summary aria-label={t.openMenu}><span className="burger" aria-hidden="true" /></summary>
            <nav aria-label={t.mainMenu} className="menu-panel">
              <ul role="list">{links.map((l, i) => <NavLink key={i} link={l} store={store} prefix={prefix} />)}</ul>
              {/* 2.136: the site's languages by their own names, in the phone's menu */}
              <LangSwitch site={site} here={here} className="lang-switch--menu" />
            </nav>
          </details>
          <a href={hrefOf(site, '/')} className="brand" {...editLink(e, 'settings')} aria-label={t.homeOf(store.name)}>
            {store.logo_url
              // eslint-disable-next-line @next/next/no-img-element
              // 2.141.2: the 400 file where it is enough (it was the 800 one for a 44px-high logo). 2.133: the attributes give its shape only; CSS (.brand-logo: height auto, max-height 44px) keeps a small logo its own size
              ? <img src={store.logo_url} {...responsive(store.logo_url, 'logo')} alt={store.name} className="brand-logo" width={176} height={44} decoding="async" />
              : <span className="brand-name">{store.name}</span>}
          </a>
          <nav aria-label={t.mainMenu} className="nav-wide">
            <ul role="list">{links.map((l, i) => <NavLink key={i} link={l} store={store} prefix={prefix} />)}</ul>
          </nav>
          {/* 2.63, the header "search-heavy": a search field in the header itself (a plain form to the store's own search page) */}
          {theme?.chrome.header === 'search-heavy' && (
            <form action={hrefOf(site, '/search')} role="search" className="header-search">
              <label htmlFor="header-q" className="sr-only">{t.searchSite}</label>
              <input id="header-q" name="q" type="search" placeholder={t.searchPlaceholder} enterKeyHint="search" />
              <button type="submit" className="btn btn-primary">{t.search}</button>
            </form>
          )}
          {/* the search and the cart together (2.63: a header variant places them as one; the classic header ignores the box) */}
          <div className="header-tools">
            {/* 2.136: a computer's header — the languages by short codes (עב / EN / ع) */}
            <LangSwitch site={site} here={here} compact />
            <a href={hrefOf(site, '/search')} className="icon-link" aria-label={t.search}>
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </a>
            {store.can_buy && <CartBadge />}
          </div>
        </div>
      </header>
    </>
  );
}

export function Footer({ site, here = '/' }: { site: Site & { store: Store }; here?: string }) {
  const { store, prefix } = site;
  const e = Boolean(site.edit);
  const lang = langOf(store.lang);
  const T = getT(lang);
  const t = T.shell;
  const wa = whatsappHref(storeWhatsapp(store), T.client.wa.siteGreeting(store.name));
  const year = new Date().getFullYear();
  const footerLinks: Link[] = store.menus.footer.length ? store.menus.footer : store.collections.slice(0, 6).map((c) => ({ label: c.title, href: `/collections/${c.slug}`, ...(c.lang ? { lang: c.lang } : {}) }));
  return (
    <footer className="site-footer">
      <div className="wrap footer-grid">
        <section aria-labelledby="f-store" {...editLink(e, 'settings')}>
          <h2 id="f-store" className="footer-title">{store.name}</h2>
          {store.description && <p className="muted">{store.description}</p>}
        </section>
        {footerLinks.length > 0 && (
          <nav aria-labelledby="f-shop" {...editLink(e, 'menus:footer')}>
            <h2 id="f-shop" className="footer-title">{t.footerShop}</h2>
            <ul role="list">{footerLinks.map((l, i) => <NavLink key={i} link={l} store={store} prefix={prefix} />)}</ul>
          </nav>
        )}
        {/* 2.104: always — "נגישות" is on every site (the business's statement, else the automatic one) */}
        <nav aria-labelledby="f-info">
          <h2 id="f-info" className="footer-title">{t.footerInfo}</h2>
          <ul role="list">
            {store.policies.filter((p) => p.policy !== 'accessibility').map((p) => <li key={p.policy} {...editLink(e, `page:policy:${p.policy}`)}><a href={hrefOf(site, `/policies/${p.policy}`)} {...langAttrs(p.title ? p.lang : undefined)}>{p.title || t.policyTitles[p.policy]}</a></li>)}
            <li {...editLink(e, 'page:policy:accessibility')}><a href={hrefOf(site, '/policies/accessibility')}>{t.accessibility}</a></li>
            {store.can_buy && <li><a href={hrefOf(site, '/cancel')}>{t.cancelDeal}</a></li>}
            {(isGa4Id(store.ga4_id) || isPixelId(store.meta_pixel_id)) && !site.preview && <li><CookieSettings /></li>}
          </ul>
        </nav>
        <section aria-labelledby="f-contact" id="contact-details" {...editLink(e, 'settings')}>
          <h2 id="f-contact" className="footer-title">{t.contact}</h2>
          <ul role="list" className="contact-list">
            {store.contact.phone && <li><a href={telHref(store.contact.phone, store.country)}><bdi dir={dirOf(store.contact.phone)}>{store.contact.phone}</bdi></a></li>}
            {wa && <li><a href={wa} target="_blank" rel="noopener noreferrer">{t.whatsapp}</a></li>}
            {store.contact.email && <li><a href={`mailto:${store.contact.email}`}><bdi>{store.contact.email}</bdi></a></li>}
            {store.contact.address && <li><bdi dir={dirOf(store.contact.address)}>{store.contact.address}</bdi></li>}
            {site.theme?.business?.mapUrl && <li><a href={site.theme.business.mapUrl} target="_blank" rel="noopener noreferrer">{t.map}</a></li>}
          </ul>
          <OpeningHours business={site.theme?.business ?? null} id="f-hours" lang={lang} />
        </section>
      </div>
      <div className="wrap legal" {...editLink(e, 'settings')}>
        {/* 2.126.1: each value its own direction run (<bdi>), so "221 Rutgers St, …" keeps its order in a Hebrew page */}
        <p>
          {store.legal.name && <bdi dir={dirOf(store.legal.name)}>{store.legal.name}</bdi>}
          {store.legal.number && <> · {legalNumberLabel(store.legal.number_kind, lang)} <bdi dir="ltr">{store.legal.number}</bdi></>}
          {store.legal.address && <> · <bdi dir={dirOf(store.legal.address)}>{store.legal.address}</bdi></>}
        </p>
        <p>© {year} {store.name}</p>
        {/* 2.136: the site's languages by their own names */}
        <LangSwitch site={site} here={here} className="lang-switch--footer" landmark={false} />
      </div>
    </footer>
  );
}

/** the accessibility menu: on, unless the owner turned it off (2.104) — and never inside the dashboard's editor */
export const a11yMenuOn = (site: Site & { store: Store }) => site.store.a11y_widget !== false && !site.edit;

/**
 * 2.132: the WhatsApp bar at the bottom of a phone's screen — only when the business turned it on, has a WhatsApp number (the
 * same check as every WhatsApp link — whatsappHref), and the page is not the cart or the payment (their own buttons are there)
 */
export function stickyCtaOf(site: Site & { store: Store }, path: string): { to: WhatsappTo; text: string; path: string } | null {
  if (site.theme?.chrome.stickyCta !== 'whatsapp' || noStickyCta(path)) return null;
  const to = storeWhatsapp(site.store);
  if (!whatsappHref(to, '')) return null;
  // the default words in the store's language (2.134 — in Hebrew STICKY_CTA_TEXT, as before)
  return { to, text: site.theme.ctaText || (site.store.lang === 'he' ? STICKY_CTA_TEXT : getT(site.store.lang).shell.stickyCta), path };
}

/**
 * 2.136: the suggestion bar's offers — every other language of the site, its address of this page and its words in itself.
 * None on a single-language site, in the owner's preview or editor, or for a robot.
 */
export function langOffers(site: Site, here: string, bot: boolean): LangOffer[] {
  // 2.144.4: not with a password either — the bar would sit over "the site is not open to everyone yet"
  if (site.languages.length < 2 || site.via === 'token' || site.via === 'password' || site.edit || bot) return [];
  return site.languages.filter((l) => l !== site.lang).map((l) => {
    const t = getT(l).shell.lang;
    const name = NATIVE_NAMES[l];
    return { lang: l, href: langPath(site, l, here), text: t.available(t.names[l]), cta: t.switchTo(t.names[l] || name), close: t.close, label: t.bar };
  });
}

export function StoreChrome({ site, children, path = '/', here, bot = false }: { site: Site & { store: Store }; children: ReactNode; path?: string; here?: string; bot?: boolean }) {
  const cta = stickyCtaOf(site, path);
  const at = here ?? path;
  const offers = langOffers(site, at, bot);
  const measured = site.via === 'public' && !site.locked && !site.platform && site.store.status === 'published';
  // only ids of the right shape — the banner names exactly the tools that would load
  const analytics = measured && isGa4Id(site.store.ga4_id) ? site.store.ga4_id : '';
  // 2.141: the Meta Pixel — like Google Analytics, only on the public site, and only after the shopper agreed
  const pixel = measured && isPixelId(site.store.meta_pixel_id) ? site.store.meta_pixel_id ?? '' : '';
  return (
    <>
      <a href="#main" className="skip">{getT(site.store.lang).shell.skip}</a>
      {/* 2.104: right after "דלגו לתוכן" — one Tab away on every page; never in the dashboard's editor */}
      {a11yMenuOn(site) && <A11yMenu statement={hrefOf(site, '/policies/accessibility')} />}
      {site.via === 'token' && !site.edit && <PreviewBar site={site} />}
      {site.via === 'password' && <PasswordBar />}
      {offers.length > 0 && <LangSuggest current={site.lang} offers={offers} />}
      <Header site={site} here={at} />
      <main id="main" tabIndex={-1}>{children}</main>
      <Footer site={site} here={at} />
      {cta && <StickyCta to={cta.to} store={site.store.name} text={cta.text} path={cta.path} />}
      {(analytics || pixel) && <CookieConsent ga4={analytics} pixel={pixel} />}
      {site.edit && <EditBridge dashboard={site.edit.origin} />}
    </>
  );
}

export function ComingSoon({ name, logo, password = false, lang = 'he' }: { name: string; logo: string; password?: boolean; lang?: Lang }) {
  const t = getT(lang).shell;
  return (
    <main id="main" className="soon">
      {logo
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={logo} alt={name} className="soon-logo" />
        : <p className="soon-name">{name}</p>}
      <h1>{t.comingSoon}</h1>
      <p className="muted">{t.comingSoonText}</p>
      {password && <UnlockForm />}
    </main>
  );
}
