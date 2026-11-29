-- Optional defense-in-depth for the promo_code table (the /api/admin
-- promo-codes endpoint already enforces all of these rules in code).
-- Run in the Supabase SQL editor when convenient.
alter table public.promo_code
  add constraint promo_code_discount_positive check (discount > 0),
  add constraint promo_code_discount_type_values check (discount_type in ('amount', 'percent')),
  add constraint promo_code_percent_cap check (discount_type <> 'percent' or discount <= 100);
-- The code column is expected to already carry a UNIQUE constraint
-- ("no duplicates allowed"); if it does not, add it with:
-- alter table public.promo_code add constraint promo_code_code_unique unique (code);
