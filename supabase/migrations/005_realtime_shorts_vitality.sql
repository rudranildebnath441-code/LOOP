-- Migration 005: Vitality Score & Real-Time Shorts Pipeline columns

alter table public.clip_candidates
  add column if not exists vitality_score integer not null default 0;

alter table public.clips
  add column if not exists vitality_score integer not null default 0;
