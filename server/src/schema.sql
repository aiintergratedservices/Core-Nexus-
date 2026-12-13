-- Core Nexus replacement schema (Supabase-free, plain PostgreSQL).
-- Target: Neon (serverless Postgres) or any self-hosted Postgres 15+.
-- This file is a DRAFT for review. It is not a migration to run yet.
-- It ports the 12 Supabase migrations (17 tables) and adds the Core Nexus
-- auth tables, the plan/tier door, and usage metering.
--
-- What changed vs the Supabase schema:
--   * No RLS policies, no realtime publication, no auth schema references.
--     Authorization lives in the API layer (server/src/db.ts), which enforces
--     the same membership/ownership checks the 32 RLS policies used to.
--   * No auth.uid() anywhere. SQL functions that used it take an explicit
--     p_actor_auth_subject parameter instead (see rpc-port-pattern.sql).
--   * New tables: accounts, account_sessions, recovery_codes,
--     password_resets, plan_limits, usage_events.
--   * owners.auth_subject is now the Core Nexus account id (UUID as text).
--     Migrated users keep their Supabase auth UUID, so invitations and
--     memberships keep working.
--
-- Retention: messages grow ~500 MB/month at the design model (50k MAU,
-- 20 messages/user/month). No free hosted Postgres holds that forever.
-- Prune per plan_limits.message_retention_days from the API (admin
-- endpoint + on-write check), not from a DB trigger.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------- accounts
-- The account IS the auth identity. Email is the login handle only; it is
-- stored unverified by design (see AUTH-REPLACEMENT.md: signup sends no
-- email). email_verified_at exists so a future verified-email flow has
-- somewhere to record it; it is NULL for every account until then.
CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email CITEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'locked', 'disabled')),
  email_verified_at TIMESTAMPTZ,
  failed_signin_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_signin_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS accounts_plan_created_idx ON accounts(plan, created_at);

-- ------------------------------------------------------- refresh sessions
-- One row per login chain. token_hash is SHA-256 of the refresh token;
-- the raw token is never stored. replaced_by links a rotated token to its
-- successor; presenting an already-replaced token revokes the whole family
-- (reuse detection).
CREATE TABLE IF NOT EXISTS account_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  family_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  replaced_by UUID REFERENCES account_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  device_label TEXT
);
CREATE INDEX IF NOT EXISTS account_sessions_account_idx
  ON account_sessions(account_id, created_at DESC);

-- --------------------------------------------------------- recovery codes
-- Single-use codes shown once at signup. The only $0 password-reset path
-- that never touches an email cap. code_hash is SHA-256 of the code.
CREATE TABLE IF NOT EXISTS recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(account_id, code_hash)
);
CREATE INDEX IF NOT EXISTS recovery_codes_account_idx
  ON recovery_codes(account_id) WHERE used_at IS NULL;

-- ------------------------------------------------------- password resets
-- Email reset tokens. Only used when an SMTP sender is configured; without
-- one, POST /auth/request-reset answers that email reset is unavailable and
-- the user must use a recovery code. token_hash is SHA-256 of the token.
CREATE TABLE IF NOT EXISTS password_resets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------- plan door
-- Paid tiers later change rows here, not code. The free row is the $0
-- contract; pro/team rows are initial values for a future paid tier, not
-- promises. Enforcement lives in server/src/db.ts (checkPlanLimit).
CREATE TABLE IF NOT EXISTS plan_limits (
  plan TEXT PRIMARY KEY CHECK (plan IN ('free', 'pro', 'team')),
  max_projects_per_account INT NOT NULL,
  max_members_per_project INT NOT NULL,
  message_retention_days INT NOT NULL,
  max_api_requests_per_minute INT NOT NULL
);
INSERT INTO plan_limits
  (plan, max_projects_per_account, max_members_per_project,
   message_retention_days, max_api_requests_per_minute)
VALUES
  ('free', 5, 50, 90, 60),
  ('pro', 100, 500, 365, 600),
  ('team', 1000, 2000, 730, 6000)
ON CONFLICT (plan) DO NOTHING;

-- usage_events is created after projects below: it references projects(id),
-- so it cannot be created here on a fresh database.

-- ==================================================== ported core tables
-- Verbatim from the 12 Supabase migrations, minus RLS/policies/publication.
-- Order respects foreign keys. owners.auth_subject is the account id.

CREATE TABLE IF NOT EXISTS owners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES owners(id),
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

-- ---------------------------------------------------------- usage events
-- Metering hooks for the future paid tier. The API writes one row per
-- metered action (project created, message posted, task created, gateway
-- invocation). Cheap now, powers billing and free-tier enforcement later.
-- No billing code reads this table yet; that is deliberate.
CREATE TABLE IF NOT EXISTS usage_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id),
  project_id UUID REFERENCES projects(id),
  event_type TEXT NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_events_account_time_idx
  ON usage_events(account_id, occurred_at);
CREATE INDEX IF NOT EXISTS usage_events_type_time_idx
  ON usage_events(event_type, occurred_at);

CREATE TABLE IF NOT EXISTS participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES owners(id),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('human','agent','gateway')),
  external_subject TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_id, subject_type, external_subject)
);

CREATE TABLE IF NOT EXISTS project_memberships (
  project_id UUID NOT NULL REFERENCES projects(id),
  participant_id UUID NOT NULL REFERENCES participants(id),
  role TEXT NOT NULL CHECK (role IN ('owner','contributor','observer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY(project_id, participant_id)
);

CREATE TABLE IF NOT EXISTS project_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  invited_by_owner_id UUID NOT NULL REFERENCES owners(id),
  invitee_auth_subject TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (invitee_auth_subject <> ''),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_invitations_pending_unique
  ON project_invitations(project_id, invitee_auth_subject)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS delegations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  owner_id UUID NOT NULL REFERENCES owners(id),
  subject_participant_id UUID NOT NULL REFERENCES participants(id),
  purpose TEXT NOT NULL,
  allowed_actions TEXT[] NOT NULL,
  data_references TEXT[] NOT NULL DEFAULT '{}',
  provider_allowlist TEXT[] NOT NULL DEFAULT '{}',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  consent_receipt JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (cardinality(allowed_actions) > 0)
);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  participant_id UUID NOT NULL REFERENCES participants(id),
  kind TEXT NOT NULL CHECK (kind IN ('human','agent','coordinator','system')),
  content TEXT NOT NULL,
  provenance JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_project_time_idx ON messages(project_id, created_at);
CREATE INDEX IF NOT EXISTS messages_created_idx ON messages(created_at);

CREATE TABLE IF NOT EXISTS gateways (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES owners(id),
  display_name TEXT NOT NULL,
  origin TEXT NOT NULL,
  contract_version TEXT NOT NULL,
  capabilities JSONB NOT NULL,
  token_ciphertext BYTEA,
  disconnected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gateway_invocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id UUID NOT NULL REFERENCES gateways(id),
  delegation_id UUID NOT NULL REFERENCES delegations(id),
  request_id UUID NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  status TEXT NOT NULL,
  usage JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(gateway_id, request_id)
);

CREATE TABLE IF NOT EXISTS voice_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id),
  created_by UUID NOT NULL REFERENCES owners(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS voice_consents (
  session_id UUID NOT NULL REFERENCES voice_sessions(id),
  participant_id UUID NOT NULL REFERENCES participants(id),
  transcription BOOLEAN NOT NULL DEFAULT FALSE,
  translation BOOLEAN NOT NULL DEFAULT FALSE,
  synthesis BOOLEAN NOT NULL DEFAULT FALSE,
  voice_preserving_dubbing BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(session_id, participant_id),
  CHECK (NOT voice_preserving_dubbing OR synthesis)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES owners(id),
  project_id UUID REFERENCES projects(id),
  actor_participant_id UUID REFERENCES participants(id),
  event_type TEXT NOT NULL,
  resource_id UUID,
  decision TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_owner_time_idx ON audit_events(owner_id, created_at);

CREATE TABLE IF NOT EXISTS agent_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_participant_id UUID NOT NULL REFERENCES participants(id),
  target_participant_id UUID NOT NULL REFERENCES participants(id),
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 1 AND 500),
  input TEXT NOT NULL CHECK (length(input) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','claimed','completed','failed','cancelled','expired')),
  failure_code TEXT CHECK (failure_code IS NULL OR length(failure_code) <= 64),
  result_message_id UUID REFERENCES messages(id),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agent_tasks_project_created_idx
  ON agent_tasks(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_tasks_target_status_idx
  ON agent_tasks(target_participant_id, status, expires_at);

CREATE TABLE IF NOT EXISTS project_room_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by_owner_id UUID NOT NULL REFERENCES owners(id),
  code_hash TEXT NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  expires_at TIMESTAMPTZ NOT NULL,
  max_redemptions INTEGER NOT NULL DEFAULT 25 CHECK (max_redemptions BETWEEN 1 AND 100),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (redemption_count >= 0 AND redemption_count <= max_redemptions),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS project_room_invitations_project_idx
  ON project_room_invitations(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_room_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id UUID NOT NULL REFERENCES project_room_invitations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_owner_id UUID NOT NULL REFERENCES owners(id),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('agent', 'gateway')),
  external_subject TEXT NOT NULL CHECK (length(trim(external_subject)) BETWEEN 1 AND 256),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  role TEXT NOT NULL CHECK (role IN ('contributor', 'observer')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  participant_id UUID REFERENCES participants(id),
  reviewed_by_owner_id UUID REFERENCES owners(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(invitation_id, requester_owner_id, subject_type, external_subject)
);

CREATE TABLE IF NOT EXISTS agent_task_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL UNIQUE REFERENCES agent_tasks(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES participants(id),
  owner_id UUID NOT NULL REFERENCES owners(id),
  checkpoint JSONB NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_task_checkpoints_project_updated_idx
  ON agent_task_checkpoints(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS core_nexus_agent_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  participant_id UUID NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  issued_by_owner_id UUID NOT NULL REFERENCES owners(id),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes TEXT[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 4),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_nexus_agent_credentials_active_idx
  ON core_nexus_agent_credentials(project_id, participant_id, expires_at)
  WHERE revoked_at IS NULL;
