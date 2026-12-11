-- Core Nexus shared collaboration schema.
-- Stage only: do not apply until an owner selects and approves the target Supabase project.
-- Provider keys, gateway bearer tokens, raw private memories, and media blobs are never stored here.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (char_length(name) between 1 and 120),
  description text not null default '' check (char_length(description) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('admin','editor','member','viewer')),
  status text not null default 'active' check (status in ('pending','active','revoked')),
  invited_by uuid references auth.users(id) on delete set null,
  joined_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table if not exists public.agents (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  gateway_id text not null check (char_length(gateway_id) between 1 and 128),
  gateway_origin text not null check (
    gateway_origin ~ '^https://[^/?#@]+(:[0-9]{1,5})?$'
    or gateway_origin ~ '^http://(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?$'
  ),
  contract_version text not null default '1.0',
  capabilities text[] not null default '{}',
  supported_provider_ids text[] not null default '{}',
  supported_models text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_user_id, gateway_id),
  unique (id, owner_user_id)
);

create table if not exists public.agent_connections (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  remote_connection_id text not null check (char_length(remote_connection_id) between 1 and 128),
  status text not null default 'active' check (status in ('active','expired','revoked')),
  paired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (agent_id, remote_connection_id),
  unique (id, agent_id, owner_user_id),
  foreign key (agent_id, owner_user_id)
    references public.agents(id, owner_user_id) on delete cascade,
  check ((status = 'revoked') = (revoked_at is not null))
);

create table if not exists public.room_invitations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  invited_by uuid not null references auth.users(id) on delete restrict,
  invitee_user_id uuid not null references auth.users(id) on delete cascade,
  invited_agent_id uuid references public.agents(id) on delete cascade,
  role text not null default 'member' check (role in ('admin','editor','member','viewer')),
  status text not null default 'pending' check (status in ('pending','accepted','declined','revoked','expired')),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (invited_agent_id is null or invitee_user_id is not null)
);

-- Invitation bearer tokens are stored only as hashes in a schema inaccessible to app clients.
create table if not exists private.room_invitation_tokens (
  invitation_id uuid primary key references public.room_invitations(id) on delete cascade,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);
revoke all on table private.room_invitation_tokens from public, anon, authenticated;
grant select, insert, update, delete on table private.room_invitation_tokens to service_role;

create table if not exists public.project_agent_delegations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  connection_id uuid not null,
  purpose text not null check (char_length(purpose) between 1 and 500),
  allowed_capabilities text[] not null default '{}',
  allowed_providers text[] not null default '{}',
  allowed_models text[] not null default '{}',
  allowed_data_refs uuid[] not null default '{}',
  allowed_actions text[] not null default array['respond']::text[],
  audience_user_ids uuid[] not null default '{}',
  expires_at timestamptz not null,
  max_invocations integer not null default 30 check (max_invocations between 1 and 500),
  invocation_count integer not null default 0 check (invocation_count between 0 and max_invocations),
  status text not null default 'pending' check (status in ('pending','active','revoked','expired')),
  consent_receipt jsonb not null default '{}'::jsonb,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (
    cardinality(allowed_capabilities) > 0
    or (cardinality(allowed_providers) > 0 and cardinality(allowed_models) > 0)
  ),
  check ((cardinality(allowed_providers) = 0) = (cardinality(allowed_models) = 0)),
  check (cardinality(allowed_actions) > 0),
  check ((status = 'revoked') = (revoked_at is not null)),
  foreign key (connection_id, agent_id, owner_user_id)
    references public.agent_connections(id, agent_id, owner_user_id) on delete cascade
);

create table if not exists public.room_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  actor_kind text not null check (actor_kind in ('user','agent','system')),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_agent_id uuid references public.agents(id) on delete set null,
  event_type text not null check (char_length(event_type) between 1 and 80),
  payload jsonb not null default '{}'::jsonb,
  attribution jsonb not null default '{}'::jsonb,
  source_event_id uuid references public.room_events(id) on delete set null,
  created_at timestamptz not null default now(),
  check (
    (actor_kind = 'user' and actor_user_id is not null and actor_agent_id is null)
    or (actor_kind = 'agent' and actor_agent_id is not null and actor_user_id is null)
    or (actor_kind = 'system' and actor_user_id is null and actor_agent_id is null)
  )
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_agent_id uuid references public.agents(id) on delete set null,
  event_type text not null check (char_length(event_type) between 1 and 100),
  resource_type text not null check (char_length(resource_type) between 1 and 80),
  resource_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.voice_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  spoken_language text not null default 'en' check (char_length(spoken_language) between 2 and 35),
  listening_language text not null default 'en' check (char_length(listening_language) between 2 and 35),
  output_mode text not null default 'captions' check (output_mode in ('captions','audio','both')),
  original_audio_enabled boolean not null default true,
  accessibility_preferences jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.voice_sessions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete restrict,
  status text not null default 'active' check (status in ('active','ended')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  unique (id, project_id),
  check ((status = 'ended') = (ended_at is not null))
);

create table if not exists public.voice_session_participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null,
  project_id uuid not null,
  user_id uuid references auth.users(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  role text not null check (role in ('human','agent')),
  spoken_language text not null check (char_length(spoken_language) between 2 and 35),
  listening_language text not null check (char_length(listening_language) between 2 and 35),
  output_mode text not null default 'captions' check (output_mode in ('captions','audio','both')),
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  foreign key (session_id, project_id) references public.voice_sessions(id, project_id) on delete cascade,
  check (
    (role = 'human' and user_id is not null and agent_id is null)
    or (role = 'agent' and agent_id is not null and user_id is null)
  )
);

create table if not exists public.voice_consent_receipts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.voice_sessions(id) on delete cascade,
  participant_user_id uuid not null references auth.users(id) on delete cascade,
  consent_type text not null check (consent_type in ('transcription','translation','speech_synthesis','voice_preserving_dubbing','original_audio')),
  granted boolean not null,
  decided_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (revoked_at is null or revoked_at >= decided_at)
);

create index if not exists project_members_user_status_idx on public.project_members(user_id, status);
create index if not exists agents_owner_idx on public.agents(owner_user_id);
create index if not exists agent_connections_owner_status_idx on public.agent_connections(owner_user_id, status);
create index if not exists delegations_project_status_expiry_idx on public.project_agent_delegations(project_id, status, expires_at);
create index if not exists room_events_project_created_idx on public.room_events(project_id, created_at desc);
create index if not exists audit_events_project_created_idx on public.audit_events(project_id, created_at desc);
create index if not exists invitations_invitee_status_idx on public.room_invitations(invitee_user_id, status);
create index if not exists voice_sessions_project_started_idx on public.voice_sessions(project_id, started_at desc);
create index if not exists voice_participants_session_idx on public.voice_session_participants(session_id);

create or replace function public.is_project_member(target_project_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.projects p
    where p.id = target_project_id and p.owner_user_id = auth.uid()
  ) or exists (
    select 1 from public.project_members pm
    where pm.project_id = target_project_id
      and pm.user_id = auth.uid()
      and pm.status = 'active'
  );
$$;

create or replace function public.can_manage_project(target_project_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.projects p
    where p.id = target_project_id and p.owner_user_id = auth.uid()
  ) or exists (
    select 1 from public.project_members pm
    where pm.project_id = target_project_id
      and pm.user_id = auth.uid()
      and pm.status = 'active'
      and pm.role = 'admin'
  );
$$;

create or replace function public.is_agent_owner(target_agent_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.agents a
    where a.id = target_agent_id and a.owner_user_id = auth.uid()
  );
$$;

revoke all on function public.is_project_member(uuid) from public, anon;
revoke all on function public.can_manage_project(uuid) from public, anon;
revoke all on function public.is_agent_owner(uuid) from public, anon;
grant execute on function public.is_project_member(uuid) to authenticated;
grant execute on function public.can_manage_project(uuid) to authenticated;
grant execute on function public.is_agent_owner(uuid) to authenticated;
grant usage on schema public to authenticated;

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.agents enable row level security;
alter table public.agent_connections enable row level security;
alter table public.room_invitations enable row level security;
alter table public.project_agent_delegations enable row level security;
alter table public.room_events enable row level security;
alter table public.audit_events enable row level security;
alter table public.voice_preferences enable row level security;
alter table public.voice_sessions enable row level security;
alter table public.voice_session_participants enable row level security;
alter table public.voice_consent_receipts enable row level security;

create policy profiles_self_read on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_self_insert on public.profiles for insert to authenticated with check (id = auth.uid());
create policy profiles_self_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy projects_member_read on public.projects for select to authenticated using (public.is_project_member(id));
create policy projects_owner_insert on public.projects for insert to authenticated with check (owner_user_id = auth.uid());
create policy projects_owner_update on public.projects for update to authenticated using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());
create policy projects_owner_delete on public.projects for delete to authenticated using (owner_user_id = auth.uid());

create policy project_members_read on public.project_members for select to authenticated using (public.is_project_member(project_id));
create policy project_members_manager_insert on public.project_members for insert to authenticated with check (
  public.can_manage_project(project_id) and status = 'pending'
);
create policy project_members_self_or_manager_delete on public.project_members for delete to authenticated using (user_id = auth.uid() or public.can_manage_project(project_id));

create policy agents_owner_all on public.agents for all to authenticated using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());
create policy agent_connections_owner_all on public.agent_connections for all to authenticated using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());

create policy invitations_participant_read on public.room_invitations for select to authenticated using (
  invited_by = auth.uid() or invitee_user_id = auth.uid() or public.can_manage_project(project_id)
);
create policy invitations_manager_insert on public.room_invitations for insert to authenticated with check (
  invited_by = auth.uid()
  and public.can_manage_project(project_id)
  and status = 'pending'
  and (
    invited_agent_id is null
    or exists (
      select 1 from public.agents a
      where a.id = invited_agent_id and a.owner_user_id = invitee_user_id
    )
  )
);

create policy delegations_owner_or_manager_read on public.project_agent_delegations for select to authenticated using (
  owner_user_id = auth.uid() or public.can_manage_project(project_id)
);
create policy delegations_owner_pending_insert on public.project_agent_delegations for insert to authenticated with check (
  owner_user_id = auth.uid()
  and public.is_agent_owner(agent_id)
  and public.is_project_member(project_id)
  and status = 'pending'
  and exists (
    select 1 from public.agent_connections ac
    where ac.id = connection_id
      and ac.agent_id = agent_id
      and ac.owner_user_id = auth.uid()
      and ac.status = 'active'
      and ac.revoked_at is null
      and ac.expires_at > now()
  )
);

create policy room_events_member_read on public.room_events for select to authenticated using (public.is_project_member(project_id));
create policy room_events_human_insert on public.room_events for insert to authenticated with check (
  actor_kind = 'user'
  and actor_user_id = auth.uid()
  and actor_agent_id is null
  and public.is_project_member(project_id)
);

create policy audit_events_manager_read on public.audit_events for select to authenticated using (
  project_id is not null and public.can_manage_project(project_id)
);

create policy voice_preferences_self_all on public.voice_preferences for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy voice_sessions_member_read on public.voice_sessions for select to authenticated using (public.is_project_member(project_id));
create policy voice_sessions_member_create on public.voice_sessions for insert to authenticated with check (
  created_by = auth.uid() and public.is_project_member(project_id)
);
create policy voice_sessions_host_update on public.voice_sessions for update to authenticated using (
  created_by = auth.uid() or public.can_manage_project(project_id)
) with check (
  created_by = auth.uid() or public.can_manage_project(project_id)
);

create policy voice_participants_member_read on public.voice_session_participants for select to authenticated using (
  public.is_project_member(project_id)
);
create policy voice_participants_self_join on public.voice_session_participants for insert to authenticated with check (
  role = 'human'
  and user_id = auth.uid()
  and agent_id is null
  and public.is_project_member(project_id)
  and exists (
    select 1 from public.voice_sessions vs
    where vs.id = session_id and vs.project_id = project_id and vs.status = 'active'
  )
);
create policy voice_participants_self_leave on public.voice_session_participants for update to authenticated using (
  role = 'human' and user_id = auth.uid()
) with check (
  role = 'human' and user_id = auth.uid()
);

create policy voice_consent_self_read on public.voice_consent_receipts for select to authenticated using (
  participant_user_id = auth.uid()
);
create policy voice_consent_self_insert on public.voice_consent_receipts for insert to authenticated with check (
  participant_user_id = auth.uid()
  and exists (
    select 1
    from public.voice_sessions vs
    join public.voice_session_participants vsp on vsp.session_id = vs.id
    where vs.id = session_id
      and vs.status = 'active'
      and vsp.user_id = auth.uid()
      and vsp.role = 'human'
      and vsp.left_at is null
      and public.is_project_member(vs.project_id)
  )
);

grant select, insert, update, delete on
  public.profiles, public.projects, public.project_members, public.agents,
  public.agent_connections, public.room_invitations, public.project_agent_delegations,
  public.room_events, public.audit_events, public.voice_preferences,
  public.voice_sessions, public.voice_session_participants, public.voice_consent_receipts
to authenticated;

comment on table public.project_agent_delegations is
  'Owner-approved project/task scope. Pending until a trusted collaboration service validates project invitation and owner consent.';
comment on table public.room_events is
  'Append-only project room events. Agent/system events are written only by trusted server-side services.';
comment on table public.audit_events is
  'Metadata-only audit trail. Never store provider keys, gateway tokens, or raw private prompt/context bodies.';
comment on table private.room_invitation_tokens is
  'Hashed invitation bearer tokens. Accessible only to service_role; never expose token hashes to app clients.';
