import type { ReactNode } from 'react';
import { noStickyCta, safeHref, STICKY_CTA_TEXT } from '@/lib/theme';
import { legalNumberLabel, storeWhatsapp, whatsappHref, type WhatsappTo } from '@/lib/format';
import type { Site } from '@/lib/site';
import type { Link, PolicyKind, Store } from '@/lib/types';
import { CartBadge } from './CartBadge';
import { UnlockForm } from './UnlockForm';
import { CookieConsent, CookieSettings } from './CookieConsent';
import { EditBridge } from './EditBridge';
import { A11yMenu } from './A11yMenu';
import { StickyCta } from './StickyCta';
import { HeaderStick } from './HeaderStick';
import { editLink } from '@/lib/edit';
import { dirOf } from '@/lib/content';
import { hoursRows, type Business } from '@/lib/business';

/**
 * 2.133: the opening hours the business set (settings.business.hours) — days in Hebrew, Sunday first, each time one
 * left-to-right run. Nothing at all when there are none (the footer and the contact section exactly as before).
 */
export function OpeningHours({ business, id, className }: { business: Business | null; id: string; className?: string }) {
  const rows = hoursRows(business);
  if (!rows.length) return null;
  return (
    <div className={className ? `opening-hours ${className}` : 'opening-hours'}>
      <h3 id={id} className="hours-title">שעות פתיחה</h3>
      <dl className="hours-list">
        {rows.map((r, i) => <div key={i} className="hours-row"><dt>{r.days}</dt><dd><bdi dir="ltr">{r.time}</bdi></dd></div>)}
      </dl>
    </div>
  );
}

export const POLICY_TITLE: Record<PolicyKind, string> = {
  returns: 'ביטולים והחזרות', privacy: 'מדיניות פרטיות', accessibility: 'הצהרת נגישות', terms: 'תנאי שימוש', shipping: 'משלוחים',
};

/** a menu link → a safe address ("whatsapp" → the store's WhatsApp); a link that does not fit is dropped */
export function resolveHref(href: string, store: Store): string | null {
  const h = safeHref(href);
  if (h === 'whatsapp') return whatsappHref(storeWhatsapp(store), `היי, הגעתי מהאתר של ${store.name}`);
  return h;
}
const external = (href: string) => /^https:\/\//.test(href);

/** the main menu: the business's, else "all the bags" + the collections */
function mainLinks(store: Store): Link[] {
  if (store.menus.main.length) return store.menus.main;
  return [{ label: 'כל המוצרים', href: '/collections/all' }, ...store.collections.slice(0, 4).map((c) => ({ label: c.title, href: `/collections/${c.slug}` })),
    { label: 'צרו קשר', href: '#contact' }];
}

function NavLink({ link, store }: { link: Link; store: Store }) {
  const href = resolveHref(link.href, store);
  if (!href) return null;
  return <li><a href={href} {...(external(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{link.label}</a></li>;
}

export function Header({ site }: { site: Site & { store: Store } }) {
  const { store, theme } = site;
  const links = mainLinks(store);
  const ann = theme?.announcement;
  const annHref = ann?.href ? resolveHref(ann.href, store) : null;
  const e = Boolean(site.edit);
  return (
    <>
      {ann?.enabled && ann.text && (
        <div className="announce" role="region" aria-label="הודעה" {...editLink(e, 'announcement')}>{annHref ? <a href={annHref}>{ann.text}</a> : ann.text}</div>
      )}
      {/* 2.133: see-through over the home page's full-image hero at the top, stuck to the top with a surface once scrolled */}
      {theme?.chrome.header === 'transparent-overlay' && <HeaderStick />}
      <header className="site-header" {...editLink(e, 'menus:main')}>
        <div className="wrap header-row">
          <details className="menu">
            <summary aria-label="פתיחת התפריט"><span className="burger" aria-hidden="true" /></summary>
            <nav aria-label="תפריט ראשי" className="menu-panel">
              <ul role="list">{links.map((l, i) => <NavLink key={i} link={l} store={store} />)}</ul>
            </nav>
          </details>
          <a href="/" className="brand" {...editLink(e, 'settings')} aria-label={`${store.name} — דף הבית`}>
            {store.logo_url
              // eslint-disable-next-line @next/next/no-img-element
              // 2.133: the attributes give its shape only; CSS (.brand-logo: height auto, max-height 44px) keeps a small logo its own size
              ? <img src={store.logo_url} alt={store.name} className="brand-logo" width={176} height={44} />
              : <span className="brand-name">{store.name}</span>}
          </a>
          <nav aria-label="תפריט ראשי" className="nav-wide">
            <ul role="list">{links.map((l, i) => <NavLink key={i} link={l} store={store} />)}</ul>
          </nav>
          {/* 2.63, the header "search-heavy": a search field in the header itself (a plain form to the store's own search page) */}
          {theme?.chrome.header === 'search-heavy' && (
            <form action="/search" role="search" className="header-search">
              <label htmlFor="header-q" className="sr-only">חיפוש באתר</label>
              <input id="header-q" name="q" type="search" placeholder="מה מחפשים?" enterKeyHint="search" />
              <button type="submit" className="btn btn-primary">חיפוש</button>
            </form>
          )}
          {/* the search and the cart together (2.63: a header variant places them as one; the classic header ignores the box) */}
          <div className="header-tools">
            <a href="/search" className="icon-link" aria-label="חיפוש">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </a>
            {store.can_buy && <CartBadge />}
          </div>
        </div>
      </header>
    </>
  );
}

export function Footer({ site }: { site: Site & { store: Store } }) {
  const { store } = site;
  const e = Boolean(site.edit);
  const wa = whatsappHref(storeWhatsapp(store), `היי, הגעתי מהאתר של ${store.name}`);
  const year = new Date().getFullYear();
  const footerLinks = store.menus.footer.length ? store.menus.footer : store.collections.slice(0, 6).map((c) => ({ label: c.title, href: `/collections/${c.slug}` }));
  return (
    <footer className="site-footer">
      <div className="wrap footer-grid">
        <section aria-labelledby="f-store" {...editLink(e, 'settings')}>
          <h2 id="f-store" className="footer-title">{store.name}</h2>
          {store.description && <p className="muted">{store.description}</p>}
        </section>
        {footerLinks.length > 0 && (
          <nav aria-labelledby="f-shop" {...editLink(e, 'menus:footer')}>
            <h2 id="f-shop" className="footer-title">חנות</h2>
            <ul role="list">{footerLinks.map((l, i) => <NavLink key={i} link={l} store={store} />)}</ul>
          </nav>
        )}
        {/* 2.104: always — "נגישות" is on every site (the business's statement, else the automatic one) */}
        <nav aria-labelledby="f-info">
          <h2 id="f-info" className="footer-title">מידע</h2>
          <ul role="list">
            {store.policies.filter((p) => p.policy !== 'accessibility').map((p) => <li key={p.policy} {...editLink(e, `page:policy:${p.policy}`)}><a href={`/policies/${p.policy}`}>{p.title || POLICY_TITLE[p.policy]}</a></li>)}
            <li {...editLink(e, 'page:policy:accessibility')}><a href="/policies/accessibility">נגישות</a></li>
            {store.can_buy && <li><a href="/cancel">ביטול עסקה</a></li>}
            {store.ga4_id && !site.preview && <li><CookieSettings /></li>}
          </ul>
        </nav>
        <section aria-labelledby="f-contact" id="contact-details" {...editLink(e, 'settings')}>
          <h2 id="f-contact" className="footer-title">יצירת קשר</h2>
          <ul role="list" className="contact-list">
            {store.contact.phone && <li><a href={`tel:${store.contact.phone.replace(/[^\d+]/g, '')}`}><bdi dir={dirOf(store.contact.phone)}>{store.contact.phone}</bdi></a></li>}
            {wa && <li><a href={wa} target="_blank" rel="noopener noreferrer">וואטסאפ</a></li>}
            {store.contact.email && <li><a href={`mailto:${store.contact.email}`}><bdi>{store.contact.email}</bdi></a></li>}
            {store.contact.address && <li><bdi dir={dirOf(store.contact.address)}>{store.contact.address}</bdi></li>}
            {site.theme?.business?.mapUrl && <li><a href={site.theme.business.mapUrl} target="_blank" rel="noopener noreferrer">מפה והגעה</a></li>}
          </ul>
          <OpeningHours business={site.theme?.business ?? null} id="f-hours" />
        </section>
      </div>
      <div className="wrap legal" {...editLink(e, 'settings')}>
        {/* 2.126.1: each value its own direction run (<bdi>), so "221 Rutgers St, …" keeps its order in a Hebrew page */}
        <p>
          {store.legal.name && <bdi dir={dirOf(store.legal.name)}>{store.legal.name}</bdi>}
          {store.legal.number && <> · {legalNumberLabel(store.legal.number_kind)} <bdi dir="ltr">{store.legal.number}</bdi></>}
          {store.legal.address && <> · <bdi dir={dirOf(store.legal.address)}>{store.legal.address}</bdi></>}
        </p>
        <p>© {year} {store.name}</p>
      </div>
    </footer>
  );
}

/** a draft seen through a preview token: the owner always knows the shoppers do not see this yet */
function PreviewBar({ site }: { site: Site }) {
  const k = site.kitPreview;
  if (k) {
    // a kit's preview (2.64): nothing was saved — the owner switches between its two modes, or goes back to the store's draft
    return (
      <div className="preview-bar" role="status">
        <strong>תצוגה מקדימה של ערכת &quot;{k.name}&quot;</strong> — {k.mode === 'design' ? 'התוכן שלכם בעיצוב של הערכה' : 'הערכה המלאה, עם הטקסטים שלה'}. שום דבר לא נשמר.
        {' '}{k.mode === 'design'
          ? <a href={`?kit=${k.kit}&kitmode=full`}>לראות את הערכה המלאה</a>
          : <a href={`?kit=${k.kit}&kitmode=design`}>לראות עם התוכן שלכם</a>}
        {' · '}<a href="/?kit=off">חזרה לטיוטה שלכם</a>
      </div>
    );
  }
  return (
    <div className="preview-bar" role="status">
      <strong>תצוגה מקדימה</strong> — {site.store.status === 'published' ? 'כך ייראה האתר אחרי הפרסום. הלקוחות רואים עדיין את הגרסה שפורסמה.' : 'החנות עוד לא באוויר. רק מי שקיבל את הקישור רואה את זה.'}
      {' '}<a href="/?preview=off">יציאה</a>
    </div>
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
  return { to, text: site.theme.ctaText || STICKY_CTA_TEXT, path };
}

export function StoreChrome({ site, children, path = '/' }: { site: Site & { store: Store }; children: ReactNode; path?: string }) {
  const cta = stickyCtaOf(site, path);
  const analytics = site.via === 'public' && !site.locked && !site.platform && site.store.status === 'published' ? site.store.ga4_id : '';
  return (
    <>
      <a href="#main" className="skip">דלגו לתוכן</a>
      {/* 2.104: right after "דלגו לתוכן" — one Tab away on every page; never in the dashboard's editor */}
      {a11yMenuOn(site) && <A11yMenu statement="/policies/accessibility" />}
      {site.via === 'token' && !site.edit && <PreviewBar site={site} />}
      {site.via === 'password' && <p className="preview-bar" role="status"><strong>האתר עוד לא פתוח לכולם</strong> — נכנסתם עם סיסמה.</p>}
      <Header site={site} />
      <main id="main" tabIndex={-1}>{children}</main>
      <Footer site={site} />
      {cta && <StickyCta to={cta.to} store={site.store.name} text={cta.text} path={cta.path} />}
      {analytics && <CookieConsent ga4={analytics} />}
      {site.edit && <EditBridge dashboard={site.edit.origin} />}
    </>
  );
}

export function ComingSoon({ name, logo, password = false }: { name: string; logo: string; password?: boolean }) {
  return (
    <main id="main" className="soon">
      {logo
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={logo} alt={name} className="soon-logo" />
        : <p className="soon-name">{name}</p>}
      <h1>בקרוב</h1>
      <p className="muted">האתר בהכנה. נשמח לראות אתכם כאן ממש בקרוב.</p>
      {password && <UnlockForm />}
    </main>
  );
}
