-- Rollback for supabase/ai_plans.sql
drop table if exists public.ai_plan_limits;
alter table public.ai_beta_users drop column if exists voice_seconds, drop column if exists text_daily;
alter table public.ai_settings
  drop column if exists daily_budget_usd,
  drop column if exists alert_percent,
  drop column if exists alert_day,
  drop column if exists alert_month;
