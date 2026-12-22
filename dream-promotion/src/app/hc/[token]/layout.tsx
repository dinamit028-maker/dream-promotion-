import type { Metadata } from 'next';

// 2.147 — a customer's copy of a signed health declaration: not for search engines, nothing about the platform
export const metadata: Metadata = { title: 'העתק הצהרת בריאות', description: '', robots: { index: false, follow: false, nocache: true } };

export default function DeclarationCopyLayout({ children }: { children: React.ReactNode }) {
  return children;
}
