-- 0016_search_v3.sql — intent-aware search ranking: real products before
-- parts/accessories, brand and category as first-class signals.
-- Run once in Supabase Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run (idempotent). Run AFTER 0012_search_groq.sql.
-- Rollback: re-run 0012_search_groq.sql (restores the previous function).
--
-- The problem this fixes (measured on production 2026-12-11):
--   * "laptop" returned a power bank + internal keyboards in the top 10 and
--     ZERO actual laptops, because parts named "Laptop Keyboard for Dell..."
--     win the name-prefix tier while real laptops ("Lenovo Slim 3 ...") do
--     not contain the word "laptop" at all.
--   * "lenovo" ranked a NO BRAND laptop battery and a cover above the six
--     real Lenovo laptops (brand='Lenovo', category='Laptop'); brand match
--     was only a tier-4 signal and nothing distinguished "is a Lenovo
--     laptop" from "part for a Lenovo".
--   * "lenevo" (typo) returned only parts in the top 10.
--
-- What changes (same signature, return shape and grants — header
-- autocomplete and /api/shop/products keep working unchanged):
--   1. Two new retrieval sources guarantee candidacy regardless of the
--      per-source caps: exact/typo BRAND match and CATEGORY match.
--   2. Final ordering is ONE unified score instead of (tier, RRF):
--        final = tier_base + 15 * rrf_score + intent boosts - penalties
--      tier_base: 1=100, 2=70, 3=55, 4=45, 5=30, 6=15. Exact full-name
--      matches (tier 1) are always first and exempt from penalties.
--   3. Intent boosts: brand match +45 (single-token brand query +60),
--      category match +40, brand+category together +20 extra,
--      in-stock +8.
--   4. Accessory/parts demotion: -35 when the product name contains a
--      parts word (keyboard, battery, cover, case, charger, ...) that the
--      customer did NOT search for; -25 more for "for ..." / "compatible"
--      naming (combined cap -50). Searching "laptop keyboard" or "battery"
--      never demotes that product type. When the query matches the
--      product's own brand (UGREEN cables, Anker chargers), the accessory
--      penalty is reduced to -10 so accessory brands keep their ranking.
--   5. Typo matching also covers the brand field, so "lenevo" gets the
--      brand boost for real Lenovo products.
--
-- Accessory word list is data-checked against the live catalogue
-- (2026-12-11): 'screen'/'display'/'glass' are deliberately NOT in it —
-- they appear in many complete products (touch-screen air fryers, watch
-- displays). 'internal' IS in it — 121 of 125 uses are internal keyboards.

-- Synonym gaps found in the 2026-12-11 audit ('fridge' returned nothing).
insert into public.search_synonyms (term, alias, strength) values
  ('fridge', 'refrigerator', 1),
  ('refrigerator', 'fridge', 1),
  ('ac', 'air conditioner', 1),
  ('air conditioner', 'ac', 2),
  ('ipad', 'tablet', 1),
  ('tablet', 'ipad', 2)
on conflict (term, alias) do nothing;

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
with qv as (
  select nullif(public.search_normalize(search_query), '') as term,
         public.search_singular(public.search_normalize(search_query)) as sing,
         case
           when length(public.search_normalize(search_query)) <= 4 then 1
           when length(public.search_normalize(search_query)) <= 8 then 2
           else 3
         end as maxd,
         -- singularized query tokens, for accessory-word gating
         coalesce((
           select array_agg(public.search_singular(t))
           from unnest(string_to_array(
             coalesce(public.search_normalize(search_query), ''), ' ')) as t
           where t <> ''
         ), '{}') as qtokens,
         -- last query token is usually the product type ("laptop bag" -> bag,
         -- "lenovo laptop" -> laptop); used for category matching
         (select public.search_singular(t)
          from unnest(string_to_array(
            coalesce(public.search_normalize(search_query), ''), ' '))
            with ordinality as u(t, ord)
          where t <> ''
          order by ord desc
          limit 1) as qlast,
         -- does the query itself ask for a part/accessory?
         exists (
           select 1
           from unnest(string_to_array(
             coalesce(public.search_normalize(search_query), ''), ' ')) t
           where public.search_singular(t) = any (array[
                   'keyboard','battery','cover','case','charger','adapter',
                   'cable','stand','holder','bag','sleeve','protector','skin',
                   'spare','replacement','internal','dock','hub','cooling',
                   'mount','strap','pouch','shell','bumper','tempered',
                   'digitizer','hinge','palmrest','eartip','enclosure',
                   'ssd','hdd','ram','motherboard','heatsink','mousepad',
                   'tool','kit','card','cartridge','panel','clamp'
                 ])
         ) as query_has_accessory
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
-- Intent signals per product, computed once and reused by the new
-- retrieval sources and the final re-ranking. brand_norm/category_norm are
-- derived here (no schema change needed).
intent as (
  select p.product_id as pid,
         -- Brand match: normalized brand equals the whole query or any
         -- query token, or (typo) a brand token is within edit distance.
         (
           p.brand is not null
           and upper(trim(p.brand)) <> 'NO BRAND'
           and (
             public.search_normalize(p.brand) = (select term from qv)
             or public.search_normalize(p.brand) in (select unnest(qtokens) from qv)
             or exists (
               select 1
               from unnest(string_to_array(public.search_normalize(p.brand), ' ')) bt
               cross join unnest((select qtokens from qv)) qt
               where bt = qt
                  or (length(qt) >= 5
                      and length(bt) between length(qt) - 2 and length(qt) + 2
                      and levenshtein_less_equal(bt, qt, 2) <= 2)
             )
           )
         ) as brand_match,
         -- Category match: normalized category contains the query, its
         -- singular form, or a direct synonym (strength 1) as whole words.
         (
           p.category is not null
           and not (
             public.search_normalize(p.category) ~ '\m(accessories|parts|repair)\M'
             and not ((select qtokens from qv) && array['accessory','accessories','part','parts','repair'])
           )
           and (
             (' ' || public.search_normalize(p.category) || ' ')
               like '% ' || (select term from qv) || ' %'
             or (' ' || public.search_normalize(p.category) || ' ')
               like '% ' || (select sing from qv) || ' %'
             or (' ' || public.search_normalize(p.category) || ' ')
               like '% ' || (select qlast from qv) || ' %'
             or exists (
               select 1
               from unnest(string_to_array(
                 public.search_normalize(p.category), ' ')) ct
               where public.search_singular(ct) = (select qlast from qv)
             )
             or exists (
               select 1 from unnest((select a1 from syn)) a
               where (' ' || public.search_normalize(p.category) || ' ')
                     like '% ' || a || ' %'
             )
           )
         ) as category_match,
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
  -- (2c) typo-tolerant name match — best Levenshtein distance per name first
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
  -- (2d) NEW: brand match (exact, token, or typo) — guarantees branded
  --      products are candidates even when parts flood the name sources.
  (select i.pid,
          case when (select query_has_accessory from qv) then 4 else 2 end,
          row_number() over (order by i.pid), 0.9
   from intent i
   where i.brand_match
   order by i.in_stock desc, i.pid
   limit greatest(150, least(coalesce(result_limit, 10), 300)))
  union all
  -- (3) direct synonyms + Groq "direct" aliases (strength 1), name hits first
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
  -- (3b) NEW: category match — guarantees complete products of the asked
  --      type are candidates (e.g. category 'Laptop' for query 'laptop').
  (select i.pid, 3, row_number() over (order by i.pid), 0.8
   from intent i
   where i.category_match
   order by i.in_stock desc, i.pid
   limit greatest(150, least(coalesce(result_limit, 10), 300)))
  union all
  -- (4a) other strong keyword matches: brand / category / sku / search text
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
-- Intent re-ranking: one unified score. Tier becomes a bounded base (not a
-- hard wall) so brand/category signals can lift complete products above
-- parts that merely start with the query word, and the accessory penalty
-- can push parts below them. Exact-name matches stay first, unpenalized.
reranked as (
  select f.pid,
         f.tier,
         f.hits,
         (case f.tier
            when 1 then 100 when 2 then 70 when 3 then 55
            when 4 then 45 when 5 then 30 else 15
          end)
         + 15 * f.score
         + case when i.brand_match
                     and not ((select query_has_accessory from qv)
                              and not acc.accessory_type)
                then case when array_length((select qtokens from qv), 1) = 1
                          then 60 else 45 end
                else 0 end
         + case when i.category_match then 40 else 0 end
         + case when i.brand_match and i.category_match then 20 else 0 end
         + case when i.in_stock then 8 else 0 end
         - case when f.tier > 1 then
             least(
               (case when acc.accessory_named
                     then case when i.brand_match then 10 else 35 end
                     else 0 end)
               + (case when acc.compat_named then 25 else 0 end),
               50)
           else 0 end
         as final_score
  from fused f
  join intent i on i.pid = f.pid
  join public.product p on p.product_id = f.pid
  cross join lateral (
    select
      -- Is this product itself a part/accessory type (any parts word in
      -- the name, asked for or not)? Gates the brand boost above.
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
          and not (public.search_singular(nt) in (select unnest(qtokens) from qv))
      ) as accessory_named,
      -- "for <device>" / "compatible" naming = made FOR another product;
      -- ranks below the standalone product even when the query asks for
      -- that accessory type ("keyboard" -> standalone keyboards above
      -- "Laptop Keyboard for Dell ...").
      (coalesce(p.name_norm, '') ~ '\mfor\M'
       or coalesce(p.name_norm, '') ~ '\mcompatible\M') as compat_named
  ) acc
),
ordered as (
  select pid,
         row_number() over (
           order by (tier = 1) desc, final_score desc, hits desc, pid asc
         ) as r
  from reranked
)
select p.product_id, p.name, p.sku, p.category, p.brand, p.price, p.main_image_url
from ordered o
join public.product p on p.product_id = o.pid
where o.r <= least(greatest(coalesce(result_limit, 10), 1), 400)
order by o.r;
$$;

-- Backwards-compatible 10-row wrapper (Header fallback path).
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

-- Verify in the SQL Editor (expect real laptops first for 'laptop',
-- the six Lenovo laptops first for 'lenovo' and 'lenevo', keyboards first
-- for 'laptop keyboard', batteries first for 'lenovo battery'):
--   select name, brand, category from public.search_products_ranked('laptop', 10, null, null);
--   select name, brand, category from public.search_products_ranked('lenovo', 10, null, null);
--   select name, brand, category from public.search_products_ranked('lenevo', 10, null, null);
--   select name, brand, category from public.search_products_ranked('laptop keyboard', 10, null, null);
--   select name, brand, category from public.search_products_ranked('ugreen', 10, null, null);
