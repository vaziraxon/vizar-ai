-- New AI feature kinds for the cost log (ai_usage.feature): interview practice
-- (per-answer review and the final report) and the stage-2 tools (refusal
-- analysis, visa assessment, visa letters). Widens one CHECK constraint only;
-- no data changes. Apply only with the owner's approval.
-- Rollback: supabase/ai_features_rollback.sql

alter table public.ai_usage drop constraint if exists ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check check (
  feature in (
    'kb_answer', 'doc_advice', 'voice_session', 'voice_eval',
    'interview_turn', 'interview_report',
    'refusal_analysis', 'assessment_review', 'visa_letter'
  )
);
