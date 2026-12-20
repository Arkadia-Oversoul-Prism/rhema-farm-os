import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { ADMIN, MANAGER, createCookieClient, prepareDatabase, startApp, waitForApp } from "./harness.mjs";

const PORT = Number(process.env.ROLE_DIAGNOSTIC_PORT || 3224);
const BASE = `http://127.0.0.1:${PORT}`;

let app;

before(async () => {
  prepareDatabase();
  app = startApp({ port: PORT });
  await waitForApp(BASE);
});

after(() => {
  app?.stop();
});

test("the database-role diagnostic is admin-only and returns only the role", async () => {
  const anonymous = await fetch(`${BASE}/api/admin/database-role`);
  assert.equal(anonymous.status, 401);

  const manager = createCookieClient(BASE);
  assert.equal((await manager.signIn(MANAGER.email, MANAGER.password)).authenticated, true);
  assert.equal((await manager.json("GET", "/api/admin/database-role")).status, 403);

  const admin = createCookieClient(BASE);
  assert.equal((await admin.signIn(ADMIN.email, ADMIN.password)).authenticated, true);
  const response = await admin.json("GET", "/api/admin/database-role");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(typeof response.data.role, "string");
  assert.ok(response.data.role.length > 0);
  assert.deepEqual(Object.keys(response.data).sort(), ["checkedAt", "role"]);
  assert.ok(!Number.isNaN(Date.parse(response.data.checkedAt)));
});
