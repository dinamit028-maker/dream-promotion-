import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { SectionView } from '@/components/sections';
import { JsonLd } from '@/components/ui';
import { editSection } from '@/lib/edit';
import { styleClasses } from '@/lib/builder-registry';
import { homeTitle, og, orgJsonLd } from '@/lib/seo';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { publishedOf } from '@/lib/links';
import { shared } from '@/lib/shared-cache';
import { isFullStore } from '@/lib/types';
import { alternatesFor } from '@/lib/i18n/paths';
import { langAttrs } from '@/lib/i18n/langs';

type Props = { params: Promise<{ host: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host));
  if (!site?.live || !isFullStore(site.store)) return {};
  return {
    // the store's SEO title for the home page (migration 7400), else its name; the share picture: og_image_url, else the logo (og)
    title: { absolute: homeTitle(site.store) },
    // 2.136: the home page is in every language of the site (always indexed): its own address, and each language's
    alternates: alternatesFor(site, '/'),
    openGraph: og(site, { url: '/', title: homeTitle(site.store), description: site.store.description }),
  };
}

export default async function Home({ params }: Props) {
  const live = await liveSite((await params).host);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // a section's button to a page shoppers cannot open is not shown (lib/links.ts); the owner's preview shows them all
  const published = live.preview ? null : publishedOf(live.store, await shared.sitemap(live.storeId).catch(() => null));
  const site = { ...live, published };
  const sections = site.theme.sections.filter((s) => !s.hidden);
  return (
    <>
      <JsonLd data={orgJsonLd(site)} nonce={nonce} />
      {sections[0]?.type !== 'hero' && <h1 className="sr-only">{site.store.name}</h1>}
      {sections.map((s, i) => {
        // 2.66: hidden on some screens — a class per device (a phone, a tablet, a computer), from the fixed list
        // 2.68: and its own design — a class per step of a scale, per device (builder-registry.ts, styleClasses)
        const hide = [...(s.hiddenOn ?? []).map((d) => `hide-${d}`), ...styleClasses(s.style, s.responsive)].join(' ') || undefined;
        // 2.136: a section with no translation in the page's language — its words are the store's own: their lang / dir
        if (site.fallback.has(s.id)) {
          const inner = <div className="lang-fallback" {...langAttrs(site.defaultLang)}><SectionView section={s} site={site} first={i === 0} /></div>;
          return site.edit ? <div key={s.id} className={hide} {...editSection(true, s.id, s.type)}>{inner}</div> : <div key={s.id} className={hide}>{inner}</div>;
        }
        return site.edit
          // the visual editor (2.61): each section is one element the owner clicks to edit
          ? <div key={s.id} className={hide} {...editSection(true, s.id, s.type)}><SectionView section={s} site={site} first={i === 0} /></div>
          : hide ? <div key={s.id} className={hide}><SectionView section={s} site={site} first={i === 0} /></div>
          : <SectionView key={s.id} section={s} site={site} first={i === 0} />;
      })}
    </>
  );
}
