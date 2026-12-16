import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fixture } from "./calendar-fixture.mjs";

const removedTables = [
  "wiki_spaces",
  "wiki_space_members",
  "wiki_pages",
  "wiki_page_grants",
  "wiki_comments",
  "wiki_favorites",
  "wiki_assets",
  "wiki_operations",
  "wiki_activity",
  "collaboration_resources",
  "collaboration_tickets",
  "ai_rooms",
  "ai_room_mcp_bindings",
  "ai_room_messages",
  "ai_runs",
  "ai_run_steps",
  "ai_run_events",
  "ai_tool_calls",
  "ai_tool_approvals",
  "ai_mcp_connections",
];
async function assertRemovedSchema(db) {
  const schema = (await db.prepare("SELECT name,sql FROM sqlite_schema").all()).results;
  for (const table of removedTables)
    assert.ok(!schema.some((entry) => entry.name === table), table);
  assert.ok(
    schema.every(
      (entry) =>
        !/wiki|hub\.chat|ai_rooms|ai_runs|ai_tool_calls|mcp_connection|chat_runs|concurrent_runs/.test(
          entry.sql ?? "",
        ),
    ),
  );
  assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
}

test("fresh installations contain no Wiki or AI hub schema and old APIs return 404", async (t) => {
  const f = await fixture(t);
  await assertRemovedSchema(f.db);
  const headers = { Authorization: `Bearer ${f.tokens.admin}` };
  for (const path of [
    "/api/wiki/spaces",
    "/api/wiki/pages/legacy-page",
    "/api/console/wiki/settings",
    "/api/console/wiki/overview",
    "/api/ai/capabilities",
    "/api/ai/models",
    "/api/ai/rooms",
    "/api/ai/rooms/legacy-room/messages",
    "/api/ai/runs/legacy-run",
    "/api/ai/mcp/connections",
    "/api/ai/quota",
    "/api/ai/usage",
    "/api/ai/providers",
    "/api/ai/accounts",
    "/api/collaboration/resources/legacy-resource/ticket",
  ]) {
    const response = await f.mf.dispatchFetch(`https://office.test${path}`, { headers });
    assert.equal(response.status, 404, path);
  }
  const permissions = await (
    await f.mf.dispatchFetch("https://office.test/api/permissions", { headers })
  ).json();
  assert.ok(
    permissions.permissions.every(
      ({ key }) =>
        !key.startsWith("wiki.") &&
        !key.startsWith("admin.wiki.") &&
        !["ai.access", "ai.runs.create", "ai.connections.manage"].includes(key),
    ),
  );
  const metadata = await (
    await f.mf.dispatchFetch("https://office.test/.well-known/oauth-authorization-server")
  ).json();
  assert.ok(metadata.scopes_supported.every((scope) => !scope.startsWith("wiki.")));
  assert.equal(
    (await f.mf.dispatchFetch("https://office.test/api/ai/admin/settings", { headers })).status,
    200,
  );
});

test("existing installations drop Wiki and AI hub content and retain other services", async (t) => {
  const f = await fixture(t, {
    beforeFeatureRetirementMigration: async (db) => {
      const statements = [
        "INSERT INTO users(id,email_address,password_hash) VALUES('legacy','legacy@example.test','unused')",
        "INSERT INTO roles(id,key,label) VALUES('system-wiki-user','wiki-user','Wiki user'),('system-ai-user','ai-user','AI user'),('mixed-role','mixed-role','Mixed role')",
        "INSERT INTO role_permissions(role_id,permission_key) VALUES('system-wiki-user','wiki.access'),('system-ai-user','ai.access'),('mixed-role','wiki.access'),('mixed-role','mail.access')",
        "INSERT INTO user_roles(user_id,role_id) VALUES('legacy','system-wiki-user'),('legacy','system-ai-user')",
        "CREATE TABLE collaboration_resources(id TEXT PRIMARY KEY)",
        "CREATE TABLE wiki_spaces(id TEXT PRIMARY KEY,owner_user_id TEXT REFERENCES users(id))",
        "CREATE TABLE wiki_pages(id TEXT PRIMARY KEY,space_id TEXT REFERENCES wiki_spaces(id),resource_id TEXT REFERENCES collaboration_resources(id),plain_text TEXT)",
        "INSERT INTO collaboration_resources VALUES('resource')",
        "INSERT INTO wiki_spaces VALUES('space','legacy')",
        "INSERT INTO wiki_pages VALUES('page','space','resource','Private wiki content')",
        "CREATE TABLE ai_rooms(id TEXT PRIMARY KEY,owner_user_id TEXT REFERENCES users(id))",
        "CREATE TABLE ai_room_messages(id TEXT PRIMARY KEY,room_id TEXT REFERENCES ai_rooms(id),run_id TEXT REFERENCES ai_runs(id),body TEXT)",
        "CREATE TABLE ai_runs(id TEXT PRIMARY KEY,room_id TEXT REFERENCES ai_rooms(id),trigger_message_id TEXT REFERENCES ai_room_messages(id))",
        "INSERT INTO ai_rooms VALUES('room','legacy')",
        "INSERT INTO ai_room_messages VALUES('message','room',NULL,'Private conversation')",
        "INSERT INTO ai_runs VALUES('run','room','message')",
        "INSERT INTO ai_room_messages VALUES('response','room','run','Private response')",
        "CREATE TABLE ai_mcp_connections(id TEXT PRIMARY KEY)",
        "ALTER TABLE ai_oauth_flows ADD COLUMN mcp_connection_id TEXT REFERENCES ai_mcp_connections(id)",
        "ALTER TABLE ai_oauth_flows ADD COLUMN mcp_server_id TEXT REFERENCES ai_mcp_servers(id)",
        "INSERT INTO ai_subjects(id,key,kind,service_key,plan_id) VALUES('system-ai-chat','service:hub.chat','service','hub.chat','system-ai-service')",
        "INSERT INTO ai_consumers(key,name,principal_kind,billing_policy,budget_subject_id,enabled) VALUES('hub.chat','AI hub','user','actor','system-ai-chat',1)",
        "INSERT INTO ai_profiles(id,key,name,enabled) VALUES('legacy-profile','legacy-profile','Reusable model profile',1)",
        "INSERT INTO ai_consumer_profiles(consumer_key,profile_id) VALUES('hub.chat','legacy-profile')",
        "INSERT INTO ai_payloads(id,owner_subject_id,owner_user_id,purpose,storage_kind,content_json,content_type,size_bytes,sha256) VALUES('payload','system-ai-chat','legacy','chat.message','inline','\"private\"','application/json',9,'hash')",
        "INSERT INTO ai_invocations(id,consumer_key,initiator_key,billing_subject_id,profile_id,source_ref_json,trace_id,idempotency_key,request_hash,input_payload_id,policy_snapshot_json,deadline_at) VALUES('invocation','hub.chat','legacy','system-ai-chat','legacy-profile','{}','trace','key','hash','payload','{}',100)",
        "INSERT INTO ai_quota_buckets(id,subject_id,metric,window_kind,scope_key,window_start,window_end,used_amount,reserved_amount) VALUES('bucket','system-ai-workspace','invocations','day','*',0,100,11,0)",
        "INSERT INTO ai_quota_reservations(id,operation_key,operation_kind,operation_id,request_hash,status,policy_epoch,mutation_token,expires_at,invocation_id) VALUES('removed','removed','invocation','invocation','hash','settled',1,'token',100,'invocation'),('kept','kept','invocation','kept','hash','settled',1,'token',100,NULL)",
        "INSERT INTO ai_quota_reservation_items(reservation_id,bucket_id,reserved_amount,settled_amount) VALUES('removed','bucket',6,6),('kept','bucket',5,5)",
        "INSERT INTO ai_quota_ledger(reservation_id,bucket_id,event_key,event_kind,used_delta,reserved_delta) VALUES('removed','bucket','removed','settle',6,0),('kept','bucket','kept','settle',5,0)",
        "INSERT INTO notification_events(id,source_key,type,title,body) VALUES('wiki-notice','wiki-notice','wiki.shared','Wiki','Private wiki notice'),('keep-notice','keep-notice','security.sign_in','Security','Other service')",
        "INSERT INTO notification_inbox(id,user_id,event_id) VALUES('wiki-inbox','legacy','wiki-notice'),('keep-inbox','legacy','keep-notice')",
      ];
      for (const table of removedTables.filter(
        (name) =>
          ![
            "collaboration_resources",
            "wiki_spaces",
            "wiki_pages",
            "ai_rooms",
            "ai_room_messages",
            "ai_runs",
            "ai_mcp_connections",
          ].includes(name),
      ))
        statements.push(`CREATE TABLE ${table}(id TEXT PRIMARY KEY)`);
      await db.batch(statements.map((sql) => db.prepare(sql)));
    },
  });
  await assertRemovedSchema(f.db);
  const query = (sql) =>
    f.db
      .prepare(sql)
      .all()
      .then((value) => value.results);
  assert.deepEqual(
    await query("SELECT permission_key FROM role_permissions WHERE role_id='mixed-role'"),
    [{ permission_key: "mail.access" }],
  );
  assert.deepEqual(await query("SELECT role_id FROM user_roles WHERE user_id='legacy'"), []);
  for (const sql of [
    "SELECT id FROM ai_invocations WHERE consumer_key='hub.chat'",
    "SELECT id FROM ai_payloads WHERE id='payload'",
    "SELECT key FROM ai_consumers WHERE key='hub.chat'",
    "SELECT id FROM ai_subjects WHERE id='system-ai-chat'",
  ])
    assert.deepEqual(await query(sql), []);
  assert.deepEqual(
    await query("SELECT used_amount,reserved_amount FROM ai_quota_buckets WHERE id='bucket'"),
    [{ used_amount: 5, reserved_amount: 0 }],
  );
  assert.deepEqual(
    await query("SELECT id FROM notification_events WHERE id IN('wiki-notice','keep-notice')"),
    [{ id: "keep-notice" }],
  );
  assert.deepEqual(await query("SELECT id FROM ai_profiles WHERE id='legacy-profile'"), [
    { id: "legacy-profile" },
  ]);
});

test(
  "workspace navigation and old links no longer expose Wiki or AI hub",
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t, { assets: true });
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => context.close());
    const page = await context.newPage(),
      origin = (await f.mf.ready).origin,
      errors = [],
      requests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    await page.goto(`${origin}/login`);
    await page.locator('input[type="email"]').fill("admin@office.test");
    await page
      .locator('input[type="password"]')
      .fill("a long password for calendar integration tests");
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname !== "/login");
    await page.locator(".workspace-rail").waitFor();
    for (const size of [
      { width: 1440, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      assert.equal(
        await page
          .locator('.workspace-rail a[href="/wiki"], .workspace-rail a[href="/ai"]')
          .count(),
        0,
      );
      for (const path of [
        "/wiki",
        "/wiki/team/page",
        "/ai",
        "/ai/rooms/old-room",
        "/ai/connections",
        "/ai/usage",
        "/console/wiki",
      ]) {
        await page.goto(origin + path);
        await page.getByRole("heading", { name: "Page not found", exact: true }).waitFor();
      }
    }
    await page.goto(origin + "/console/ai/settings");
    await page.getByRole("heading", { name: "AI administration", exact: true, level: 1 }).waitFor();
    assert.equal(await page.locator('a[href="/console/wiki"]').count(), 0);
    assert.ok(
      requests.every(
        (path) =>
          !/^\/api\/(?:wiki(?:\/|$)|ai\/(?:rooms|runs|mcp|usage|quota|capabilities|models)(?:\/|$))/.test(
            path,
          ),
      ),
    );
    assert.deepEqual(errors, []);
  },
);
