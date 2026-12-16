-- Existing installations permanently remove the deleted apps and their data.
-- Fresh installations no longer create these tables in the first place.
PRAGMA defer_foreign_keys = ON;
DROP TRIGGER IF EXISTS wiki_personal_space_created;

CREATE TABLE _removed_invocations AS
  SELECT id FROM ai_invocations WHERE consumer_key = 'hub.chat';
CREATE TABLE _removed_payloads AS
  SELECT id
  FROM ai_payloads
  WHERE purpose GLOB 'chat.*' OR purpose IN ('tool.arguments', 'tool.result')
  UNION
  SELECT input_payload_id FROM ai_invocations WHERE id IN (SELECT id FROM _removed_invocations)
  UNION
  SELECT output_payload_id FROM ai_invocations WHERE id IN (SELECT id FROM _removed_invocations)
  UNION
  SELECT output_payload_id
  FROM ai_inference_attempts
  WHERE invocation_id IN (SELECT id FROM _removed_invocations);
CREATE TABLE _removed_reservations AS
  SELECT id
  FROM ai_quota_reservations
  WHERE
    operation_kind = 'run'
    OR invocation_id IN (SELECT id FROM _removed_invocations)
    OR (
      operation_kind = 'tool'
      AND NOT EXISTS (
        SELECT 1 FROM mcp_tool_operations o WHERE o.reservation_id = ai_quota_reservations.id
      )
    )
    OR id IN (SELECT reservation_id FROM mcp_tool_operations WHERE tool_name GLOB 'wiki.*');

DROP TRIGGER ai_usage_events_no_delete;
DROP TRIGGER ai_quota_ledger_no_delete;
DROP TRIGGER ai_audit_events_no_delete;
DROP TRIGGER console_audit_no_delete;

UPDATE ai_quota_buckets
SET
  used_amount = used_amount -
    COALESCE(
      (
        SELECT SUM(used_delta)
        FROM ai_quota_ledger l
        WHERE
          l.bucket_id = ai_quota_buckets.id
          AND l.reservation_id IN (SELECT id FROM _removed_reservations)
      ),
      0
    ),
  reserved_amount = reserved_amount -
    COALESCE(
      (
        SELECT SUM(reserved_delta)
        FROM ai_quota_ledger l
        WHERE
          l.bucket_id = ai_quota_buckets.id
          AND l.reservation_id IN (SELECT id FROM _removed_reservations)
      ),
      0
    ),
  version = version + 1
WHERE
  id IN
    (
      SELECT bucket_id
      FROM ai_quota_reservation_items
      WHERE reservation_id IN (SELECT id FROM _removed_reservations)
    );
DELETE FROM ai_quota_ledger WHERE reservation_id IN (SELECT id FROM _removed_reservations);
DELETE FROM ai_quota_reservation_items
WHERE reservation_id IN (SELECT id FROM _removed_reservations);
DELETE FROM ai_quota_reservations WHERE id IN (SELECT id FROM _removed_reservations);
DELETE FROM ai_jobs
WHERE kind = 'run' OR (kind = 'invocation' AND entity_id IN (SELECT id FROM _removed_invocations));
DELETE FROM ai_usage_events
WHERE
  attempt_id IN
    (
      SELECT id
      FROM ai_inference_attempts
      WHERE invocation_id IN (SELECT id FROM _removed_invocations)
    );
DELETE FROM ai_inference_attempts WHERE invocation_id IN (SELECT id FROM _removed_invocations);
DELETE FROM ai_invocations WHERE id IN (SELECT id FROM _removed_invocations);
DELETE FROM ai_consumer_profiles WHERE consumer_key = 'hub.chat';
DELETE FROM ai_consumers WHERE key = 'hub.chat';
DELETE FROM ai_audit_events
WHERE
  target_type IN ('room', 'run', 'tool_call', 'mcp_connection')
  OR target_id IN ('hub.chat', 'system-ai-chat', 'system-mcp-wiki')
  OR target_id IN (SELECT id FROM _removed_invocations);
DELETE FROM console_audit WHERE service = 'wiki';

DELETE FROM mcp_tool_operations WHERE tool_name GLOB 'wiki.*';
DELETE FROM ai_mcp_tools
WHERE server_id IN (SELECT id FROM ai_mcp_servers WHERE builtin_key = 'wiki');
DELETE FROM ai_mcp_servers WHERE builtin_key = 'wiki';
CREATE TABLE _replacement_ai_oauth_flows (
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK (target_kind = 'provider_account'),
  provider_id TEXT REFERENCES ai_providers (id),
  account_id TEXT,
  user_id TEXT NOT NULL REFERENCES users (id),
  session_id TEXT NOT NULL,
  state_hash TEXT NOT NULL UNIQUE,
  issuer TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  secret_envelope_json TEXT NOT NULL CHECK (
    json_valid(secret_envelope_json)
    AND json_type(secret_envelope_json) = 'object'
  ),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'exchanging', 'completed', 'failed', 'expired', 'unknown')
  ),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (provider_id, account_id) REFERENCES ai_provider_accounts (provider_id, id),
  CHECK (provider_id IS NOT NULL)
)
STRICT;
INSERT INTO _replacement_ai_oauth_flows
  (
    id,
    target_kind,
    provider_id,
    account_id,
    user_id,
    session_id,
    state_hash,
    issuer,
    redirect_uri,
    secret_envelope_json,
    status,
    expires_at,
    consumed_at,
    created_at
  )
SELECT
  id,
  target_kind,
  provider_id,
  account_id,
  user_id,
  session_id,
  state_hash,
  issuer,
  redirect_uri,
  secret_envelope_json,
  status,
  expires_at,
  consumed_at,
  created_at
FROM ai_oauth_flows
WHERE target_kind = 'provider_account';
DROP TABLE ai_oauth_flows;
ALTER TABLE _replacement_ai_oauth_flows RENAME TO ai_oauth_flows;
CREATE INDEX ai_oauth_flows_expiry ON ai_oauth_flows (status, expires_at);
DROP TABLE IF EXISTS ai_tool_approvals;
DROP TABLE IF EXISTS ai_tool_calls;
DROP TABLE IF EXISTS ai_run_events;
DROP TABLE IF EXISTS ai_run_steps;
DROP TABLE IF EXISTS ai_room_messages;
DROP TABLE IF EXISTS ai_runs;
DROP TABLE IF EXISTS ai_room_mcp_bindings;
DROP TABLE IF EXISTS ai_rooms;
DROP TABLE IF EXISTS ai_mcp_connections;
DROP TABLE IF EXISTS wiki_assets;
DROP TABLE IF EXISTS wiki_favorites;
DROP TABLE IF EXISTS wiki_comments;
DROP TABLE IF EXISTS wiki_page_grants;
DROP TABLE IF EXISTS wiki_pages;
DROP TABLE IF EXISTS wiki_space_members;
DROP TABLE IF EXISTS wiki_spaces;
DROP TABLE IF EXISTS wiki_operations;
DROP TABLE IF EXISTS wiki_activity;
DROP TABLE IF EXISTS collaboration_tickets;
DROP TABLE IF EXISTS collaboration_resources;

DELETE FROM ai_payloads WHERE id IN (SELECT id FROM _removed_payloads);
DELETE FROM ai_quota_ledger
WHERE
  bucket_id IN
    (
      SELECT id
      FROM ai_quota_buckets
      WHERE
        subject_id = 'system-ai-chat'
        OR metric IN ('chat_runs', 'concurrent_runs')
        OR scope_key = 'consumer:hub.chat'
    );
DELETE FROM ai_quota_reservation_items
WHERE
  bucket_id IN
    (
      SELECT id
      FROM ai_quota_buckets
      WHERE
        subject_id = 'system-ai-chat'
        OR metric IN ('chat_runs', 'concurrent_runs')
        OR scope_key = 'consumer:hub.chat'
    );
DELETE FROM ai_quota_buckets
WHERE
  subject_id = 'system-ai-chat'
  OR metric IN ('chat_runs', 'concurrent_runs')
  OR scope_key = 'consumer:hub.chat';
DELETE FROM ai_quota_overrides
WHERE
  subject_id = 'system-ai-chat'
  OR metric IN ('chat_runs', 'concurrent_runs')
  OR scope_key = 'consumer:hub.chat';
DELETE FROM ai_quota_rules
WHERE metric IN ('chat_runs', 'concurrent_runs') OR scope_key = 'consumer:hub.chat';
DELETE FROM ai_subjects WHERE id = 'system-ai-chat';

UPDATE roles
SET
  version = version + 1,
  updated_at = unixepoch()
WHERE
  id IN
    (
      SELECT role_id
      FROM role_permissions
      WHERE
        permission_key GLOB 'wiki.*'
        OR permission_key GLOB 'admin.wiki.*'
        OR permission_key IN ('ai.access', 'ai.runs.create', 'ai.connections.manage')
    );
DELETE FROM role_permissions
WHERE
  permission_key GLOB 'wiki.*'
  OR permission_key GLOB 'admin.wiki.*'
  OR permission_key IN ('ai.access', 'ai.runs.create', 'ai.connections.manage');
DELETE FROM roles WHERE id IN ('system-wiki-user', 'system-wiki-reader', 'system-ai-user');
DELETE FROM console_settings WHERE service = 'wiki';

DELETE FROM notification_changes
WHERE
  notification_id IN
    (
      SELECT i.id
      FROM notification_inbox i
      JOIN notification_events e ON e.id = i.event_id
      WHERE e.type GLOB 'wiki.*'
    );
DELETE FROM notification_inbox
WHERE event_id IN (SELECT id FROM notification_events WHERE type GLOB 'wiki.*');
DELETE FROM notification_recipients
WHERE event_id IN (SELECT id FROM notification_events WHERE type GLOB 'wiki.*');
DELETE FROM notification_events WHERE type GLOB 'wiki.*';
UPDATE notification_preferences
SET
  rules_json = json_remove(
    rules_json,
    '$."type:wiki.shared"',
    '$."type:wiki.comment"',
    '$."category:wiki:sharing"',
    '$."category:wiki:comments"',
    '$."service:wiki"'
  ),
  version = version + 1,
  updated_at = unixepoch()
WHERE EXISTS (SELECT 1 FROM json_each(rules_json) WHERE key GLOB '*:wiki*');
UPDATE mcp_api_keys
SET
  scopes_json = (
    SELECT json_group_array(value)
    FROM json_each(mcp_api_keys.scopes_json)
    WHERE value NOT GLOB 'wiki.*'
  ),
  constraints_json = json_remove(constraints_json, '$.wiki_space_ids');
UPDATE mcp_oauth_grants
SET
  scopes_json = (
    SELECT json_group_array(value)
    FROM json_each(mcp_oauth_grants.scopes_json)
    WHERE value NOT GLOB 'wiki.*'
  ),
  constraints_json = json_remove(constraints_json, '$.wiki_space_ids');
DELETE FROM mcp_oauth_tokens
WHERE grant_id IN (SELECT id FROM mcp_oauth_grants WHERE json_array_length(scopes_json) = 0);
DELETE FROM mcp_oauth_grants WHERE json_array_length(scopes_json) = 0;
DELETE FROM mcp_api_keys WHERE json_array_length(scopes_json) = 0;
DELETE FROM mcp_oauth_requests
WHERE EXISTS (SELECT 1 FROM json_each(scopes_json) WHERE value GLOB 'wiki.*');
CREATE TABLE _replacement_ai_quota_rules (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES ai_quota_plans (id),
  metric TEXT NOT NULL CHECK (
    metric IN
      (
        'invocations',
        'input_tokens',
        'output_tokens',
        'total_tokens',
        'cost_micro_usd',
        'tool_calls',
        'concurrent_invocations'
      )
  ),
  window_kind TEXT NOT NULL CHECK (
    window_kind IN ('minute', 'day', 'month', 'lifetime', 'concurrent')
  ),
  scope_key TEXT NOT NULL DEFAULT '*' CHECK (
    scope_key = '*'
    OR scope_key GLOB 'consumer:?*'
    OR scope_key GLOB 'profile:?*'
  ),
  limit_value INTEGER CHECK (limit_value BETWEEN 0 AND 9007199254740991),
  UNIQUE (plan_id, metric, window_kind, scope_key),
  CHECK (
    (metric = 'concurrent_invocations' AND window_kind = 'concurrent')
    OR (metric <> 'concurrent_invocations' AND window_kind <> 'concurrent')
  )
)
STRICT;
INSERT INTO _replacement_ai_quota_rules (id, plan_id, metric, window_kind, scope_key, limit_value)
SELECT id, plan_id, metric, window_kind, scope_key, limit_value FROM ai_quota_rules WHERE 1;
DROP TABLE ai_quota_rules;
ALTER TABLE _replacement_ai_quota_rules RENAME TO ai_quota_rules;
CREATE TRIGGER ai_quota_rules_epoch_insert
AFTER INSERT ON ai_quota_rules
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TRIGGER ai_quota_rules_epoch_update
AFTER UPDATE ON ai_quota_rules
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TRIGGER ai_quota_rules_epoch_delete
AFTER DELETE ON ai_quota_rules
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TABLE _replacement_ai_quota_overrides (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES ai_subjects (id),
  metric TEXT NOT NULL CHECK (
    metric IN
      (
        'invocations',
        'input_tokens',
        'output_tokens',
        'total_tokens',
        'cost_micro_usd',
        'tool_calls',
        'concurrent_invocations'
      )
  ),
  window_kind TEXT NOT NULL CHECK (
    window_kind IN ('minute', 'day', 'month', 'lifetime', 'concurrent')
  ),
  scope_key TEXT NOT NULL DEFAULT '*' CHECK (
    scope_key = '*'
    OR scope_key GLOB 'consumer:?*'
    OR scope_key GLOB 'profile:?*'
  ),
  limit_value INTEGER CHECK (limit_value BETWEEN 0 AND 9007199254740991),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by TEXT REFERENCES users (id),
  UNIQUE (subject_id, metric, window_kind, scope_key),
  CHECK (
    (metric = 'concurrent_invocations' AND window_kind = 'concurrent')
    OR (metric <> 'concurrent_invocations' AND window_kind <> 'concurrent')
  )
)
STRICT;
INSERT INTO _replacement_ai_quota_overrides
  (id, subject_id, metric, window_kind, scope_key, limit_value, version, updated_at, updated_by)
SELECT id, subject_id, metric, window_kind, scope_key, limit_value, version, updated_at, updated_by
FROM ai_quota_overrides
WHERE 1;
DROP TABLE ai_quota_overrides;
ALTER TABLE _replacement_ai_quota_overrides RENAME TO ai_quota_overrides;
CREATE TRIGGER ai_quota_overrides_epoch_insert
AFTER INSERT ON ai_quota_overrides
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TRIGGER ai_quota_overrides_epoch_update
AFTER UPDATE ON ai_quota_overrides
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TRIGGER ai_quota_overrides_epoch_delete
AFTER DELETE ON ai_quota_overrides
BEGIN
  UPDATE ai_settings SET policy_epoch = policy_epoch + 1 WHERE id = 1;
END;
CREATE TABLE _replacement_ai_quota_buckets (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES ai_subjects (id),
  metric TEXT NOT NULL CHECK (
    metric IN
      (
        'invocations',
        'input_tokens',
        'output_tokens',
        'total_tokens',
        'cost_micro_usd',
        'tool_calls',
        'concurrent_invocations'
      )
  ),
  window_kind TEXT NOT NULL CHECK (
    window_kind IN ('minute', 'day', 'month', 'lifetime', 'concurrent')
  ),
  scope_key TEXT NOT NULL CHECK (
    scope_key = '*'
    OR scope_key GLOB 'consumer:?*'
    OR scope_key GLOB 'profile:?*'
  ),
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  used_amount INTEGER NOT NULL DEFAULT 0 CHECK (used_amount BETWEEN 0 AND 9007199254740991),
  reserved_amount INTEGER NOT NULL DEFAULT 0 CHECK (reserved_amount BETWEEN 0 AND 9007199254740991),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (subject_id, metric, window_kind, scope_key, window_start),
  CHECK (window_end > window_start),
  CHECK (used_amount <= 9007199254740991 - reserved_amount),
  CHECK (
    (metric = 'concurrent_invocations' AND window_kind = 'concurrent' AND used_amount = 0)
    OR (metric <> 'concurrent_invocations' AND window_kind <> 'concurrent')
  )
)
STRICT;
INSERT INTO _replacement_ai_quota_buckets
  (
    id,
    subject_id,
    metric,
    window_kind,
    scope_key,
    window_start,
    window_end,
    used_amount,
    reserved_amount,
    version,
    updated_at
  )
SELECT
  id,
  subject_id,
  metric,
  window_kind,
  scope_key,
  window_start,
  window_end,
  used_amount,
  reserved_amount,
  version,
  updated_at
FROM ai_quota_buckets
WHERE 1;
DROP TABLE ai_quota_buckets;
ALTER TABLE _replacement_ai_quota_buckets RENAME TO ai_quota_buckets;
CREATE TABLE _replacement_ai_quota_reservations (
  id TEXT PRIMARY KEY,
  operation_key TEXT NOT NULL UNIQUE,
  operation_kind TEXT NOT NULL CHECK (operation_kind IN ('invocation', 'attempt', 'tool')),
  operation_id TEXT NOT NULL,
  invocation_id TEXT REFERENCES ai_invocations (id),
  attempt_id TEXT,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('preparing', 'held', 'settled', 'released', 'uncertain')),
  policy_epoch INTEGER NOT NULL CHECK (policy_epoch > 0),
  mutation_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (invocation_id, attempt_id) REFERENCES ai_inference_attempts (invocation_id, id),
  CHECK (attempt_id IS NULL OR invocation_id IS NOT NULL)
)
STRICT;
INSERT INTO _replacement_ai_quota_reservations
  (
    id,
    operation_key,
    operation_kind,
    operation_id,
    invocation_id,
    attempt_id,
    request_hash,
    status,
    policy_epoch,
    mutation_token,
    expires_at,
    created_at,
    updated_at
  )
SELECT
  id,
  operation_key,
  operation_kind,
  operation_id,
  invocation_id,
  attempt_id,
  request_hash,
  status,
  policy_epoch,
  mutation_token,
  expires_at,
  created_at,
  updated_at
FROM ai_quota_reservations
WHERE 1;
DROP TABLE ai_quota_reservations;
ALTER TABLE _replacement_ai_quota_reservations RENAME TO ai_quota_reservations;
CREATE INDEX ai_quota_reservations_recovery ON ai_quota_reservations (status, expires_at, id);
CREATE INDEX ai_quota_reservations_invocation ON ai_quota_reservations (invocation_id, status);
CREATE INDEX ai_quota_reservations_operation
ON ai_quota_reservations (operation_kind, operation_id);
CREATE TABLE _replacement_console_settings (
  service TEXT PRIMARY KEY CHECK (service IN ('general', 'contacts')),
  values_json TEXT NOT NULL CHECK (json_valid(values_json) AND json_type(values_json) = 'object'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at INTEGER,
  updated_by TEXT REFERENCES users (id),
  operation_id TEXT
)
STRICT;
INSERT INTO _replacement_console_settings
  (service, values_json, version, updated_at, updated_by, operation_id)
SELECT service, values_json, version, updated_at, updated_by, operation_id
FROM console_settings
WHERE 1;
DROP TABLE console_settings;
ALTER TABLE _replacement_console_settings RENAME TO console_settings;
CREATE TRIGGER ai_usage_events_no_delete
BEFORE DELETE ON ai_usage_events
BEGIN
  SELECT RAISE(ABORT, 'AI usage events are append-only');
END;
CREATE TRIGGER ai_quota_ledger_no_delete
BEFORE DELETE ON ai_quota_ledger
BEGIN
  SELECT RAISE(ABORT, 'AI quota ledger is append-only');
END;
CREATE TRIGGER ai_audit_events_no_delete
BEFORE DELETE ON ai_audit_events
BEGIN
  SELECT RAISE(ABORT, 'AI audit events are append-only');
END;
CREATE TRIGGER console_audit_no_delete
BEFORE DELETE ON console_audit
BEGIN
  SELECT RAISE(ABORT, 'Console audit records are immutable');
END;
DROP TABLE _removed_payloads;
DROP TABLE _removed_reservations;
DROP TABLE _removed_invocations;
PRAGMA defer_foreign_keys = OFF;
