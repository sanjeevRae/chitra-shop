-- search_regression.sql — run in Supabase SQL Editor after any search
-- migration. Every row should say PASS. A FAIL means ranking regressed
-- (or the catalogue changed: e.g. first real TV added — update the
-- expectation, do not weaken the ranker).
-- Checks: top-3 contains an expected category, and the #1 result's
-- name does not match the forbidden parts pattern.

with cases(query, expect_categories, forbid_top1) as (values
  ('laptop',        array['Laptop'],                 'screen|display|keyboard|battery|bag|cover|stand'),
  ('lenovo',        array['Laptop'],                 'battery|cover|keyboard|screen'),
  ('lenevo',        array['Laptop'],                 'battery|cover|keyboard|screen'),
  ('gaming laptop', array['Laptop'],                 'keyboard|mouse|bag|stand|cooling'),
  ('phone',         array['Phone'],                  'battery|panel|display|cover|case|charger'),
  ('watch',         array['Watch'],                  'strap|tool|kit'),
  ('smart watch',   array['Watch'],                  'strap'),
  ('camera',        array['Camera'],                 'glass|card|strap|bag|mount'),
  ('keyboard',      array['Computer Accessories'],   'internal'),
  ('printer',       array['Printer & Supplies'],     'cartridge|ink|paper'),
  ('earbuds',       array['Earphone'],               'case|cover'),
  ('headphones',    array['Earphone','Speaker'],     null),
  ('speaker',       array['Speaker'],                'stand|mount'),
  ('router',        array['Networking'],             'backup|ups'),
  ('wifi',          array['Networking'],             null),
  ('mouse',         array['Computer Accessories'],   'pad'),
  ('charger',       array['Charger & Cable'],        null),
  ('power bank',    array['Power Bank'],             'cable'),
  ('drone',         array['Drones'],                 'battery|propeller|bag|case'),
  ('airpods',       array['Earphone'],               'case|cover'),
  ('gaming',        array['Gaming'],                 null),
  ('fan',           array['Home Appliances'],        'cooling'),
  ('laptop screen', array['Laptop'],                 null),  -- parts query: screens SHOULD lead
  ('remote',        array['TV','Home Appliances'],   null),
  ('hoco',          array['Earphone','Speaker','Charger & Cable','Mobile Accessories','Personal Care','Gaming','Networking','Watch','Power Bank'], null),
  ('jbl',           array['Speaker','Earphone'],     null),
  ('xiaomi',        array['Earphone','Power Bank','Networking','Phone','TV','Home Appliances'], 'battery'),
  ('ugreen',        array['Power Bank','Charger & Cable','Computer Accessories','Mobile Accessories'], null)
)
select
  c.query,
  case when ok then 'PASS' else 'FAIL' end as result,
  top1.name as top1_name,
  top1.category as top1_category
from cases c
cross join lateral (
  select name, category from public.search_products(c.query) limit 1
) top1
cross join lateral (
  select
    exists (
      select 1 from (select category from public.search_products(c.query) limit 3) t
      where t.category = any (c.expect_categories)
    )
    and (c.forbid_top1 is null
         or public.search_normalize(top1.name) !~ ('\m(' || c.forbid_top1 || ')\M'))
    as ok
) v
order by result desc, c.query;

-- Data-quality report: parts-named products filed inside device
-- categories. Recategorize these in admin when convenient; ranking
-- already guards against them, this is catalogue hygiene.
select product_id, name, category
from public.product
where coalesce(enabled, true)
  and category in ('Laptop','Camera','TV','Phone','Watch','Tablet Accessories')
  and name_norm ~ '\m(screen|display|glass|battery|strap|mount|cartridge|panel|digitizer|bezel|housing)\M'
order by category, name;

-- Self-asserting gate: raises an exception naming every failed query.
-- Run this file after any search change; silence + the PASS table
-- above means ranking is healthy.
do $$
declare
  failures text;
begin
  with cases(query, expect_categories, forbid_top1) as (values
    ('laptop', array['Laptop'], 'screen|display|keyboard|battery|bag|cover|stand'),
    ('lenovo', array['Laptop'], 'battery|cover|keyboard|screen'),
    ('lenevo', array['Laptop'], 'battery|cover|keyboard|screen'),
    ('phone', array['Phone'], 'battery|panel|display|cover|case|charger'),
    ('watch', array['Watch'], 'strap|tool|kit'),
    ('camera', array['Camera'], 'glass|card|strap|bag|mount'),
    ('keyboard', array['Computer Accessories'], 'internal'),
    ('printer', array['Printer & Supplies'], 'cartridge|ink|paper'),
    ('earbuds', array['Earphone'], 'case|cover'),
    ('speaker', array['Speaker'], 'stand|mount'),
    ('power bank', array['Power Bank'], 'cable'),
    ('drone', array['Drones'], 'battery|propeller|bag|case')
  )
  select string_agg(c.query, ', ')
    into failures
  from cases c
  cross join lateral (select name from public.search_products(c.query) limit 1) top1
  where not exists (
          select 1 from (select category from public.search_products(c.query) limit 3) t
          where t.category = any (c.expect_categories))
     or public.search_normalize(top1.name) ~ ('\m(' || c.forbid_top1 || ')\M');
  if failures is not null then
    raise exception 'Search regression FAILED for: %', failures;
  end if;
  raise notice 'Search regression: all head queries PASS';
end $$;
