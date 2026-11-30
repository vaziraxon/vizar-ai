-- AI limits by plan + budget alerts (owner's plan, 2026-11-30). Needs
-- supabase/ai_beta.sql. Apply only with the owner's approval.
--
-- ai_plan_limits: per plan, editable in /admin/ai
--   text_daily     AI text answers per day (Asia/Tashkent)
--   text_total     lifetime cap (Free: 3 trial questions), null = none
--   voice_seconds  voice interview time for the whole subscription period
-- ai_beta_users becomes "manual AI grants" (VIP / testers): optional
-- per-user voice_seconds and text_daily override the plan.
-- ai_settings gets a daily budget and an alert threshold (% of budget).
-- Rollback: supabase/ai_plans_rollback.sql

create table if not exists public.ai_plan_limits (
  plan text primary key check (plan in ('free', 'standard', 'premium', 'pro', 'vip')),
  text_daily integer not null check (text_daily between 0 and 1000),
  text_total integer check (text_total is null or text_total between 0 and 100000),
  voice_seconds integer not null check (voice_seconds between 0 and 360000),
  updated_at timestamptz not null default now()
);

insert into public.ai_plan_limits (plan, text_daily, text_total, voice_seconds) values
  ('free', 3, 3, 0),
  ('standard', 10, null, 900),
  ('premium', 10, null, 1800),
  ('pro', 10, null, 3600),
  ('vip', 10, null, 0)
on conflict (plan) do nothing;

alter table public.ai_beta_users
  add column if not exists voice_seconds integer check (voice_seconds is null or voice_seconds between 0 and 360000),
  add column if not exists text_daily integer check (text_daily is null or text_daily between 0 and 1000);

alter table public.ai_settings
  add column if not exists daily_budget_usd numeric(10, 2) not null default 5 check (daily_budget_usd between 0 and 1000),
  add column if not exists alert_percent integer not null default 80 check (alert_percent between 10 and 100),
  add column if not exists alert_day date,
  add column if not exists alert_month date;

alter table public.ai_plan_limits enable row level security;
revoke all on public.ai_plan_limits from anon, authenticated;
-- Plan limits are not secret: signed-in users may read them
grant select on public.ai_plan_limits to authenticated;
drop policy if exists "ai_plan_limits_read" on public.ai_plan_limits;
create policy "ai_plan_limits_read" on public.ai_plan_limits for select to authenticated using (true);
