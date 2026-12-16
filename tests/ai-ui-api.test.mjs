import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./ai-fixture.mjs";

test("AI console relationship and user directory reads require their scoped administrator permissions", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.admin(`/pools/${f.pool.id}/members`)).members[0].account_id, f.account.id);
  assert.equal(
    (await f.admin("/consumers/fixture.infer/profiles")).profiles[0].profile_id,
    f.profile.id,
  );
  assert.ok((await f.admin("/quota-plans/system-ai-user/rules")).rules.length > 0);
  const directory = await f.admin("/users?q=alice");
  assert.deepEqual(
    directory.users.map((user) => user.id),
    ["alice"],
  );
  assert.ok(!JSON.stringify(directory).includes("password_hash"));
  assert.equal((await f.admin("/settings")).encryption_ready, true);
  for (const path of [
    `/pools/${f.pool.id}/members`,
    "/consumers/fixture.infer/profiles",
    "/quota-plans/system-ai-user/rules",
    "/users?q=alice",
  ])
    await f.call("/api/ai/admin" + path, { expected: 403 });
});
