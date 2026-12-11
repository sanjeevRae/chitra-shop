-- 0018_search_final.sql — THE one search file to run (supersedes 0017,
-- which was never run; includes it). Run ONCE in Supabase SQL Editor
-- after 0016. Safe to re-run. Rollback: re-run 0016_search_v3.sql.
--
-- Why: after 0016, lenovo/lenevo/phone/watch/keyboard/printer were
-- fixed live, but 'laptop' still showed laptop SCREENS first (15
-- screens filed under category 'Laptop'). Owner asked for a fix for
-- ALL products that prevents this class of problem in future.
--
-- Structural rules added here:
-- 1. Screen/display/glass PARTS detection (device context required,
--    complete-device categories exempt, full-strength penalty).
-- 2. Misfiled-parts guard: accessory/parts-named products never get
--    the device-category boost (+40) or brand+category combo (+20),
--    whatever category they were filed under. Applies to every
--    current and future product automatically.
-- 3. Parts vocabulary extended: bezel, housing, flex, earpiece,
--    vibrator, smps, remote.
-- 4. Monitor-headphone disambiguation.
-- Regression suite: supabase/queries/search_regression.sql — run it
-- after this file and after any future search change.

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
                   'tool','kit','card','cartridge','panel','clamp','smps','remote'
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
         -- Misfiled-parts guard: a part/accessory-named product never
         -- receives the device-category boost, whatever category it
         -- was filed under (laptop screens in 'Laptop', 2026-12-11).
         -- When the query asks for the part, the word is in the query
         -- and accessory_named is false, so legit boosts survive.
         + case when i.category_match
                     and not acc.accessory_named
                     and not acc.parts_named then 40 else 0 end
         + case when (i.brand_match or i.name_brand_match)
                     and i.category_match
                     and not acc.accessory_named
                     and not acc.parts_named then 20 else 0 end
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
               + (case when acc.parts_named or acc.type_mismatch
                       then (case when i.brand_match or i.name_brand_match
                                  then 10 else 35 end)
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
                'tool','kit','card','cartridge','panel','clamp','smps','remote'
              ])
      ) as accessory_type,
      -- Accessory/parts naming: a parts word appears as a whole token
      -- (singularized) in the name and was NOT part of the query.
      exists (
        select 1
        from unnest(string_to_array(coalesce(p.name_norm, ''), ' '))
             with ordinality as t(nt, pos)
        where public.search_singular(t.nt) = any (array[
                'keyboard','battery','cover','case','charger','adapter',
                'cable','stand','holder','bag','sleeve','protector','skin',
                'spare','replacement','internal','dock','hub','cooling',
                'mount','strap','pouch','shell','bumper','tempered',
                'digitizer','hinge','palmrest','eartip','enclosure',
                'ssd','hdd','ram','motherboard','heatsink','mousepad',
                'tool','kit','card','cartridge','panel','clamp','smps','remote'
              ])
          and not (public.search_singular(t.nt)
                   in (select unnest(qtokens) from qv))
          -- Bundle protection: 'Smart Watch with Replacement Strap',
          -- 'Laptop with Carrying Case' are complete products. An
          -- accessory word that only appears after 'with' (and not in
          -- the first three tokens) does not make it an accessory.
          and not (
            coalesce(p.name_norm, '') ~ '\mwith\M'
            and t.pos > 3
            and t.pos > coalesce(
                  (select min(w.pos)
                   from unnest(string_to_array(coalesce(p.name_norm, ''), ' '))
                        with ordinality as w(tok, pos)
                   where w.tok = 'with'), 0)
          )
      ) as accessory_named,
      -- Screen/display/glass PARTS: only when the name also carries a
      -- device/part context (laptop screen, iPhone camera glass, LCD
      -- replacement...). Complete products that merely feature a
      -- screen/display (smart watches, air fryers, power banks) are
      -- not demoted. Found live 2026-12-11: laptop screens filed
      -- under category 'Laptop' outranked actual laptops. Penalized
      -- at full strength (no category-match halving): a part misfiled
      -- inside the device category is exactly the failure case.
      (
        -- Complete-device categories are exempt: a phone/watch/clock
        -- advertising its screen size is not a part (full-catalogue
        -- preview 2026-12-11: 71 matches, false positives were exactly
        -- these). Parts misfiled in Laptop/Camera/TV stay penalized.
        coalesce(p.category, '') in (
          'Laptop','Camera','TV','Computer Accessories',
          'Computer Components','Mobile Accessories',
          'Mobile Repair & Parts','Tablet Accessories','Charger & Cable')
        and not ((select qtokens from qv) && array['screen','display','glass','screens','displays'])
        and (
          (coalesce(p.name_norm, '') ~ '\mscreens?\M'
           and coalesce(p.name_norm, '') ~ '\m(laptop|phone|mobile|iphone|tablet|ipad|macbook|notebook|assembly|replacement|lcd|led|panel)\M')
          or (coalesce(p.name_norm, '') ~ '\mdisplays?\M'
              and coalesce(p.name_norm, '') ~ '\m(laptop|phone|mobile|iphone|tablet|ipad|macbook|notebook|assembly|replacement)\M')
          or (coalesce(p.name_norm, '') ~ '\mglass\M'
              and coalesce(p.name_norm, '') ~ '\m(iphone|phone|mobile|camera|lens)\M')
        )
      )
      -- Contextual parts words (never standalone: Lenovo Flex is a
      -- laptop, Bluetooth earpiece is a complete product).
      or (
        coalesce(p.name_norm, '') ~ '\m(flex (cable|ribbon|connector)|housing|earpiece|vibrator)\M'
        and coalesce(p.name_norm, '') ~ '\m(replacement|repair|spare|phone|mobile|laptop|iphone|assembly|motor)\M'
        and not ((select qtokens from qv) && array['flex','housing','earpiece','vibrator'])
      ) as parts_named,
      -- Product-type mismatch, kept separate from parts: 'Monitor' is
      -- also a headphone model name (Marshall Monitor). On a monitor
      -- query, audio gear named Monitor is not a monitor.
      (
        (select qtokens from qv) && array['monitor','monitors']
        and coalesce(p.name_norm, '') ~ '\m(headphones?|earphones?|headset|earbuds?)\M'
      ) as type_mismatch,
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
