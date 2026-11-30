-- Rollback for supabase/ai_features.sql (fails if rows with the new kinds exist;
-- delete or relabel them first).
alter table public.ai_usage drop constraint if exists ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check check (
  feature in ('kb_answer', 'doc_advice', 'voice_session', 'voice_eval')
);
