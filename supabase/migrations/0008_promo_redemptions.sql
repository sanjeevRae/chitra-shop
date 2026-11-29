-- 0008: Promo redemption ledger + promo_code limit columns.
--
-- OPTIONAL but recommended. The app works without it (redemptions are
-- counted from cms_items log rows with application-level checks), but
-- running this migration makes both usage limits DATABASE-guaranteed:
--   * once per account  -> UNIQUE (promo_code_id, customer_id)
--   * maximum total uses -> claim_promo_redemption() locks the promo
--     row, re-counts and inserts in one transaction, so simultaneous
--     checkouts cannot overshoot the cap.
-- It also adds min_order_amount / max_uses columns (backfilled from the
-- `type` string segments the app writes) for reporting and constraints,
-- and copies any cms_items redemption history into the new table.
-- Safe to run once in the Supabase SQL editor.

-- 1. Limit columns on promo_code -------------------------------------------
alter table public.promo_code
  add column if not exists min_order_amount numeric(12,2),
  add column if not exists max_uses integer;

alter table public.promo_code
  drop constraint if exists promo_code_min_order_positive;
alter table public.promo_code
  add constraint promo_code_min_order_positive
  check (min_order_amount is null or min_order_amount > 0);

alter table public.promo_code
  drop constraint if exists promo_code_max_uses_valid;
alter table public.promo_code
  add constraint promo_code_max_uses_valid
  check (max_uses is null or max_uses between 1 and 1000000);

update public.promo_code
set min_order_amount = (substring(type from '\|min:([0-9]+(?:\.[0-9]+)?)'))::numeric
where type ~ '\|min:[0-9]' and min_order_amount is null;

update public.promo_code
set max_uses = (substring(type from '\|max:([0-9]+)'))::integer
where type ~ '\|max:[0-9]' and max_uses is null;

-- 2. The redemption ledger ---------------------------------------------------
create table if not exists public.promo_redemptions (
  id bigint generated always as identity primary key,
  promo_code_id bigint not null references public.promo_code(id) on delete restrict,
  order_id text not null,
  customer_id text not null,
  code_snapshot text not null,
  discount_amount numeric(12,2) not null check (discount_amount >= 0),
  eligible_subtotal numeric(12,2) not null check (eligible_subtotal >= 0),
  redeemed_at timestamptz not null default now(),
  constraint promo_redemptions_promo_customer_unique unique (promo_code_id, customer_id),
  constraint promo_redemptions_order_unique unique (order_id)
);

create index if not exists idx_promo_redemptions_promo
  on public.promo_redemptions (promo_code_id, redeemed_at);

-- Service-role only (the app never reads this table with the anon key).
alter table public.promo_redemptions enable row level security;

-- 3. Carry over any pre-migration redemption history -------------------------
insert into public.promo_redemptions
  (promo_code_id, order_id, customer_id, code_snapshot, discount_amount, eligible_subtotal, redeemed_at)
select pc.id,
       ci.item_id,
       ci.data ->> 'customerId',
       ci.data ->> 'code',
       coalesce((ci.data ->> 'discount')::numeric, 0),
       coalesce((ci.data ->> 'eligibleSubtotal')::numeric, 0),
       coalesce((ci.data ->> 'appliedAt')::timestamptz, ci.updated_at, now())
from public.cms_items ci
join public.promo_code pc on pc.code = ci.data ->> 'code'
where ci.path = 'promo-redemptions'
on conflict do nothing;

-- 4. Atomic redemption claim --------------------------------------------------
-- Locks the promo row, re-checks both limits against committed rows and
-- inserts the redemption, all in one transaction. Returns
-- {"ok": true} or {"ok": false, "reason": "used" | "maxed"}.
create or replace function public.claim_promo_redemption(
  p_promo_id bigint,
  p_customer_id text,
  p_order_id text,
  p_code text,
  p_discount numeric,
  p_eligible numeric,
  p_max_uses integer
) returns jsonb
language plpgsql
as $$
declare
  v_used integer;
  v_total integer;
begin
  perform 1 from public.promo_code where id = p_promo_id for update;

  select count(*) into v_used
  from public.promo_redemptions
  where promo_code_id = p_promo_id and customer_id = p_customer_id;
  if v_used > 0 then
    return jsonb_build_object('ok', false, 'reason', 'used');
  end if;

  if p_max_uses is not null then
    select count(*) into v_total
    from public.promo_redemptions
    where promo_code_id = p_promo_id;
    if v_total >= p_max_uses then
      return jsonb_build_object('ok', false, 'reason', 'maxed');
    end if;
  end if;

  insert into public.promo_redemptions
    (promo_code_id, order_id, customer_id, code_snapshot, discount_amount, eligible_subtotal)
  values
    (p_promo_id, p_order_id, p_customer_id, p_code, p_discount, p_eligible);
  return jsonb_build_object('ok', true);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'reason', 'used');
end;
$$;
