import type { ComponentType } from 'react';
import {
  House, PencilSimpleLine, FilmSlate, SquaresFour, CalendarBlank, Images, Compass, Megaphone,
  UsersThree, Target, ChartLineUp, PlugsConnected, GearSix, ShieldCheck, CalendarCheck, IdentificationBadge, CashRegister, Wallet, Storefront, ClipboardText,
  Package, EnvelopeSimple,
} from '@/components/ui/Icon';

/**
 * The app's own menu (AppShell): every screen of Dream outside the modules that open as apps of their own. Pure — the search in
 * the menu and the favorites read the same list (menu-search.ts), so a screen added here is found and can be starred.
 */
export type NavItem = { href: string; label: string; Icon: ComponentType<any> };

export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'בית', Icon: House },
  { href: '/create', label: 'יצירה', Icon: PencilSimpleLine },
  { href: '/reels', label: 'אולפן רילס', Icon: FilmSlate },
  { href: '/content', label: 'תוכן', Icon: SquaresFour },
  { href: '/calendar', label: 'יומן', Icon: CalendarBlank },
  { href: '/media', label: 'מדיה', Icon: Images },
  { href: '/strategy', label: 'אסטרטגיה', Icon: Compass },
  { href: '/ads', label: 'קמפיינים', Icon: Megaphone },
  { href: '/leads', label: 'לקוחות', Icon: UsersThree },
  // after "לקוחות" (2.150): a calendar member's phone bar keeps "לקוחות" next to the + (NAV_MAIN.slice(0, 1))
  { href: '/leads/inbox', label: 'לידים', Icon: Target },
  { href: '/appointments', label: 'תורים', Icon: CalendarCheck },
  { href: '/declarations', label: 'הצהרות בריאות', Icon: ClipboardText },
  { href: '/register', label: 'קופה', Icon: CashRegister },
  { href: '/finance', label: 'כספים', Icon: Wallet },
  { href: '/store/products', label: 'חנות', Icon: Storefront },
  { href: '/attendance', label: 'נוכחות', Icon: IdentificationBadge },
  { href: '/analytics', label: 'ביצועים', Icon: ChartLineUp },
];
export const NAV_BOTTOM_ALL: NavItem[] = [
  { href: '/integrations', label: 'חיבורים', Icon: PlugsConnected },
  { href: '/settings', label: 'הגדרות', Icon: GearSix },
];
/** internal screen, only for ADMIN_EMAILS (the server checks again) */
export const NAV_ADMIN: NavItem = { href: '/admin', label: 'ניהול', Icon: ShieldCheck };
/** stock by location (T12ב) — in the menu only with more than one active location; with one, the register opens its counts */
export const NAV_STOCK: NavItem = { href: '/stock', label: 'מלאי', Icon: Package };
/** the menu: "מלאי" right after "קופה" when the business works in more than one location */
export const withStock = (multi: boolean) => (multi ? NAV.flatMap((n) => (n.href === '/register' ? [n, NAV_STOCK] : [n])) : NAV);
/**
 * 2.161.0 — "חשבוניות מהמייל": an archive of its own (not the money's area and not the register — Aviv, 26.12.2026), in the menu
 * only once migration 20261228009600 is in the database and the server says the person has a part in it (mail_invoice_role)
 */
export const NAV_MAIL: NavItem = { href: '/invoices', label: 'חשבוניות מהמייל', Icon: EnvelopeSimple };
/** the menu: "חשבוניות מהמייל" right after "הצהרות בריאות" when shown */
export const withMail = (list: NavItem[], mail: boolean) => (mail ? list.flatMap((n) => (n.href === '/declarations' ? [n, NAV_MAIL] : [n])) : list);
