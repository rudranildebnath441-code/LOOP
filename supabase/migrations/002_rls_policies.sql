-- LOOP SaaS — Supabase Row Level Security (RLS) Policies

create or replace function public.is_workspace_member(ws_id uuid)
returns boolean
language sql
stable
security definer
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = ws_id
      and wm.user_id = auth.uid()
  );
$$;

alter table public.users enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.creator_profiles enable row level security;
alter table public.creator_dna enable row level security;
alter table public.projects enable row level security;
alter table public.source_videos enable row level security;
alter table public.transcripts enable row level security;
alter table public.transcript_segments enable row level security;
alter table public.clip_candidates enable row level security;
alter table public.clips enable row level security;
alter table public.clip_edits enable row level security;
alter table public.render_jobs enable row level security;
alter table public.social_accounts enable row level security;
alter table public.scheduled_posts enable row level security;
alter table public.published_posts enable row level security;
alter table public.analytics_events enable row level security;
alter table public.subscriptions enable row level security;
alter table public.usage_records enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

create policy "users_own_read" on public.users for select using (id = auth.uid());
create policy "users_own_update" on public.users for update using (id = auth.uid()) with check (id = auth.uid());

create policy "workspaces_member_read" on public.workspaces for select using (public.is_workspace_member(id));
create policy "workspaces_owner_write" on public.workspaces for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "workspace_members_read" on public.workspace_members for select using (public.is_workspace_member(workspace_id));
create policy "creator_profiles_owner" on public.creator_profiles for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "creator_dna_owner" on public.creator_dna for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "projects_member" on public.projects for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "source_videos_member" on public.source_videos for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "transcripts_member" on public.transcripts for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "transcript_segments_member" on public.transcript_segments for select using (
  exists (
    select 1 from public.transcripts t
    where t.id = transcript_id and public.is_workspace_member(t.workspace_id)
  )
);
create policy "clip_candidates_member" on public.clip_candidates for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "clips_member" on public.clips for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "clip_edits_member" on public.clip_edits for all using (
  exists (
    select 1 from public.clips c
    where c.id = clip_id and public.is_workspace_member(c.workspace_id)
  )
);
create policy "render_jobs_member" on public.render_jobs for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "social_accounts_member" on public.social_accounts for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "scheduled_posts_member" on public.scheduled_posts for all using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id));
create policy "published_posts_member" on public.published_posts for select using (public.is_workspace_member(workspace_id));
create policy "analytics_events_member" on public.analytics_events for select using (public.is_workspace_member(workspace_id));
create policy "subscriptions_member_read" on public.subscriptions for select using (public.is_workspace_member(workspace_id));
create policy "usage_records_member_read" on public.usage_records for select using (public.is_workspace_member(workspace_id));
create policy "notifications_user_all" on public.notifications for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "audit_logs_member_read" on public.audit_logs for select using (user_id = auth.uid() or public.is_workspace_member(workspace_id));
