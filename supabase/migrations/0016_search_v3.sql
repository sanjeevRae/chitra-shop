-- 0016_search_v3.sql — intent-aware search ranking for ALL products:
-- real products before parts/accessories, brand + category as first-class
-- signals, brand detection from product names, model-number matching,
-- Nepali search terms, and faster autocomplete.
-- Run ONCE in Supabase Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run (idempotent). Run AFTER 0012_search_groq.sql.
-- Rollback: re-run 0012_search_groq.sql (restores the previous function
-- exactly). The new table/columns below are then inert; to remove them:
--   drop table if exists public.search_brands;
--   alter table public.product drop column if exists brand_norm;
--   alter table public.product drop column if exists category_norm;
--
-- The problem (measured on production 2026-12-11, 29-query audit):
--   laptop -> power bank + internal keyboards, zero laptops
--   lenovo -> NO BRAND battery/cover above the 6 real Lenovo laptops
--   lenevo -> all parts (typo)
--   phone -> batteries/panels, samsung -> charger/display combos,
--   watch -> strap/tool kit, tv -> mount brackets, camera -> SD card,
--   keyboard -> internal laptop keyboards, tablet -> stand/clamp,
--   xiaomi -> replacement batteries, printer -> cartridge,
--   fridge -> no results.
-- Root causes: tier-first ordering let name-prefix parts ("Laptop
-- Keyboard for Dell...") beat complete products; brand was a weak signal
-- and the brand FIELD is empty for many products (10/11 Samsung-named,
-- 11/11 Dell, 19/52 JBL have brand='NO BRAND'); categories contain
-- accessories (cooling pads in Laptop, straps in Watch, mounts in TV).
--
-- Design (reviewed by ChatGPT Thinking + Gemini, two rounds):
--   * One unified score: tier_base (100/70/55/45/30/15) + 15*RRF
--     + brand/category/model boosts - accessory penalties. Exact
--     full-name and exact SKU matches always first, unpenalized.
--   * Brand evidence, strongest first: verified brand field (+45, or
--     +60 single-token query) > brand at start of product name (+40,
--     via search_brands dictionary; typo-resolved too). Accessory
--     brands (HOCO/UGREEN style) keep their ranking: penalty reduced
--     when the query matches the product's own brand.
--   * Category match +40 (last query token = product type, so
--     "laptop bag" boosts bags, not laptops; accessory/parts
--     categories never count as device matches).
--   * Accessory/parts demotion -35 when the name contains a parts
--     word the customer did not search for (halved when the product
--     is in the asked category, e.g. spec words in a laptop name);
--     -25 for "for <device>"/"compatible" naming; combined cap -50.
--     Searching "laptop keyboard" or "battery" never demotes that type.
--   * Accessory-category penalty -15 (Mobile/Computer/Tablet
--     Accessories, Mobile Repair & Parts) unless the query asks for
--     accessories/parts or that category.
--   * Model/spec tokens (a15, 65w, 20000mah, 15irh10) exact token
--     match +30. Roman Nepali filler "ko" stripped ("mobile ko
--     charger" = "mobile charger").
--   * Speed: brand_norm/category_norm generated columns + indexes;
--     brand typo resolution against the small dictionary instead of
--     per-product Levenshtein. Header autocomplete no longer waits
--     for an embedding call (app change, same commit series).
--
-- Accessory word list is data-checked against the live catalogue:
-- 'screen'/'display'/'glass' are deliberately NOT in it (complete
-- products use them); 'internal' IS (121/125 uses are internal
-- keyboards).

-- ---------------------------------------------------------------------
-- 1. Brand dictionary: canonical aliases for name-brand detection and
--    typo brand resolution. Seeded from distinct brand-field values
--    plus a curated list for brands missing from the field.
-- ---------------------------------------------------------------------
create table if not exists public.search_brands (
  alias_norm    text primary key,
  fuzzy_allowed boolean not null default true
);
alter table public.search_brands enable row level security;
revoke all on table public.search_brands from public, anon, authenticated;

insert into public.search_brands (alias_norm, fuzzy_allowed)
select distinct public.search_normalize(brand),
       length(public.search_normalize(brand)) >= 5
from public.product
where brand is not null
  and upper(trim(brand)) not in ('NO BRAND', 'GENERIC', 'UNKNOWN', '')
  and public.search_normalize(brand) is not null
on conflict (alias_norm) do nothing;

-- Curated brands (missing/rare in the brand field) + ambiguity guards:
-- short/ordinary-word brands match exactly only, never fuzzily
-- ("real" must never resolve to realme; mi/hp/lg/boat exact only).
insert into public.search_brands (alias_norm, fuzzy_allowed) values
  ('samsung', true), ('xiaomi', true), ('sony', true), ('dell', true),
  ('philips', true), ('realme', true), ('redmi', true), ('vivo', true),
  ('oppo', true), ('nokia', true), ('apple', true), ('lenovo', true),
  ('asus', true), ('acer', true), ('huawei', true), ('honor', true),
  ('oneplus', true), ('poco', true), ('infinix', true), ('tecno', true),
  ('panasonic', true), ('toshiba', true), ('logitech', true),
  ('ugreen', true), ('anker', true), ('baseus', true), ('jbl', false),
  ('hp', false), ('lg', false), ('mi', false), ('boat', false),
  ('tcl', false), ('msi', false), ('dji', false)
on conflict (alias_norm) do update set fuzzy_allowed = excluded.fuzzy_allowed;

-- ---------------------------------------------------------------------
-- 2. Normalized brand/category columns (generated, indexed) so the
--    ranking function stops normalizing strings per row per search.
-- ---------------------------------------------------------------------
alter table public.product
  add column if not exists brand_norm text
    generated always as (public.search_normalize(brand)) stored,
  add column if not exists category_norm text
    generated always as (public.search_normalize(category)) stored;
create index if not exists product_brand_norm_idx
  on public.product (brand_norm);
create index if not exists product_category_norm_idx
  on public.product (category_norm);

-- ---------------------------------------------------------------------
-- 3. Synonym gaps (directional; strength 1 direct, 2 related).
--    Whole-term lookup means "ac adapter" never expands via 'ac'.
-- ---------------------------------------------------------------------
insert into public.search_synonyms (term, alias, strength) values
  ('fridge', 'refrigerator', 1), ('refrigerator', 'fridge', 1),
  ('frij', 'fridge', 1),
  ('ac', 'air conditioner', 1), ('air conditioner', 'ac', 2),
  ('ipad', 'tablet', 1), ('tablet', 'ipad', 2),
  ('powerbank', 'power bank', 1), ('power bank', 'powerbank', 2),
  ('pendrive', 'flash drive', 1), ('pendrive', 'pen drive', 1),
  ('pen drive', 'pendrive', 1), ('flash drive', 'pendrive', 2),
  ('geyser', 'water heater', 1), ('gijar', 'geyser', 1),
  ('water heater', 'geyser', 2),
  ('cctv', 'security camera', 2), ('cctv', 'camera', 2),
  ('smartwatch', 'smart watch', 1), ('smart watch', 'smartwatch', 2),
  ('washing machine', 'washer', 2),
  ('hard disk', 'hdd', 1), ('hdd', 'hard disk', 2),
  ('memory card', 'sd card', 2), ('sd card', 'memory card', 2),
  ('pankha', 'fan', 1),
  ('vacuum', 'vacuum cleaner', 1), ('vacuum cleaner', 'vacuum', 2),
  ('induction', 'induction cooker', 2),
  ('mixer', 'mixer grinder', 2), ('mixer', 'blender', 2),
  ('ups', 'inverter', 2), ('inverter', 'ups', 2),
  ('handsfree', 'earphone', 2),
  ('iron', 'steam iron', 2), ('iron', 'dry iron', 2)
on conflict (term, alias) do nothing;

-- ---------------------------------------------------------------------
-- 4. The ranking function (same signature/return shape/grants as 0012).
-- ---------------------------------------------------------------------
create or replace function public.search_products_ranked(
  search_query text,
  result_limit int default 10,
  query_embedding vector(384) default null,
  expansions jsonb default null
)
returns table (
  product_id varchar(100),
  name varchar(255),
  sku varchar(100),
  category varchar(255),
  brand varchar(255),
  price numeric(12,2),
  main_image_url text
)
language sql stable security definer set search_path = public as $$
with raw as (
  -- Strip Roman Nepali possessive filler: "mobile ko charger" -> the
  -- customer means "mobile charger". Whole-token only.
  select nullif(trim(regexp_replace(
           coalesce(public.search_normalize(search_query), ''),
           '\mko\M', ' ', 'g')), '') as term0
),
qv as (
  select nullif(trim(regexp_replace(coalesce(term0, ''), '\s+', ' ', 'g')), '') as term,
         public.search_singular(
           nullif(trim(regexp_replace(coalesce(term0, ''), '\s+', ' ', 'g')), '')) as sing,
         case
           when length(coalesce(term0, '')) <= 4 then 1
           when length(coalesce(term0, '')) <= 8 then 2
           else 3
         end as maxd,
         coalesce((
           select array_agg(public.search_singular(t))
           from unnest(string_to_array(coalesce(term0, ''), ' ')) as t
           where t <> ''
         ), '{}') as qtokens,
         -- last query token is usually the product type ("laptop bag"
         -- -> bag, "lenovo laptop" -> laptop); used for category match
         (select public.search_singular(t)
          from unnest(string_to_array(coalesce(term0, ''), ' '))
            with ordinality as u(t, ord)
          where t <> ''
          order by ord desc
          limit 1) as qlast,
         -- does the query itself ask for a part/accessory?
         exists (
           select 1
           from unnest(string_to_array(coalesce(term0, ''), ' ')) t
           where public.search_singular(t) = any (array[
                   'keyboard','battery','cover','case','charger','adapter',
                   'cable','stand','holder','bag','sleeve','protector','skin',
                   'spare','replacement','internal','dock','hub','cooling',
                   'mount','strap','pouch','shell','bumper','tempered',
                   'digitizer','hinge','palmrest','eartip','enclosure',
                   'ssd','hdd','ram','motherboard','heatsink','mousepad',
                   'tool','kit','card','cartridge','panel','clamp'
                 ])
         ) as query_has_accessory,
         -- model/spec tokens: letters+digits (a15, 65w, 20000mah)
         coalesce((
           select array_agg(t)
           from unnest(string_to_array(coalesce(term0, ''), ' ')) as t
           where length(t) >= 3 and t ~ '[0-9]' and t ~ '[a-z]'
         ), '{}') as model_tokens
  from raw
),
ex as (
  select case when expansions is null or jsonb_typeof(expansions) <> 'object'
              then '{}'::jsonb else expansions end as e
),
terms as (
  select public.search_normalize(u.alias) as alias, u.strength
  from (
    select s.alias, s.strength
    from public.search_synonyms s
    where s.term = coalesce((select term from qv), '')
       or s.term = coalesce((select sing from qv), '')
    union all
    select t.val, 1 from ex, jsonb_array_elements_text(
      case when jsonb_typeof(ex.e -> 'direct') = 'array'
           then ex.e -> 'direct' else '[]'::jsonb end) as t(val)
    union all
    select t.val, 2 from ex, jsonb_array_elements_text(
      case when jsonb_typeof(ex.e -> 'related') = 'array'
           then ex.e -> 'related' else '[]'::jsonb end) as t(val)
    union all
    select t.val, 3 from ex, jsonb_array_elements_text(
      case when jsonb_typeof(ex.e -> 'broader') = 'array'
           then ex.e -> 'broader' else '[]'::jsonb end) as t(val)
  ) u
),
syn as (
  select coalesce(array_agg(alias) filter (where strength = 1), '{}') as a1,
         coalesce(array_agg(alias) filter (where strength = 2), '{}') as a2,
         coalesce(array_agg(alias) filter (where strength = 3), '{}') as a3
  from terms
  where alias is not null
    and length(alias) between 2 and 60
    and alias ~ '[a-z]'
),
tsq as (
  select websearch_to_tsquery('english', coalesce((select term from qv), '')) as query
),
-- Brands the query refers to: exact alias (all alias tokens present in
-- the query) or typo-resolved against the small dictionary.
resolved_brands as (
  select b.alias_norm
  from public.search_brands b, qv
  where qv.term is not null
    and (
      -- every token of the alias appears in the query
      not exists (
        select 1 from unnest(string_to_array(b.alias_norm, ' ')) at
        where at not in (select unnest(qv.qtokens))
      )
      or (
        b.fuzzy_allowed
        and exists (
          select 1 from unnest(qv.qtokens) qt
          where length(qt) >= 5
            and length(b.alias_norm) between length(qt) - 2 and length(qt) + 2
            and levenshtein_less_equal(b.alias_norm, qt, 2) <= 2
        )
      )
    )
),
-- Intent signals per product, computed once, reused by retrieval
-- sources and final re-ranking. Cheap string checks only (generated
-- normalized columns; no per-row Levenshtein).
intent as (
  select p.product_id as pid,
         -- Verified brand field match.
         (
           p.brand_norm is not null
           and p.brand_norm <> 'no brand'
           and (
             p.brand_norm = (select term from qv)
             or p.brand_norm in (select unnest(qtokens) from qv)
             or exists (
               select 1
               from unnest(string_to_array(p.brand_norm, ' ')) bt
               where bt in (select unnest(qtokens) from qv)
             )
           )
         ) as brand_match,
         -- Brand at the START of the product name (dictionary-backed).
         -- Token-1 only: "Case for Samsung..." must not count.
         exists (
           select 1 from resolved_brands rb
           where coalesce(p.name_norm, '') = rb.alias_norm
              or coalesce(p.name_norm, '') like rb.alias_norm || ' %'
         ) as name_brand_match,
         -- Category match: full phrase, singular, last token
         -- (singularized category token), or direct synonym, as whole
         -- words. Accessory/parts categories never count as a device
         -- category match ("Tablet Accessories" is not Tablet).
         (
           p.category_norm is not null
           and not (
             p.category_norm ~ '\m(accessories|parts|repair)\M'
             and not ((select qtokens from qv)
                      && array['accessory','accessories','part','parts','repair'])
           )
           and (
             (' ' || p.category_norm || ' ')
               like '% ' || (select term from qv) || ' %'
             or (' ' || p.category_norm || ' ')
               like '% ' || (select sing from qv) || ' %'
             or exists (
               select 1
               from unnest(string_to_array(p.category_norm, ' ')) ct
               where public.search_singular(ct) = (select qlast from qv)
             )
             or exists (
               select 1 from unnest((select a1 from syn)) a
               where (' ' || p.category_norm || ' ') like '% ' || a || ' %'
             )
           )
         ) as category_match,
         -- Sits in an accessory/parts category.
         coalesce(p.category_norm, '') in (
           'mobile accessories', 'computer accessories',
           'tablet accessories', 'mobile repair parts'
         ) as accessory_category,
         coalesce(p.stock, 0) > 0 as in_stock
  from public.product p
  where p.enabled = true
),
src as (
  -- (1) exact full-name match
  (select p.product_id as pid, 1 as tier, 1 as rnk, 1.0 as w
   from public.product p, qv
   where qv.term is not null and p.enabled = true
     and (p.name_norm = qv.term or p.name_norm = qv.sing)
   limit 150)
  union all
  -- (2a) name prefix
  (select p.product_id, 2, row_number() over (order by length(p.name_norm), p.product_id), 0.9
   from public.product p, qv
   where qv.term is not null and p.enabled = true
     and (p.name_norm like qv.term || '%' or p.name_norm like qv.sing || '%')
     and p.name_norm <> qv.term and p.name_norm <> qv.sing
   limit 150)
  union all
  -- (2b) name contains (token-level strong match)
  (select p.product_id, 2, row_number() over (
             order by strpos(p.name_norm, qv.term), p.product_id), 0.7
   from public.product p, qv
   where qv.term is not null and p.enabled = true
     and (strpos(p.name_norm, qv.term) > 0 or strpos(p.name_norm, qv.sing) > 0)
     and p.name_norm not like qv.term || '%'
     and p.name_norm not like qv.sing || '%'
   limit 150)
  union all
  -- (2c) typo-tolerant name match — best Levenshtein distance first
  (select p.product_id, 2, row_number() over (order by d.dist, p.product_id), 0.5
   from (
     select p2.product_id, min(levenshtein_less_equal(w.word, qv.term, qv.maxd)) as dist
     from public.product p2, qv
     cross join lateral unnest(string_to_array(p2.name_norm, ' ')) as w(word)
     where p2.enabled = true
       and length(qv.term) >= 4
       and strpos(p2.name_norm, qv.term) = 0
       and strpos(p2.name_norm, qv.sing) = 0
       and length(w.word) >= 3
       and length(w.word) between length(qv.term) - qv.maxd and length(qv.term) + qv.maxd
       and levenshtein_less_equal(w.word, qv.term, qv.maxd) <= qv.maxd
     group by p2.product_id
   ) d
   join public.product p on p.product_id = d.product_id
   limit 150)
  union all
  -- (2d) brand match (verified field or name-start dictionary brand) —
  --      guarantees branded products are candidates even when parts
  --      flood the name sources. Weaker tier when the query asks for
  --      a part, so brand candidacy alone cannot outrank the part.
  (select i.pid,
          case when (select query_has_accessory from qv) then 4 else 2 end,
          row_number() over (order by i.in_stock desc, i.pid), 0.9
   from intent i
   where i.brand_match or i.name_brand_match
   order by i.in_stock desc, i.pid
   limit greatest(150, least(coalesce(result_limit, 10), 300)))
  union all
  -- (3) direct synonyms + Groq "direct" aliases (strength 1)
  (select p.product_id, 3, row_number() over (
             order by (exists (select 1 from unnest(syn.a1) a
                               where strpos(p.name_norm, a) > 0)) desc,
                      p.product_id), 1.0
   from public.product p, syn
   where p.enabled = true
     and exists (select 1 from unnest(syn.a1) a
                 where strpos(p.name_norm, a) > 0
                    or p.search_text like '%' || a || '%')
   limit 150)
  union all
  -- (3b) category match — guarantees complete products of the asked
  --      type are candidates (e.g. category 'Laptop' for 'laptop').
  (select i.pid, 3, row_number() over (order by i.in_stock desc, i.pid), 0.8
   from intent i
   where i.category_match
   order by i.in_stock desc, i.pid
   limit greatest(150, least(coalesce(result_limit, 10), 300)))
  union all
  -- (4a) other strong keyword matches: brand / category / sku / text
  (select p.product_id, 4, row_number() over (order by p.product_id), 0.6
   from public.product p, qv
   where qv.term is not null and p.enabled = true
     and (p.brand ilike '%' || qv.term || '%'
       or p.category ilike '%' || qv.term || '%'
       or p.sku ilike '%' || qv.term || '%'
       or p.search_text like '%' || qv.term || '%')
   limit 150)
  union all
  -- (4b) weighted full-text search (name=A, brand/category/tag=B, desc=C)
  (select p.product_id, 4, row_number() over (
             order by ts_rank_cd(p.search_vector, tsq.query) desc, p.product_id), 0.7
   from public.product p, tsq
   where p.enabled = true and p.search_vector @@ tsq.query
   limit 150)
  union all
  -- (5) closely related types: DB strength-2 synonyms + Groq "related"
  (select p.product_id, 5, row_number() over (
             order by (exists (select 1 from unnest(syn.a2) a
                               where strpos(p.name_norm, a) > 0)) desc,
                      p.product_id), 0.8
   from public.product p, syn
   where p.enabled = true
     and exists (select 1 from unnest(syn.a2) a
                 where strpos(p.name_norm, a) > 0
                    or p.search_text like '%' || a || '%')
   limit 150)
  union all
  -- (6a) broader terms: DB strength-3 synonyms + Groq "broader"
  (select p.product_id, 6, row_number() over (
             order by (exists (select 1 from unnest(syn.a3) a
                               where strpos(p.name_norm, a) > 0)) desc,
                      p.product_id), 0.7
   from public.product p, syn
   where p.enabled = true
     and exists (select 1 from unnest(syn.a3) a
                 where strpos(p.name_norm, a) > 0
                    or p.search_text like '%' || a || '%')
   limit 150)
  union all
  -- (6b) semantic tail: MiniLM vector, cosine similarity >= 0.40
  (select p.product_id, 6, row_number() over (order by p.embedding <=> query_embedding), 0.9
   from public.product p
   where query_embedding is not null
     and p.enabled = true
     and p.embedding is not null
     and (p.embedding <=> query_embedding) <= 0.6
   limit 150)
),
fused as (
  select pid,
         min(tier) as tier,
         sum(w / (60.0 + rnk)) as score,
         count(*)::int as hits
  from src
  group by pid
),
-- Intent re-ranking: one unified score. Tier is a bounded base (not a
-- hard wall) so brand/category signals lift complete products above
-- parts that merely start with the query word.
reranked as (
  select f.pid,
         f.tier,
         f.hits,
         (public.search_normalize(p.sku) = (select term from qv)) as sku_match,
         (case f.tier
            when 1 then 100 when 2 then 70 when 3 then 55
            when 4 then 45 when 5 then 30 else 15
          end)
         + 15 * f.score
         -- verified brand field (gated: on part queries, complete
         -- products get no brand boost, so "lenovo battery" keeps
         -- batteries first; the part itself keeps its boost)
         + case when i.brand_match
                     and not ((select query_has_accessory from qv)
                              and not acc.accessory_type)
                then case when array_length((select qtokens from qv), 1) = 1
                          then 60 else 45 end
                else 0 end
         -- brand at start of name (dictionary), slightly weaker
         + case when not i.brand_match and i.name_brand_match
                     and not ((select query_has_accessory from qv)
                              and not acc.accessory_type)
                then 40 else 0 end
         + case when i.category_match then 40 else 0 end
         + case when (i.brand_match or i.name_brand_match)
                     and i.category_match then 20 else 0 end
         -- exact model/spec token in the name (a15, 65w, 20000mah)
         + case when exists (
                  select 1
                  from unnest((select model_tokens from qv)) mt
                  where (' ' || coalesce(p.name_norm, '') || ' ')
                        like '% ' || mt || ' %'
                ) then 30 else 0 end
         + case when i.in_stock then 8 else 0 end
         - case when f.tier > 1 then
             least(
               (case when acc.accessory_named
                     then (case when i.brand_match or i.name_brand_match
                                then 10 else 35 end)
                          * (case when i.category_match then 0.5 else 1 end)
                     else 0 end)
               + (case when acc.compat_named then 25 else 0 end),
               50)
             -- accessory/parts category, unless the query asks for
             -- accessories/parts or that category itself
             + (case when i.accessory_category
                          and not (select query_has_accessory from qv)
                          and not ((select qtokens from qv) && array[
                                'accessory','accessories','part','parts',
                                'repair','mobile','computer','tablet'])
                     then 15 else 0 end)
           else 0 end
         as final_score
  from fused f
  join intent i on i.pid = f.pid
  join public.product p on p.product_id = f.pid
  cross join lateral (
    select
      -- Is this product itself a part/accessory type (any parts word
      -- in the name, asked for or not)? Gates the brand boost above.
      exists (
        select 1
        from unnest(string_to_array(coalesce(p.name_norm, ''), ' ')) nt
        where public.search_singular(nt) = any (array[
                'keyboard','battery','cover','case','charger','adapter',
                'cable','stand','holder','bag','sleeve','protector','skin',
                'spare','replacement','internal','dock','hub','cooling',
                'mount','strap','pouch','shell','bumper','tempered',
                'digitizer','hinge','palmrest','eartip','enclosure',
                'ssd','hdd','ram','motherboard','heatsink','mousepad',
                'tool','kit','card','cartridge','panel','clamp'
              ])
      ) as accessory_type,
      -- Accessory/parts naming: a parts word appears as a whole token
      -- (singularized) in the name and was NOT part of the query.
      exists (
        select 1
        from unnest(string_to_array(coalesce(p.name_norm, ''), ' ')) nt
        where public.search_singular(nt) = any (array[
                'keyboard','battery','cover','case','charger','adapter',
                'cable','stand','holder','bag','sleeve','protector','skin',
                'spare','replacement','internal','dock','hub','cooling',
                'mount','strap','pouch','shell','bumper','tempered',
                'digitizer','hinge','palmrest','eartip','enclosure',
                'ssd','hdd','ram','motherboard','heatsink','mousepad',
                'tool','kit','card','cartridge','panel','clamp'
              ])
          and not (public.search_singular(nt)
                   in (select unnest(qtokens) from qv))
      ) as accessory_named,
      -- "for <device>" / "compatible" naming = made FOR another
      -- product; ranks below the standalone product even when the
      -- query asks for that accessory type.
      (coalesce(p.name_norm, '') ~ '\mfor\M'
       or coalesce(p.name_norm, '') ~ '\mcompatible\M') as compat_named
  ) acc
),
ordered as (
  select pid,
         row_number() over (
           order by (tier = 1) desc, sku_match desc,
                    final_score desc, hits desc, pid asc
         ) as r
  from reranked
)
select p.product_id, p.name, p.sku, p.category, p.brand, p.price, p.main_image_url
from ordered o
join public.product p on p.product_id = o.pid
where o.r <= least(greatest(coalesce(result_limit, 10), 1), 400)
order by o.r;
$$;

-- Backwards-compatible 10-row wrapper (header autocomplete path).
create or replace function public.search_products(search_query text)
returns table (
  product_id varchar(100),
  name varchar(255),
  sku varchar(100),
  category varchar(255),
  brand varchar(255),
  price numeric(12,2),
  main_image_url text
)
language sql stable security definer set search_path = public as $$
  select * from public.search_products_ranked(search_query, 10, null, null);
$$;

grant execute on function public.search_products_ranked(text, int, vector(384), jsonb) to anon, authenticated;
grant execute on function public.search_products(text) to anon, authenticated;

notify pgrst, 'reload schema';

-- Verify in the SQL Editor (real products first; parts first only when
-- asked for):
--   select name, brand, category from public.search_products_ranked('laptop', 10, null, null);
--   select name, brand, category from public.search_products_ranked('lenovo', 10, null, null);
--   select name, brand, category from public.search_products_ranked('lenevo', 10, null, null);
--   select name, brand, category from public.search_products_ranked('samsung', 10, null, null);
--   select name, brand, category from public.search_products_ranked('phone', 10, null, null);
--   select name, brand, category from public.search_products_ranked('laptop keyboard', 10, null, null);
--   select name, brand, category from public.search_products_ranked('mobile ko charger', 10, null, null);
--   select count(*) from public.search_brands;
