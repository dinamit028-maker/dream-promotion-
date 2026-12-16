import { BCP47, NATIVE_NAMES, SHORT_NAMES, type Lang } from '@/lib/i18n/langs';
import { langPath } from '@/lib/i18n/paths';
import { getT } from '@/lib/i18n/t';
import type { Site } from '@/lib/site';

/**
 * 2.136: the site's languages — plain links, no script: the same page in each language the store's site has. In a computer's
 * header short codes (עב / EN / ع — each one's full name is what a screen reader says); in the phone's menu and the footer each
 * language by its own name. The page's own language is marked (aria-current). Nothing at all on a single-language site.
 */
export function LangSwitch({ site, here, compact = false, className = '' }: { site: Pick<Site, 'lang' | 'defaultLang' | 'languages'>; here: string; compact?: boolean; className?: string }) {
  if (site.languages.length < 2) return null;
  const t = getT(site.lang).shell.lang;
  return (
    <nav className={`lang-switch${compact ? ' lang-switch--compact' : ''}${className ? ` ${className}` : ''}`} aria-label={t.switcher}>
      <ul role="list">
        {site.languages.map((l: Lang) => (
          <li key={l}>
            <a href={langPath(site, l, here)} hrefLang={BCP47[l]} lang={l} aria-current={l === site.lang ? 'true' : undefined}>
              {compact ? <><span aria-hidden="true">{SHORT_NAMES[l]}</span><span className="sr-only">{NATIVE_NAMES[l]}</span></> : NATIVE_NAMES[l]}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
