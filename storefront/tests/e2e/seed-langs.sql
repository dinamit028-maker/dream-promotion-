-- 2.136: a store in three languages for the storefront's browser tests (tests/e2e/storefront.e2e.ts) — run after seed.sql, and
-- only when migration 20261216007900 (stores.languages, the translations) is in the database.
--   langs.test   "Langs" — Hebrew (its own, unprefixed), English (/en) and Arabic (/ar). A product in all three, one in English
--                only, a collection in all three, a page published in English (its Arabic written but not published), the
--                returns policy in English with its own "Updated:" line, a menu with its links' words, the hero in all three,
--                the option names and values through the glossary, two moved addresses (one of /en itself) and a Hebrew one.
insert into auth.users (id, email) values ('dddddddd-0000-4000-8000-0000000000f1', 'owner@langs.test');
insert into public.businesses (id, name, slug) values ('dddddddd-0000-4000-8000-00000000000d', 'Langs', 'langs-e2e');
insert into public.business_members (business_id, user_id, role, access) values
  ('dddddddd-0000-4000-8000-00000000000d', 'dddddddd-0000-4000-8000-0000000000f1', 'owner', 'full');
insert into public.register_settings (user_id, business_id, business_type, vat_rate, dealer_number, company_number, legal_name, street, house_no, city, entity_type) values
  ('dddddddd-0000-4000-8000-0000000000f1', 'dddddddd-0000-4000-8000-00000000000d', 'licensed', 18, '400000004', '', 'שפות', 'הנביאים', '4', 'ירושלים', null);

insert into public.catalog_items (id, user_id, business_id, name, price, kind, track_stock, stock_qty, low_stock, slug, publish_online,
                                  description, tags, online_price, compare_at_price, sku, active, custom_fields, manufacturer, country_of_origin, translations) values
  ('dddddddd-0000-4000-8000-000000000401', 'dddddddd-0000-4000-8000-0000000000f1', 'dddddddd-0000-4000-8000-00000000000d', 'ספל', 40, 'product', false, 0, 0,
   'mug', true, 'ספל קרמיקה לבן.', '{קרמיקה}', null, null, 'MUG', true, '{}', '', '',
   '{"en": {"name": "Mug", "description": "A white ceramic mug.", "seo_title": "Ceramic mug"}, "ar": {"name": "كوب", "description": "كوب سيراميك أبيض."}}'),
  ('dddddddd-0000-4000-8000-000000000402', 'dddddddd-0000-4000-8000-0000000000f1', 'dddddddd-0000-4000-8000-00000000000d', 'צלחת', 30, 'product', false, 0, 0,
   'plate', true, 'צלחת עגולה.', '{קרמיקה}', null, null, '', true, '{}', '', '',
   '{"en": {"name": "Plate", "description": "A round plate."}}');
insert into public.catalog_options (item_id, position, name, choices) values
  ('dddddddd-0000-4000-8000-000000000401', 1, 'צבע', '{לבן,שחור}');
insert into public.catalog_variants (id, item_id, option1, price, online_price, stock_qty, active, position, sku) values
  ('dddddddd-0000-4000-8000-000000000411', 'dddddddd-0000-4000-8000-000000000401', 'לבן', null, null, 5, true, 1, 'MUG-W'),
  ('dddddddd-0000-4000-8000-000000000412', 'dddddddd-0000-4000-8000-000000000401', 'שחור', null, null, 5, true, 2, 'MUG-B');

insert into public.stores (id, user_id, business_id, name, description, phone, whatsapp, email, ga4_id, gsc_code, languages, translations) values
  ('dddddddd-0000-4000-8000-0000000000d1', 'dddddddd-0000-4000-8000-0000000000f1', 'dddddddd-0000-4000-8000-00000000000d', 'כלים',
   'כלי קרמיקה לבית', '02-5550004', '', 'hello@langs.test', '', '', '{en,ar}',
   '{"en": {"name": "Dishes", "description": "Ceramics for the home", "glossary": {"צבע": "Color", "לבן": "White", "שחור": "Black"}},
     "ar": {"name": "أواني", "description": "خزف للبيت", "glossary": {"צבע": "اللون", "לבן": "أبيض", "שחור": "أسود"}}}');
insert into public.store_domains (store_id, domain, is_primary) values ('dddddddd-0000-4000-8000-0000000000d1', 'langs.test', true);
insert into public.store_pages (store_id, kind, policy, slug, title, body, published, translations) values
  ('dddddddd-0000-4000-8000-0000000000d1', 'policy', 'returns', 'returns', 'החזרות', E'עודכן: 1.12.2026\n\nאפשר להחזיר תוך 14 יום.', true,
   '{"en": {"title": "Returns", "body": "Updated: 1 Dec 2026\n\nReturns within 14 days.", "published": true}}'),
  ('dddddddd-0000-4000-8000-0000000000d1', 'policy', 'privacy', 'privacy', 'פרטיות', 'מה נאסף ולמה.', true, '{}'),
  ('dddddddd-0000-4000-8000-0000000000d1', 'policy', 'accessibility', 'accessibility', 'הצהרת נגישות', 'פנו אלינו בכל בעיה של נגישות.', true, '{}'),
  ('dddddddd-0000-4000-8000-0000000000d1', 'page', null, 'about', 'אודות', 'אנחנו עושים כלים.', true,
   '{"en": {"title": "About", "body": "We make dishes.", "published": true}, "ar": {"title": "من نحن", "body": "نصنع الأواني.", "published": false}}');
insert into public.store_menus (store_id, kind, items) values
  ('dddddddd-0000-4000-8000-0000000000d1', 'main',
   '[{"label": "כל הכלים", "href": "/collections/all", "t": {"en": "All dishes", "ar": "كل الأواني"}}, {"label": "קרמיקה", "href": "/collections/ceramics", "t": {"en": "Ceramics", "ar": "خزف"}}, {"label": "אודות", "href": "/pages/about", "t": {"en": "About"}}]');
insert into public.catalog_collections (id, user_id, business_id, title, slug, description, kind, rules, sort, publish_online, position, translations) values
  ('dddddddd-0000-4000-8000-000000000431', 'dddddddd-0000-4000-8000-0000000000f1', 'dddddddd-0000-4000-8000-00000000000d', 'קרמיקה', 'ceramics',
   'כל הקרמיקה.', 'auto', '{"tags": ["קרמיקה"]}', 'price_asc', true, 1,
   '{"en": {"title": "Ceramics", "description": "All the ceramics."}, "ar": {"title": "خزف", "description": "كل الخزف."}}');
insert into public.store_redirects (store_id, from_path, to_path) values
  ('dddddddd-0000-4000-8000-0000000000d1', '/old-mug', '/products/mug'),
  ('dddddddd-0000-4000-8000-0000000000d1', '/en/special', '/en/pages/about'),
  ('dddddddd-0000-4000-8000-0000000000d1', '/כוס', '/products/mug'),
  -- 2.136 review: an address of an old site that had /he/ itself (store_redirects imported) — its move wins over the 308
  ('dddddddd-0000-4000-8000-0000000000d1', '/he/old-about', '/pages/about');
insert into public.store_theme_versions (id, store_id, template, settings) values
  ('dddddddd-0000-4000-8000-000000000441', 'dddddddd-0000-4000-8000-0000000000d1', 'bags',
   '{"announcement": {"enabled": true, "text": "משלוח חינם מעל 200", "href": "/collections/all"},
     "sections": [{"id": "hero", "settings": {"eyebrow": "כלים", "title": "כלים לבית", "subtitle": "קרמיקה בעבודת יד.", "primaryLabel": "לכל הכלים", "secondaryLabel": "שאלה"}},
                  {"id": "about", "hidden": true}, {"id": "steps", "hidden": true}],
     "i18n": {"en": {"announcement": {"text": "Free shipping over 200"},
                     "sections": {"hero": {"eyebrow": "Dishes", "title": "Dishes for the home", "subtitle": "Handmade ceramics.", "primaryLabel": "All dishes", "secondaryLabel": "Ask"},
                                  "collections": {"title": "Kinds of dishes"}, "featured": {"title": "Best sellers", "buttonLabel": "All dishes"},
                                  "contact": {"title": "Talk to us", "text": "Questions? Write to us."}}},
              "ar": {"sections": {"hero": {"eyebrow": "أواني", "title": "أواني للبيت", "subtitle": "خزف مصنوع يدويًا.", "primaryLabel": "كل الأواني", "secondaryLabel": "سؤال"}}}}}');
select public.store_publish_theme('dddddddd-0000-4000-8000-000000000441');

update public.store_domains set status = 'active' where domain = 'langs.test';
update public.stores set status = 'published' where id = 'dddddddd-0000-4000-8000-0000000000d1';
