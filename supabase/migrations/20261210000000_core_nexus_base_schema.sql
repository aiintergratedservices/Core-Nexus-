-- Core Nexus 6.0 logical PostgreSQL schema.
-- Apply through versioned migrations; never use this file as an ad-hoc production reset.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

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
