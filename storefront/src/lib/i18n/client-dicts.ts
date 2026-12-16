/**
 * 2.134: the `client` part of each dictionary only — what the browser's components (and the pure helpers they share with the
 * server: lib/format.ts, lib/showcase.ts, lib/leads.ts) import. The rest of the dictionaries never reaches the browser.
 */
import { heClient, type ClientDict } from './dict/he.client';
import { enClient } from './dict/en.client';
import { arClient } from './dict/ar.client';
import { langOf, type Lang } from './langs';

const CLIENT: Record<Lang, ClientDict> = { he: heClient, en: enClient, ar: arClient };
export const clientT = (lang: Lang | string | null | undefined): ClientDict => CLIENT[langOf(lang)];
