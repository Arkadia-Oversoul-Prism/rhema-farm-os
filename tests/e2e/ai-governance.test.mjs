import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "argon2";
import ExcelJS from "exceljs";
import { ADMIN, MANAGER, TEST_DATABASE_URL, createCookieClient, prepareDatabase, startApp, waitForApp } from "./harness.mjs";

const PORT = Number(process.env.AI_TEST_PORT || 3211);
const BASE = `http://127.0.0.1:${PORT}`;
const READ = "ai:data:read";
const WRITE = "ai:data:write";
const REDIRECT_URI = "https://clients.example/callback";

let app;
let db;
let admin;
let manager;
let daddyCookie;
let orgId;
let prestigeId;
let praiseId;
let daddyId;
let rab;
let clients = {};
let tokens = {};

function pkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function registerClient(name) {
  const response = await fetch(`${BASE}/api/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT_URI] })
  });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  return body;
}

async function authorize(cookie, clientId, scope = `${READ} ${WRITE}`) {
  const { verifier, challenge } = pkce();
  const consent = await cookie.json("POST", "/api/oauth/authorize", {
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    scope,
    state: "state-1"
  });
  assert.equal(consent.status, 200, JSON.stringify(consent.data));
  const tokenResponse = await fetch(`${BASE}/api/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: consent.data.code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      client_id: clientId
    })
  });
  const token = await tokenResponse.json();
  assert.equal(tokenResponse.status, 200, JSON.stringify(token));
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    scopes: consent.data.scopes,
    writeAllowed: consent.data.writeAllowed
  };
}

async function mcp(accessToken, method, params) {
  const response = await fetch(`${BASE}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  let body = null;
  const text = await response.text();
  if (text) body = JSON.parse(text);
  return { status: response.status, body };
}

async function call(accessToken, name, args = {}) {
  const response = await mcp(accessToken, "tools/call", { name, arguments: args });
  assert.equal(response.status, 200, `HTTP ${response.status}: ${JSON.stringify(response.body)}`);
  const result = response.body?.result;
  assert.ok(result, JSON.stringify(response.body));
  const data = result.content?.[0]?.text ? JSON.parse(result.content[0].text) : null;
  return { isError: Boolean(result.isError), data, result };
}

function expectToolError(response, pattern) {
  assert.equal(response.isError, true, `expected a tool error, got ${JSON.stringify(response.data)}`);
  if (pattern) assert.match(JSON.stringify(response.data), pattern);
}

function expectToolOk(response) {
  assert.equal(response.isError, false, JSON.stringify(response.data));
  return response.data;
}

before(async () => {
  prepareDatabase();
  db = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  app = startApp({ port: PORT, env: { AI_TOKEN_SECRET: "ai-test-token-secret-that-is-at-least-32-characters" } });
  await waitForApp(BASE);

  admin = createCookieClient(BASE);
  manager = createCookieClient(BASE);
  daddyCookie = createCookieClient(BASE);
  const adminSignIn = await admin.signIn(ADMIN.email, ADMIN.password);
  assert.equal(adminSignIn.authenticated, true, `admin sign-in failed: ${app.getOutput().slice(-800)}`);
  const managerSignIn = await manager.signIn(MANAGER.email, MANAGER.password);
  assert.equal(managerSignIn.authenticated, true, "manager sign-in failed");

  const daddy = await admin.json("POST", "/api/users", {
    name: "Daddy",
    email: "daddy@test.local",
    password: "daddy-test-password-123",
    role: "EXECUTIVE"
  });
  assert.equal(daddy.status, 201, JSON.stringify(daddy.data));
  const daddySignIn = await daddyCookie.signIn("daddy@test.local", "daddy-test-password-123");
  assert.equal(daddySignIn.authenticated, true, "Daddy sign-in failed");

  const users = await admin.json("GET", "/api/users");
  assert.equal(users.status, 200);
  prestigeId = users.data.find((user) => user.email === ADMIN.email).id;
  praiseId = users.data.find((user) => user.email === MANAGER.email).id;
  daddyId = users.data.find((user) => user.email === "daddy@test.local").id;
  const organisation = await db.organisation.findFirstOrThrow();
  orgId = organisation.id;

  const divisions = await admin.json("GET", "/api/divisions");
  rab = divisions.data.find((division) => division.code === "RAB");

  for (const userId of [prestigeId, praiseId]) {
    const grant = await admin.json("POST", "/api/admin/ai-authorizations", {
      userId,
      scopes: [READ, WRITE],
      note: "Acceptance test grant"
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.data));
  }
  const daddyGrant = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: daddyId,
    scopes: [READ, WRITE]
  });
  assert.equal(daddyGrant.status, 403, "Daddy must never receive ai:data:write");

  clients.claude = await registerClient("Claude");
  clients.chatgpt = await registerClient("ChatGPT");
  clients.gemini = await registerClient("Gemini");
  clients.other = await registerClient("Other MCP Client");

  tokens.prestigeClaude = await authorize(admin, clients.claude.client_id);
  tokens.prestigeChatgpt = await authorize(admin, clients.chatgpt.client_id);
  tokens.praiseClaude = await authorize(manager, clients.claude.client_id);
  tokens.praiseChatgpt = await authorize(manager, clients.chatgpt.client_id);
  tokens.praiseGemini = await authorize(manager, clients.gemini.client_id);
  tokens.daddyClaude = await authorize(daddyCookie, clients.claude.client_id);
  tokens.daddyChatgpt = await authorize(daddyCookie, clients.chatgpt.client_id);
  assert.deepEqual(tokens.daddyClaude.scopes, [READ]);
  assert.equal(tokens.daddyClaude.writeAllowed, false);
});

after(async () => {
  app?.stop();
  await db?.$disconnect();
});

test("identity: the authenticated human is the actor and the AI platform is only the source", async () => {
  const metadata = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
  assert.equal(metadata.status, 200);
  const metadataBody = await metadata.json();
  assert.equal(metadataBody.issuer, BASE);
  assert.deepEqual(metadataBody.scopes_supported, [READ, WRITE]);
  assert.deepEqual(metadataBody.code_challenge_methods_supported, ["S256"]);

  const resource = await fetch(`${BASE}/.well-known/oauth-protected-resource`);
  assert.equal(resource.status, 200);
  const resourceBody = await resource.json();
  assert.equal(resourceBody.resource, `${BASE}/api/mcp`);

  const challenge = pkce().challenge;
  const consentQuery = new URLSearchParams({
    client_id: clients.claude.client_id,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: `${READ} ${WRITE}`,
    state: "page-state"
  });
  const consentPage = await admin.request(`/oauth/authorize?${consentQuery}`);
  assert.equal(consentPage.status, 200);
  assert.match(await consentPage.text(), /Approve connection/);
  const daddyConsent = await daddyCookie.request(`/oauth/authorize?${consentQuery}`);
  assert.equal(daddyConsent.status, 200);
  assert.match(await daddyConsent.text(), /read-only/i);

  for (const [label, token, clientName] of [
    ["Prestige Claude", tokens.prestigeClaude, "Claude"],
    ["Prestige ChatGPT", tokens.prestigeChatgpt, "ChatGPT"],
    ["Praise Claude", tokens.praiseClaude, "Claude"],
    ["Praise ChatGPT", tokens.praiseChatgpt, "ChatGPT"],
    ["Daddy Claude", tokens.daddyClaude, "Claude"],
    ["Daddy ChatGPT", tokens.daddyChatgpt, "ChatGPT"]
  ]) {
    const who = expectToolOk(await call(token.accessToken, "rhema_whoami"));
    const expectedId = label.startsWith("Prestige") ? prestigeId : label.startsWith("Praise") ? praiseId : daddyId;
    assert.equal(who.actor.id, expectedId, label);
    assert.equal(who.client.name, clientName, label);
    assert.equal(who.organisationId, orgId, label);
  }

  const prestigeClaude = expectToolOk(await call(tokens.prestigeClaude.accessToken, "rhema_whoami"));
  const prestigeChatgpt = expectToolOk(await call(tokens.prestigeChatgpt.accessToken, "rhema_whoami"));
  assert.equal(prestigeClaude.actor.id, prestigeChatgpt.actor.id);
  assert.notEqual(prestigeClaude.client.id, prestigeChatgpt.client.id);

  const praiseClaude = expectToolOk(await call(tokens.praiseClaude.accessToken, "rhema_whoami"));
  const praiseChatgpt = expectToolOk(await call(tokens.praiseChatgpt.accessToken, "rhema_whoami"));
  assert.equal(praiseClaude.actor.id, praiseChatgpt.actor.id);
  assert.equal(praiseClaude.aiWriteAuthorized, true);
});

test("identity: fabricated actor IDs are rejected and invalid tokens are refused", async () => {
  const fabricated = await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
    entity: "animal",
    actorId: prestigeId,
    values: { divisionId: rab.id, species: "RABBIT", tag: "FABRICATED-1" }
  });
  expectToolError(fabricated, /not accepted|authenticated human/i);

  const fabricatedUser = await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
    entity: "animal",
    userId: prestigeId,
    values: { divisionId: rab.id, species: "RABBIT", tag: "FABRICATED-2" }
  });
  expectToolError(fabricatedUser, /not accepted|authenticated human/i);

  assert.equal(await db.animal.count({ where: { tag: { startsWith: "FABRICATED" } } }), 0);

  const invalid = await mcp("not-a-valid-token", "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(invalid.status, 401);
});

test("writes: Prestige and Praise write through Claude and ChatGPT with the correct human actor", async () => {
  const prestigeCreate = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "AI-PC-1", sex: "FEMALE", ownerType: "COMPANY" }
    })
  );
  assert.equal(prestigeCreate.after.tag, "AI-PC-1");

  const prestigeUpdate = expectToolOk(
    await call(tokens.prestigeChatgpt.accessToken, "rhema_update_record", {
      entity: "animal",
      id: prestigeCreate.after.id,
      values: { name: "Created through Claude", forSale: true, price: 30000 }
    })
  );
  assert.equal(prestigeUpdate.after.name, "Created through Claude");

  const praiseCreate = expectToolOk(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "AI-PR-1", sex: "MALE", ownerType: "COMPANY" }
    })
  );
  const praiseUpdate = expectToolOk(
    await call(tokens.praiseChatgpt.accessToken, "rhema_update_record", {
      entity: "animal",
      id: praiseCreate.after.id,
      values: { name: "Praise updated through ChatGPT" }
    })
  );
  assert.equal(praiseUpdate.after.name, "Praise updated through ChatGPT");

  const geminiCreate = expectToolOk(
    await call(tokens.praiseGemini.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "AI-PR-GEMINI", sex: "FEMALE" }
    })
  );
  assert.equal(geminiCreate.after.tag, "AI-PR-GEMINI");

  const prestigeAnimal = await db.animal.findUniqueOrThrow({
    where: { divisionId_tag: { divisionId: rab.id, tag: "AI-PC-1" } }
  });
  assert.equal(prestigeAnimal.createdById, prestigeId);
  const praiseAnimal = await db.animal.findUniqueOrThrow({
    where: { divisionId_tag: { divisionId: rab.id, tag: "AI-PR-1" } }
  });
  assert.equal(praiseAnimal.createdById, praiseId);

  const visible = await admin.json("GET", `/api/animals?search=${encodeURIComponent("AI-PC-1")}`);
  assert.equal(visible.status, 200);
  assert.ok(visible.data.some((animal) => animal.id === prestigeAnimal.id), "the normal app must see the AI-created record");
});

test("audit: every AI write is attributed to the human with source, request and before/after evidence", async () => {
  const animal = await db.animal.findUniqueOrThrow({ where: { divisionId_tag: { divisionId: rab.id, tag: "AI-PC-1" } } });
  const createAudit = await db.auditEvent.findFirstOrThrow({
    where: { action: "animal.create", entityType: "Animal", entityId: animal.id }
  });
  assert.equal(createAudit.actorId, prestigeId);
  assert.equal(createAudit.source, `ai:client:${clients.claude.client_id}`);
  assert.ok(createAudit.requestId);
  assert.equal(createAudit.context.orgId, orgId);
  assert.equal(createAudit.context.aiClientName, "Claude");
  assert.equal(createAudit.context.aiClientId, clients.claude.client_id);

  const writeAudit = await db.auditEvent.findFirstOrThrow({
    where: { action: "ai.write.create", entityType: "Animal", entityId: animal.id }
  });
  assert.equal(writeAudit.actorId, prestigeId);
  assert.equal(writeAudit.requestId, createAudit.requestId);
  assert.equal(writeAudit.context.after.tag, "AI-PC-1");

  const updateAudit = await db.auditEvent.findFirstOrThrow({
    where: { action: "ai.write.update", entityType: "Animal", entityId: animal.id }
  });
  assert.equal(updateAudit.actorId, prestigeId);
  assert.equal(updateAudit.source, `ai:client:${clients.chatgpt.client_id}`);
  assert.equal(updateAudit.context.before.name, null);
  assert.equal(updateAudit.context.after.name, "Created through Claude");
});

test("Daddy is read-only through every AI client", async () => {
  const read = expectToolOk(await call(tokens.daddyClaude.accessToken, "rhema_list_records", { entity: "animal" }));
  assert.ok(Array.isArray(read));

  expectToolError(
    await call(tokens.daddyClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "DADDY-1" }
    }),
    /read-only|not allowed|forbidden/i
  );
  expectToolError(
    await call(tokens.daddyChatgpt.accessToken, "rhema_update_record", {
      entity: "animal",
      id: (await db.animal.findFirstOrThrow({ where: { tag: "AI-PC-1" } })).id,
      values: { name: "Daddy changed this" }
    }),
    /read-only|not allowed|forbidden/i
  );
  expectToolError(
    await call(tokens.daddyClaude.accessToken, "rhema_prepare_bulk_operation", {
      operations: [{ entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "DADDY-2" } }]
    }),
    /read-only|not allowed|forbidden/i
  );
  expectToolError(
    await call(tokens.daddyChatgpt.accessToken, "rhema_confirm_pending_operation", { pendingOperationId: "missing" }),
    /read-only|not allowed|forbidden/i
  );
  expectToolError(await call(tokens.daddyClaude.accessToken, "rhema_delete_record", { entity: "animal", id: "x" }), /unknown tool/i);
  expectToolError(
    await call(tokens.daddyClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      actorId: praiseId,
      values: { divisionId: rab.id, species: "RABBIT", tag: "DADDY-3" }
    }),
    /not accepted|authenticated human/i
  );

  const daddy = await db.user.findUniqueOrThrow({ where: { id: daddyId } });
  assert.equal(daddy.role, "EXECUTIVE");
  assert.equal(await db.aiAuthorization.count({ where: { userId: daddyId } }), 0);
  assert.equal(await db.animal.count({ where: { tag: { startsWith: "DADDY-" } } }), 0);

  const daddySessionCreate = await daddyCookie.json("POST", "/api/animals", {
    divisionId: rab.id,
    species: "RABBIT",
    tag: "DADDY-SESSION"
  });
  assert.equal(daddySessionCreate.status, 403);
  const daddySessionRead = await daddyCookie.json("GET", "/api/finance/transactions");
  assert.equal(daddySessionRead.status, 200);
});

test("business boundaries: AI write never becomes ADMIN, finance or recipe access", async () => {
  expectToolError(await call(tokens.praiseClaude.accessToken, "rhema_list_records", { entity: "finance_transaction" }), /permit|forbidden/i);
  expectToolError(await call(tokens.praiseClaude.accessToken, "rhema_list_records", { entity: "recipe" }), /permit|forbidden/i);
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "finance_transaction",
      values: { type: "EXPENSE", amount: 10, occurredAt: "2026-12-01", description: "AI finance" }
    }),
    /permit|forbidden|not allowed/i
  );
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "division",
      values: { name: "AI Division", code: "AID" }
    }),
    /permit|forbidden|not allowed|cannot be written/i
  );

  const newDivision = await admin.json("POST", "/api/divisions", { name: "Poultry", code: "POU" });
  assert.equal(newDivision.status, 201, JSON.stringify(newDivision.data));
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: newDivision.data.id, species: "POULTRY", tag: "POU-1" }
    }),
    /division|permission|access/i
  );
  const prestigePoultry = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: newDivision.data.id, species: "POULTRY", tag: "POU-1" }
    })
  );
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_update_record", {
      entity: "animal",
      id: prestigePoultry.after.id,
      values: { name: "Praise crossed a division" }
    }),
    /division|permission|access/i
  );
});

test("division boundaries: inaccessible locations and finished stock cannot be referenced", async () => {
  const division = await admin.json("POST", "/api/divisions", { name: "Poultry Boundary", code: "POB" });
  assert.equal(division.status, 201, JSON.stringify(division.data));
  const poultryLocation = await db.location.create({
    data: { divisionId: division.data.id, name: "Poultry Yard" }
  });
  const poultryFinished = await db.finishedGood.create({
    data: { orgId, divisionId: division.data.id, name: "Poultry Finished Stock" }
  });
  const rabLocation = await db.location.findFirst({ where: { divisionId: rab.id } }) ??
    await db.location.create({ data: { divisionId: rab.id, name: "Rabbit Yard" } });

  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "asset",
      values: { name: "Praise Poultry Asset", category: "EQUIPMENT", locationId: poultryLocation.id }
    }),
    /division|access|permission/i
  );
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_create_record", {
      entity: "product",
      values: { name: "Praise Poultry Product", category: "OTHER", price: 1, finishedGoodId: poultryFinished.id }
    }),
    /division|access|permission/i
  );

  const prestigePoultryAsset = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "asset",
      values: { name: "Prestige Poultry Asset", category: "EQUIPMENT", locationId: poultryLocation.id }
    })
  );
  assert.equal(prestigePoultryAsset.after.divisionId, division.data.id, "the asset division must be derived from its location");

  const prestigeRabAsset = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "asset",
      values: { name: "Prestige Rabbit Asset", category: "EQUIPMENT", locationId: rabLocation.id }
    })
  );
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_update_record", {
      entity: "asset",
      id: prestigeRabAsset.after.id,
      values: { locationId: poultryLocation.id }
    }),
    /division|access|permission/i
  );

  const prestigePoultryProduct = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "product",
      values: { name: "Prestige Poultry Product", category: "OTHER", price: 1, finishedGoodId: poultryFinished.id }
    })
  );
  assert.equal(prestigePoultryProduct.after.divisionId, division.data.id, "the product division must be derived from finished stock");

  const praiseProducts = expectToolOk(
    await call(tokens.praiseClaude.accessToken, "rhema_list_records", { entity: "product" })
  );
  assert.ok(!praiseProducts.some((row) => row.id === prestigePoultryProduct.after.id), "Praise must not list another division's product");

  const praiseAssets = expectToolOk(
    await call(tokens.praiseClaude.accessToken, "rhema_list_records", { entity: "asset" })
  );
  assert.ok(!praiseAssets.some((row) => row.id === prestigePoultryAsset.after.id), "Praise must not list another division's asset");
  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_get_record", { entity: "asset", id: prestigePoultryAsset.after.id }),
    /division|access|permission/i
  );

  const summary = await manager.json("GET", "/api/summary");
  assert.equal(summary.status, 200, JSON.stringify(summary.data));
  assert.ok(
    !summary.data.feed.finishedGoods.some((good) => good.id === poultryFinished.id),
    "finished-goods summary must respect division visibility"
  );
});

test("cross-organisation access is denied even with a valid AI token", async () => {
  const otherOrg = await db.organisation.create({ data: { name: "Second Farm", currency: "NGN" } });
  const otherUser = await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Other Manager",
      email: "other-manager@test.local",
      passwordHash: await hash("other-manager-password-123"),
      role: "OPERATIONS_MANAGER"
    }
  });
  await db.aiAuthorization.create({
    data: { userId: otherUser.id, orgId: otherOrg.id, scopes: [READ, WRITE], grantedById: prestigeId }
  });
  const otherCookie = createCookieClient(BASE);
  const signedIn = await otherCookie.signIn("other-manager@test.local", "other-manager-password-123");
  assert.equal(signedIn.authenticated, true);
  const otherToken = await authorize(otherCookie, clients.other.client_id);
  const who = expectToolOk(await call(otherToken.accessToken, "rhema_whoami"));
  assert.equal(who.actor.id, otherUser.id);

  expectToolError(
    await call(otherToken.accessToken, "rhema_list_records", { entity: "animal", filters: { divisionId: rab.id } }),
    /another organisation|access/i
  );
  expectToolError(
    await call(otherToken.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "CROSS-ORG" }
    }),
    /another organisation|access/i
  );
  const all = expectToolOk(await call(otherToken.accessToken, "rhema_list_records", { entity: "animal" }));
  assert.deepEqual(all, []);

  const localSupplier = await db.supplier.create({ data: { orgId, name: "Local Only Supplier" } });
  const localIngredient = await db.ingredient.create({ data: { orgId, name: "Local Only Ingredient" } });
  const localCustomer = await db.customer.create({ data: { orgId, name: "Local Only Customer" } });
  const localRecipe = await db.recipe.create({
      data: { orgId, name: "Local Only Recipe", version: 1, createdById: prestigeId }
    });
  const otherSupplier = await db.supplier.create({ data: { orgId: otherOrg.id, name: "Other Only Supplier" } });
  const otherIngredient = await db.ingredient.create({ data: { orgId: otherOrg.id, name: "Other Only Ingredient" } });
  const otherCustomer = await db.customer.create({ data: { orgId: otherOrg.id, name: "Other Only Customer" } });
  const otherRecipe = await db.recipe.create({
      data: { orgId: otherOrg.id, name: "Other Only Recipe", version: 1, createdById: otherUser.id }
    });
  await db.auditEvent.create({
    data: { orgId: otherOrg.id, actorId: otherUser.id, action: "test.other", entityType: "Test", entityId: "other" }
  });

  const suppliers = expectToolOk(await call(otherToken.accessToken, "rhema_list_records", { entity: "supplier" }));
  assert.ok(suppliers.some((row) => row.id === otherSupplier.id));
  assert.ok(!suppliers.some((row) => row.id === localSupplier.id), "suppliers must not leak across organisations");
  const ingredients = expectToolOk(await call(otherToken.accessToken, "rhema_list_records", { entity: "ingredient" }));
  assert.ok(ingredients.some((row) => row.id === otherIngredient.id));
  assert.ok(!ingredients.some((row) => row.id === localIngredient.id), "ingredients must not leak across organisations");
  const customers = expectToolOk(await call(otherToken.accessToken, "rhema_list_records", { entity: "customer" }));
  assert.ok(customers.some((row) => row.id === otherCustomer.id));
  assert.ok(!customers.some((row) => row.id === localCustomer.id), "customers must not leak across organisations");

  for (const [entityName, localId, otherId] of [
    ["supplier", localSupplier.id, otherSupplier.id],
    ["ingredient", localIngredient.id, otherIngredient.id],
    ["customer", localCustomer.id, otherCustomer.id]
  ]) {
    const otherRead = expectToolOk(await call(otherToken.accessToken, "rhema_get_record", { entity: entityName, id: otherId }));
    assert.equal(otherRead.id, otherId, `${entityName} must be readable inside its own organisation`);
    expectToolError(
      await call(otherToken.accessToken, "rhema_get_record", { entity: entityName, id: localId }),
      /not found|another organisation|access/i
    );
  }

  const otherAdminUser = await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Other Admin",
      email: "other-admin@test.local",
      passwordHash: await hash("other-admin-password-123"),
      role: "ADMIN"
    }
  });
  await db.aiAuthorization.create({
    data: { userId: otherAdminUser.id, orgId: otherOrg.id, scopes: [READ, WRITE], grantedById: prestigeId }
  });
  const otherAdminCookie = createCookieClient(BASE);
  await otherAdminCookie.signIn("other-admin@test.local", "other-admin-password-123");
  const otherAdminToken = await authorize(otherAdminCookie, clients.other.client_id);
  const otherRecipeRead = expectToolOk(
    await call(otherAdminToken.accessToken, "rhema_get_record", { entity: "recipe", id: otherRecipe.id })
  );
  assert.equal(otherRecipeRead.id, otherRecipe.id);
  expectToolError(
    await call(otherAdminToken.accessToken, "rhema_get_record", { entity: "recipe", id: localRecipe.id }),
    /not found|another organisation|access/i
  );
  const recipes = expectToolOk(await call(otherAdminToken.accessToken, "rhema_list_records", { entity: "recipe" }));
  assert.ok(recipes.some((row) => row.id === otherRecipe.id));
  assert.ok(!recipes.some((row) => row.id === localRecipe.id), "recipes must not leak across organisations");
  const audits = expectToolOk(await call(otherAdminToken.accessToken, "rhema_list_records", { entity: "audit_event" }));
  assert.ok(audits.every((event) => event.orgId === otherOrg.id), "audit reads must be organisation scoped");
  assert.ok(!audits.some((event) => event.action === "animal.create" && event.orgId === orgId));
});

test("bulk operations require a human confirmation, cannot be transferred and are one-time", async () => {
  const prepared = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_bulk_operation", {
      operations: [
        { entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "BULK-1" } },
        { entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "BULK-2" } }
      ],
      summary: "Two approved animals"
    })
  );
  assert.equal(prepared.status, "PENDING");
  assert.equal(prepared.preview.summary.create, 2);

  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    }),
    /human must review|confirm/i
  );

  const confirmed = await admin.json("POST", `/api/ai/pending/${prepared.id}/confirm`);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.equal(confirmed.data.status, "CONFIRMED");

  const transfer = await manager.json("POST", `/api/ai/pending/${prepared.id}/confirm`);
  assert.equal(transfer.status, 403, "a confirmation cannot be transferred to another user");

  expectToolError(
    await call(tokens.praiseClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    }),
    /another account|belongs/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: "0".repeat(64)
    }),
    /hash|does not match/i
  );

  const committed = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    })
  );
  assert.equal(committed.replayed, false);
  assert.equal(await db.animal.count({ where: { tag: { in: ["BULK-1", "BULK-2"] } } }), 2);

  const replay = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    })
  );
  assert.equal(replay.replayed, true);
  assert.equal(await db.animal.count({ where: { tag: { in: ["BULK-1", "BULK-2"] } } }), 2);

  const reuse = await admin.json("POST", `/api/ai/pending/${prepared.id}/confirm`);
  assert.equal(reuse.status, 409);
});

test("expired confirmations and changed previews cannot commit", async () => {
  const expired = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_bulk_operation", {
      operations: [{ entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "EXPIRED-1" } }]
    })
  );
  const expiredConfirm = await admin.json("POST", `/api/ai/pending/${expired.id}/confirm`);
  assert.equal(expiredConfirm.status, 200);
  await db.aiPendingOperation.update({
    where: { id: expired.id },
    data: { confirmationExpiresAt: new Date(Date.now() - 1000) }
  });
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: expired.id,
      previewHash: expired.previewHash
    }),
    /expired/i
  );
  assert.equal(await db.animal.count({ where: { tag: "EXPIRED-1" } }), 0);

  const tampered = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_bulk_operation", {
      operations: [{ entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "TAMPER-1" } }]
    })
  );
  const tamperedConfirm = await admin.json("POST", `/api/ai/pending/${tampered.id}/confirm`);
  assert.equal(tamperedConfirm.status, 200);
  const preview = tampered.preview;
  preview.rows[0].values.tag = "TAMPER-2";
  await db.aiPendingOperation.update({ where: { id: tampered.id }, data: { preview } });
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: tampered.id,
      previewHash: tampered.previewHash
    }),
    /changed after confirmation|does not match/i
  );
  assert.equal(await db.animal.count({ where: { tag: { in: ["TAMPER-1", "TAMPER-2"] } } }), 0);
});

test("Excel import: inspect, validate, confirm, commit and preserve provenance", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Animals");
  sheet.addRow(["divisionCode", "tag", "species", "sex", "name", "forSale"]);
  sheet.addRow(["RAB", "IMP-1", "RABBIT", "FEMALE", "Imported One", true]);
  sheet.addRow(["RAB", "", "RABBIT", "FEMALE", "Missing Tag", true]);
  sheet.addRow(["RAB", "IMP-1", "RABBIT", "FEMALE", "Duplicate", true]);
  sheet.addRow(["RAB", "AI-PC-1", "RABBIT", "FEMALE", "Existing", true]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

  const form = new FormData();
  form.set("file", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "animals.xlsx");
  form.set("entity", "animal");
  form.set("idempotencyKey", "import-acceptance-1");
  const uploadResponse = await fetch(`${BASE}/api/ai/imports`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}` },
    body: form
  });
  const upload = await uploadResponse.json();
  assert.equal(uploadResponse.status, 201, JSON.stringify(upload));

  const inspection = expectToolOk(await call(tokens.prestigeClaude.accessToken, "rhema_inspect_import", { batchId: upload.batchId }));
  assert.ok(inspection.sheets.some((item) => item.name === "Animals" && item.headers.includes("tag")));

  const prepared = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_import", {
      batchId: upload.batchId,
      sheetName: "Animals",
      mapping: {
        divisionCode: "divisionCode",
        tag: "tag",
        species: "species",
        sex: "sex",
        name: "name",
        forSale: "forSale"
      }
    })
  );
  assert.equal(prepared.preview.summary.create, 1);
  assert.equal(prepared.preview.summary.skip, 1);
  assert.equal(prepared.preview.summary.error, 2);

  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    }),
    /human must review|confirm/i
  );

  const confirmed = await admin.json("POST", `/api/ai/pending/${prepared.id}/confirm`);
  assert.equal(confirmed.status, 200);
  const committed = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    })
  );
  assert.equal(committed.replayed, false);
  assert.equal(await db.animal.count({ where: { tag: "IMP-1" } }), 1);
  assert.equal(await db.animal.count({ where: { tag: "" } }), 0);

  const status = expectToolOk(await call(tokens.prestigeClaude.accessToken, "rhema_import_status", { batchId: upload.batchId }));
  assert.equal(status.batch.status, "COMMITTED");
  assert.equal(status.batch.originalFilename, "animals.xlsx");
  assert.equal(status.batch.fileHash, upload.fileHash);
  assert.equal(status.rows.filter((row) => row.status === "ERROR").length, 2);
  assert.equal(status.rows.filter((row) => row.status === "SKIP").length, 1);
  assert.ok(status.audit.some((event) => event.action === "ai.operation.commit"));

  const files = readdirSync(app.importRoot).filter((name) => name.endsWith(".xlsx"));
  assert.equal(files.length, 1, "the original workbook must be preserved");
  const stored = readFileSync(`${app.importRoot}/${files[0]}`);
  assert.equal(createHash("sha256").update(stored).digest("hex"), upload.fileHash);

  const duplicateForm = new FormData();
  duplicateForm.set("file", new Blob([buffer]), "animals.xlsx");
  duplicateForm.set("entity", "animal");
  duplicateForm.set("idempotencyKey", "import-acceptance-1");
  const duplicateResponse = await fetch(`${BASE}/api/ai/imports`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}` },
    body: duplicateForm
  });
  const duplicate = await duplicateResponse.json();
  assert.equal(duplicate.replay, true);
  assert.equal(duplicate.batchId, upload.batchId);
  const duplicatePrepare = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_import", {
      batchId: upload.batchId,
      sheetName: "Animals",
      mapping: { divisionCode: "divisionCode", tag: "tag", species: "species" }
    })
  );
  assert.equal(duplicatePrepare.status, "COMMITTED");
  assert.equal(await db.animal.count({ where: { tag: "IMP-1" } }), 1, "a duplicate import must not create another record");
});

test("revoking the AI-write grant after confirmation still blocks the commit", async () => {
  const operator = await admin.json("POST", "/api/users", {
    name: "Grant Race",
    email: "grant-race@test.local",
    password: "grant-race-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id]
  });
  assert.equal(operator.status, 201);
  const grant = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: operator.data.id,
    scopes: [READ, WRITE]
  });
  assert.equal(grant.status, 201);
  const cookie = createCookieClient(BASE);
  await cookie.signIn("grant-race@test.local", "grant-race-password-123");
  const token = await authorize(cookie, clients.other.client_id);

  const prepared = expectToolOk(
    await call(token.accessToken, "rhema_prepare_bulk_operation", {
      operations: [{ entity: "animal", action: "create", values: { divisionId: rab.id, species: "RABBIT", tag: "RACE-1" } }]
    })
  );
  const confirmed = await cookie.json("POST", `/api/ai/pending/${prepared.id}/confirm`);
  assert.equal(confirmed.status, 200);

  const revoke = await admin.json("DELETE", `/api/admin/ai-authorizations/${operator.data.id}`);
  assert.equal(revoke.status, 200);
  expectToolOk(await call(token.accessToken, "rhema_whoami"));
  expectToolError(
    await call(token.accessToken, "rhema_confirm_pending_operation", {
      pendingOperationId: prepared.id,
      previewHash: prepared.previewHash
    }),
    /no longer active|forbidden|authorization/i
  );
  assert.equal(await db.animal.count({ where: { tag: "RACE-1" } }), 0);
});

test("inactive users and revoked grants are denied", async () => {
  const inactive = await admin.json("POST", "/api/users", {
    name: "Inactive Operator",
    email: "inactive@test.local",
    password: "inactive-test-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id]
  });
  assert.equal(inactive.status, 201);
  const inactiveGrant = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: inactive.data.id,
    scopes: [READ, WRITE]
  });
  assert.equal(inactiveGrant.status, 201);
  const inactiveCookie = createCookieClient(BASE);
  await inactiveCookie.signIn("inactive@test.local", "inactive-test-password-123");
  const inactiveToken = await authorize(inactiveCookie, clients.other.client_id);
  expectToolOk(await call(inactiveToken.accessToken, "rhema_whoami"));
  await db.user.update({ where: { id: inactive.data.id }, data: { isActive: false } });
  const denied = await mcp(inactiveToken.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(denied.status, 401);

  const revoke = await admin.json("DELETE", `/api/admin/ai-authorizations/${praiseId}?revokeConnections=true`);
  assert.equal(revoke.status, 200, JSON.stringify(revoke.data));
  const revoked = await mcp(tokens.praiseClaude.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(revoked.status, 401);
  const revokedWrite = await mcp(tokens.praiseChatgpt.accessToken, "tools/call", {
    name: "rhema_create_record",
    arguments: { entity: "animal", values: { divisionId: rab.id, species: "RABBIT", tag: "REVOKED-1" } }
  });
  assert.equal(revokedWrite.status, 401);
  assert.equal(await db.animal.count({ where: { tag: "REVOKED-1" } }), 0);
});

test("OAuth consent is explicit, scoped and re-consent revokes older tokens", async () => {
  const client = await registerClient("Consent Test");
  const readOnly = await authorize(admin, client.client_id, READ);
  assert.deepEqual(readOnly.scopes, [READ], "a read-only request must not silently gain ai:data:write");

  expectToolError(
    await call(readOnly.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "CONSENT-RO-1" }
    }),
    /ai:data:write|write|forbidden/i
  );

  const write = await authorize(admin, client.client_id, `${READ} ${WRITE}`);
  assert.deepEqual(write.scopes, [READ, WRITE]);
  expectToolOk(
    await call(write.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "CONSENT-RW-1" }
    })
  );

  const readOnlyAgain = await authorize(admin, client.client_id, READ);
  const oldToken = await mcp(write.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(oldToken.status, 401, "re-consent must invalidate tokens issued under the old scope");
  expectToolError(
    await call(readOnlyAgain.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "CONSENT-RO-2" }
    }),
    /ai:data:write|write|forbidden/i
  );

  const praiseReadOnly = await authorize(manager, client.client_id, READ);
  assert.deepEqual(praiseReadOnly.scopes, [READ]);
  expectToolError(
    await call(praiseReadOnly.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "CONSENT-PRAISE-RO" }
    }),
    /ai:data:write|write|forbidden/i
  );
});

test("token and connection revocation invalidate existing access", async () => {
  const client = await registerClient("Revocation Test");
  const token = await authorize(admin, client.client_id, `${READ} ${WRITE}`);
  const revoke = await fetch(`${BASE}/api/oauth/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: token.accessToken, token_type_hint: "access_token", client_id: client.client_id })
  });
  assert.equal(revoke.status, 200);
  const claims = JSON.parse(Buffer.from(token.accessToken.split(".")[1], "base64url").toString("utf8"));
  const stored = await db.aiAccessToken.findUnique({ where: { jti: claims.jti } });
  assert.ok(stored, "the issued access token must be tracked server-side");
  assert.ok(stored.revokedAt, "the revoke endpoint must mark the access token revoked");
  const revoked = await mcp(token.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(revoked.status, 401, "a revoked access token must not be accepted");

  const operator = await admin.json("POST", "/api/users", {
    name: "Connection Revoke",
    email: "connection-revoke@test.local",
    password: "connection-revoke-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id]
  });
  assert.equal(operator.status, 201);
  await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: operator.data.id,
    scopes: [READ, WRITE]
  });
  const cookie = createCookieClient(BASE);
  await cookie.signIn("connection-revoke@test.local", "connection-revoke-password-123");
  const operatorToken = await authorize(cookie, clients.other.client_id);
  const grant = await db.aiOAuthGrant.findFirstOrThrow({
    where: { userId: operator.data.id, clientId: clients.other.client_id }
  });
  const connectionRevoke = await admin.json("DELETE", `/api/admin/ai-connections/${grant.id}`);
  assert.equal(connectionRevoke.status, 200, JSON.stringify(connectionRevoke.data));
  const denied = await mcp(operatorToken.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(denied.status, 401, "revoking one connection must invalidate its access token");
});

test("oversized MCP requests are rejected before JSON parsing", async () => {
  const response = await fetch(`${BASE}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}`, "content-type": "application/json" },
    body: "{" + "x".repeat(2 * 1024 * 1024 + 1024) + "}"
  });
  assert.equal(response.status, 413);
});

test("regression: existing roles, normal workflows and read-only Daddy behaviour are preserved", async () => {
  const users = await admin.json("GET", "/api/users");
  assert.equal(users.status, 200);
  assert.equal(users.data.find((user) => user.id === prestigeId).role, "ADMIN");
  assert.equal(users.data.find((user) => user.id === praiseId).role, "OPERATIONS_MANAGER");
  assert.equal(users.data.find((user) => user.id === daddyId).role, "EXECUTIVE");

  const normal = await manager.json("POST", "/api/animals", {
    divisionId: rab.id,
    species: "RABBIT",
    tag: "NORMAL-1",
    ownerType: "COMPANY"
  });
  assert.equal(normal.status, 201, JSON.stringify(normal.data));
  const normalAudit = await db.auditEvent.findFirstOrThrow({
    where: { action: "animal.create", entityType: "Animal", entityId: normal.data.id }
  });
  assert.equal(normalAudit.source, null);
  assert.equal(normalAudit.actorId, praiseId);

  const daddyWrite = await daddyCookie.json("POST", "/api/animals", {
    divisionId: rab.id,
    species: "RABBIT",
    tag: "NORMAL-DADDY"
  });
  assert.equal(daddyWrite.status, 403);
  const daddyRead = await daddyCookie.json("GET", "/api/animals");
  assert.equal(daddyRead.status, 200);
});

test("organisation isolation: two organisations cannot cross-read or cross-write products, assets, finance, finished goods or stock", async () => {
  const otherOrg = await db.organisation.create({ data: { name: "Other AI Review Org", currency: "NGN" } });
  const otherDivision = await db.division.create({
    data: { orgId: otherOrg.id, name: "Other Division", code: "OTHER" }
  });
  const otherLocation = await db.location.create({
    data: { divisionId: otherDivision.id, name: "Other Store" }
  });
  const otherUser = await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Other Operator",
      email: "other-operator@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const otherProduct = await db.product.create({
    data: { orgId: otherOrg.id, name: "Other Product", category: "OTHER", price: 10 }
  });
  const otherFinished = await db.finishedGood.create({
    data: { orgId: otherOrg.id, name: "Other Finished Good", unit: "kg", divisionId: otherDivision.id }
  });
  const otherAsset = await db.asset.create({
    data: {
      orgId: otherOrg.id,
      divisionId: otherDivision.id,
      locationId: otherLocation.id,
      name: "Other Asset",
      category: "EQUIPMENT",
      createdById: otherUser.id
    }
  });
  const otherAccount = await db.financialAccount.create({ data: { name: "Other Account", kind: "BUSINESS" } });
  const otherTransaction = await db.transaction.create({
    data: {
      orgId: otherOrg.id,
      accountId: otherAccount.id,
      divisionId: otherDivision.id,
      type: "EXPENSE",
      amount: 12,
      occurredAt: new Date(),
      description: "Other organisation expense",
      recordedById: otherUser.id
    }
  });
  const otherMovement = await db.stockMovement.create({
    data: {
      orgId: otherOrg.id,
      kind: "FINISHED_IN",
      finishedGoodId: otherFinished.id,
      divisionId: otherDivision.id,
      quantity: 2,
      unit: "kg",
      recordedById: otherUser.id
    }
  });

  for (const entity of ["product", "asset", "finance_transaction", "finished_good", "stock_movement"]) {
    const listed = expectToolOk(
      await call(tokens.prestigeClaude.accessToken, "rhema_list_records", { entity })
    );
    const rows = Array.isArray(listed) ? listed : [];
    const ids = new Set(rows.map((row) => row.id));
    assert.ok(!ids.has(otherProduct.id), `${entity} leaked the other organisation's product`);
    assert.ok(!ids.has(otherAsset.id), `${entity} leaked the other organisation's asset`);
    assert.ok(!ids.has(otherTransaction.id), `${entity} leaked the other organisation's transaction`);
    assert.ok(!ids.has(otherFinished.id), `${entity} leaked the other organisation's finished good`);
    assert.ok(!ids.has(otherMovement.id), `${entity} leaked the other organisation's stock movement`);
  }

  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_get_record", { entity: "product", id: otherProduct.id }),
    /not found/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_get_record", { entity: "asset", id: otherAsset.id }),
    /not found/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_get_record", {
      entity: "finance_transaction",
      id: otherTransaction.id
    }),
    /not found/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_get_record", { entity: "finished_good", id: otherFinished.id }),
    /not found/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_update_record", {
      entity: "asset",
      id: otherAsset.id,
      values: { name: "Cross-org overwrite" }
    }),
    /not found/i
  );

  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "product",
      values: { name: "Cross-org product", category: "OTHER", price: 1, finishedGoodId: otherFinished.id }
    }),
    /finished stock not found/i
  );
  expectToolError(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "asset",
      values: { name: "Cross-org asset", category: "EQUIPMENT", locationId: otherLocation.id }
    }),
    /location not found/i
  );

  const ownProduct = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "product",
      values: { name: "Prestige Own Product", category: "OTHER", price: 1 }
    })
  );
  assert.equal(ownProduct.after.orgId, orgId, "a null-division product must still be owned by the authenticated organisation");

  const ownAsset = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "asset",
      values: { name: "Prestige Own Asset", category: "EQUIPMENT" }
    })
  );
  assert.equal(ownAsset.after.orgId, orgId, "a null-division asset must still be owned by the authenticated organisation");

  const daddyProducts = expectToolOk(
    await call(tokens.daddyClaude.accessToken, "rhema_list_records", { entity: "product" })
  );
  assert.ok(!daddyProducts.some((row) => row.id === otherProduct.id), "Daddy must not read another organisation's products");
  const daddyFinance = expectToolOk(
    await call(tokens.daddyClaude.accessToken, "rhema_list_records", { entity: "finance_transaction" })
  );
  assert.ok(!daddyFinance.some((row) => row.id === otherTransaction.id), "Daddy must not read another organisation's finance");
});
test("read boundaries: single-record and collection reads agree on relationship visibility", async () => {
  const suffix = Date.now().toString();
  const aqua = await db.division.findFirstOrThrow({ where: { orgId, code: "AQUA" } });
  const aquaLocation = await db.location.create({
    data: { divisionId: aqua.id, name: `Aqua Store ${suffix}` }
  });
  const rabLocation = await db.location.findFirst({ where: { divisionId: rab.id } }) ??
    await db.location.create({ data: { divisionId: rab.id, name: `Rabbit Store ${suffix}` } });

  const boundary = await admin.json("POST", "/api/users", {
    name: "Read Boundary Manager",
    email: `read-boundary-${suffix}@test.local`,
    password: "read-boundary-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id],
    canAccessFinance: true
  });
  assert.equal(boundary.status, 201, JSON.stringify(boundary.data));
  const boundaryUser = await db.user.findUniqueOrThrow({ where: { email: `read-boundary-${suffix}@test.local` } });
  const boundaryGrant = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: boundaryUser.id,
    scopes: [READ, WRITE]
  });
  assert.equal(boundaryGrant.status, 201, JSON.stringify(boundaryGrant.data));
  const boundaryCookie = createCookieClient(BASE);
  await boundaryCookie.signIn(`read-boundary-${suffix}@test.local`, "read-boundary-password-123");
  const boundaryToken = await authorize(boundaryCookie, clients.other.client_id);

  const aquaOperator = await admin.json("POST", "/api/users", {
    name: "Aqua Operator",
    email: `aqua-operator-${suffix}@test.local`,
    password: "aqua-operator-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [aqua.id]
  });
  assert.equal(aquaOperator.status, 201, JSON.stringify(aquaOperator.data));

  const otherOrg = await db.organisation.create({ data: { name: `Read Boundary Other ${suffix}` } });
  const otherDivision = await db.division.create({
    data: { orgId: otherOrg.id, name: "Other Read Division", code: `ORD${suffix}` }
  });
  const otherUser = await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Other Read User",
      email: `other-read-${suffix}@test.local`,
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });

  const productA = await db.product.create({
    data: { orgId, divisionId: rab.id, name: `Visible Product ${suffix}`, price: 10 }
  });
  const productB = await db.product.create({
    data: { orgId, divisionId: aqua.id, name: `Foreign Product ${suffix}`, price: 10 }
  });
  const otherProduct = await db.product.create({
    data: { orgId: otherOrg.id, name: `Other Org Product ${suffix}`, price: 10 }
  });

  const goodValid = await db.finishedGood.create({
    data: { orgId, divisionId: rab.id, name: `Visible Good ${suffix}`, unit: "kg", productId: productA.id }
  });
  const goodForeign = await db.finishedGood.create({
    data: { orgId, divisionId: rab.id, name: `Foreign Product Good ${suffix}`, unit: "kg", productId: productB.id }
  });
  const goodCrossOrg = await db.finishedGood.create({
    data: { orgId, divisionId: rab.id, name: `Cross Org Good ${suffix}`, unit: "kg", productId: otherProduct.id }
  });
  const goodNull = await db.finishedGood.create({
    data: { orgId, divisionId: null, name: `Null Division Good ${suffix}`, unit: "kg" }
  });
  const nullGoodMovement = await db.stockMovement.create({
    data: {
      orgId,
      kind: "FINISHED_IN",
      finishedGoodId: goodNull.id,
      divisionId: rab.id,
      quantity: 1,
      unit: "kg",
      recordedById: prestigeId
    }
  });

  const assetNull = await db.asset.create({
    data: { orgId, divisionId: null, name: `Shared Asset ${suffix}`, category: "EQUIPMENT", createdById: prestigeId }
  });
  const assetForeignLocation = await db.asset.create({
    data: {
      orgId,
      divisionId: null,
      locationId: aquaLocation.id,
      name: `Foreign Location Asset ${suffix}`,
      category: "EQUIPMENT",
      createdById: prestigeId
    }
  });
  const assetOther = await db.asset.create({
    data: { orgId: otherOrg.id, divisionId: otherDivision.id, name: `Other Org Asset ${suffix}`, category: "EQUIPMENT", createdById: otherUser.id }
  });
  const assetDivisionVisibleLocation = await db.asset.create({
    data: {
      orgId,
      divisionId: rab.id,
      locationId: rabLocation.id,
      name: `Division Asset Visible Location ${suffix}`,
      category: "EQUIPMENT",
      createdById: prestigeId
    }
  });
  const assetDivisionForeignLocation = await db.asset.create({
    data: {
      orgId,
      divisionId: rab.id,
      locationId: aquaLocation.id,
      name: `Division Asset Foreign Location ${suffix}`,
      category: "EQUIPMENT",
      createdById: prestigeId
    }
  });
  const assetNullVisibleLocation = await db.asset.create({
    data: {
      orgId,
      divisionId: null,
      locationId: rabLocation.id,
      name: `Null Division Asset Visible Location ${suffix}`,
      category: "EQUIPMENT",
      createdById: prestigeId
    }
  });

  const customerOrg = await db.customer.create({ data: { orgId, name: `Visible Customer ${suffix}` } });
  const supplierOrg = await db.supplier.create({ data: { orgId, name: `Visible Supplier ${suffix}` } });
  const customerOther = await db.customer.create({ data: { orgId: otherOrg.id, name: `Other Customer ${suffix}` } });
  const supplierOther = await db.supplier.create({ data: { orgId: otherOrg.id, name: `Other Supplier ${suffix}` } });

  const orderA = await db.order.create({
    data: { orderNumber: `RBA-${suffix}`, customerId: customerOrg.id, divisionId: rab.id, createdById: prestigeId }
  });
  const orderB = await db.order.create({
    data: { orderNumber: `RBB-${suffix}`, customerId: customerOrg.id, divisionId: aqua.id, createdById: prestigeId }
  });

  const unitA = await db.aquacultureUnit.create({
    data: { divisionId: rab.id, name: `Unit A ${suffix}`, type: "POND" }
  });
  const unitB = await db.aquacultureUnit.create({
    data: { divisionId: aqua.id, name: `Unit B ${suffix}`, type: "POND" }
  });
  const cycleA = await db.aquacultureCycle.create({
    data: { unitId: unitA.id, name: `Cycle A ${suffix}`, startedAt: new Date() }
  });
  const cycleB = await db.aquacultureCycle.create({
    data: { unitId: unitB.id, name: `Cycle B ${suffix}`, startedAt: new Date() }
  });
  const cohortA = await db.fishCohort.create({
    data: { cycleId: cycleA.id, label: `Cohort A ${suffix}`, quantity: 10, currentQuantity: 10 }
  });
  const cohortB = await db.fishCohort.create({
    data: { cycleId: cycleB.id, label: `Cohort B ${suffix}`, quantity: 10, currentQuantity: 10 }
  });

  const animalA = await db.animal.create({
    data: { divisionId: rab.id, species: "DOG", tag: `READ-ANIMAL-${suffix}`, status: "AVAILABLE" }
  });
  await db.orderItem.create({
    data: {
      orderId: orderA.id,
      animalId: animalA.id,
      productId: productB.id,
      cohortId: cohortB.id,
      description: "Foreign product and cohort",
      quantity: 1,
      unitPrice: 1,
      lineTotal: 1
    }
  });
  await db.orderItem.create({
    data: {
      orderId: orderA.id,
      animalId: animalA.id,
      productId: productA.id,
      cohortId: cohortA.id,
      description: "Visible product and cohort",
      quantity: 1,
      unitPrice: 1,
      lineTotal: 1
    }
  });

  const account = await db.financialAccount.create({ data: { name: `Read Account ${suffix}`, kind: "BUSINESS" } });
  const txValid = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "INCOME",
      amount: 10,
      occurredAt: new Date(),
      description: "Valid relationships",
      customerId: customerOrg.id,
      supplierId: supplierOrg.id,
      orderId: orderA.id,
      recordedById: prestigeId
    }
  });
  const txForeign = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "EXPENSE",
      amount: 10,
      occurredAt: new Date(),
      description: "Foreign relationships",
      customerId: customerOther.id,
      supplierId: supplierOther.id,
      orderId: orderB.id,
      recordedById: prestigeId
    }
  });
  const txNull = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: null,
      type: "EXPENSE",
      amount: 10,
      occurredAt: new Date(),
      description: "Organisation-wide transaction",
      orderId: orderA.id,
      recordedById: prestigeId
    }
  });
  const originalA = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "INCOME",
      amount: 5,
      occurredAt: new Date(),
      description: "Original A",
      recordedById: prestigeId
    }
  });
  const originalB = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: aqua.id,
      type: "INCOME",
      amount: 5,
      occurredAt: new Date(),
      description: "Original B",
      recordedById: prestigeId
    }
  });
  const reversalValid = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "EXPENSE",
      amount: 5,
      occurredAt: new Date(),
      description: "Valid reversal",
      reversesTransactionId: originalA.id,
      recordedById: prestigeId
    }
  });
  const reversalForeign = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "EXPENSE",
      amount: 5,
      occurredAt: new Date(),
      description: "Foreign reversal",
      reversesTransactionId: originalB.id,
      recordedById: prestigeId
    }
  });

  const aquaUserId = (await db.user.findUniqueOrThrow({ where: { email: `aqua-operator-${suffix}@test.local` } })).id;
  const taskForeign = await db.task.create({
    data: {
      divisionId: rab.id,
      title: `Foreign assignee ${suffix}`,
      assignedToId: aquaUserId,
      createdById: prestigeId
    }
  });
  const taskValid = await db.task.create({
    data: {
      divisionId: rab.id,
      title: `Valid assignee ${suffix}`,
      assignedToId: boundaryUser.id,
      createdById: prestigeId
    }
  });

  const goods = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_list_records", { entity: "finished_good" })
  );
  const goodForeignRow = goods.find((row) => row.id === goodForeign.id);
  const goodCrossOrgRow = goods.find((row) => row.id === goodCrossOrg.id);
  const goodValidRow = goods.find((row) => row.id === goodValid.id);
  assert.equal(goodForeignRow.productId, null, "list must hide a foreign product identifier");
  assert.equal(goodCrossOrgRow.productId, null, "list must hide a cross-organisation product identifier");
  assert.equal(goodValidRow.productId, productA.id, "list must keep a visible product identifier");
  assert.ok(!goods.some((row) => row.id === goodNull.id), "null-division finished goods stay restricted");

  assert.equal(
    expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finished_good", id: goodForeign.id })).productId,
    null,
    "get must hide a foreign product identifier"
  );
  assert.equal(
    expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finished_good", id: goodCrossOrg.id })).productId,
    null,
    "get must hide a cross-organisation product identifier"
  );
  assert.equal(
    expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finished_good", id: goodValid.id })).productId,
    productA.id,
    "get must keep a visible product identifier"
  );
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finished_good", id: goodNull.id }),
    /not found/i
  );
  const adminGoods = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_list_records", { entity: "finished_good" })
  );
  assert.ok(adminGoods.some((row) => row.id === goodNull.id), "org-wide actors can see null-division finished goods");
  expectToolOk(await call(tokens.prestigeClaude.accessToken, "rhema_get_record", { entity: "finished_good", id: goodNull.id }));
  const movements = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_list_records", { entity: "stock_movement" })
  );
  assert.ok(!movements.some((row) => row.id === nullGoodMovement.id), "null-division finished-good movements stay restricted");
  const adminMovements = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_list_records", { entity: "stock_movement" })
  );
  assert.ok(adminMovements.some((row) => row.id === nullGoodMovement.id), "org-wide actors can see null-division finished-good movements");

  const transactions = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_list_records", { entity: "finance_transaction" })
  );
  const validTxRow = transactions.find((row) => row.id === txValid.id);
  const foreignTxRow = transactions.find((row) => row.id === txForeign.id);
  const validReversalRow = transactions.find((row) => row.id === reversalValid.id);
  const foreignReversalRow = transactions.find((row) => row.id === reversalForeign.id);
  assert.equal(validTxRow.customerId, customerOrg.id);
  assert.equal(validTxRow.supplierId, supplierOrg.id);
  assert.equal(validTxRow.orderId, orderA.id);
  assert.equal(foreignTxRow.customerId, null, "list must hide a cross-organisation customer");
  assert.equal(foreignTxRow.supplierId, null, "list must hide a cross-organisation supplier");
  assert.equal(foreignTxRow.orderId, null, "list must hide a foreign-division order");
  assert.equal(validReversalRow.reversesTransactionId, originalA.id);
  assert.equal(foreignReversalRow.reversesTransactionId, null, "list must hide a foreign-division reversal");
  assert.ok(!transactions.some((row) => row.id === txNull.id), "null-division transactions stay restricted");

  const validTx = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finance_transaction", id: txValid.id })
  );
  const foreignTx = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finance_transaction", id: txForeign.id })
  );
  assert.equal(validTx.customerId, customerOrg.id);
  assert.equal(validTx.supplierId, supplierOrg.id);
  assert.equal(validTx.orderId, orderA.id);
  assert.equal(foreignTx.customerId, null);
  assert.equal(foreignTx.supplierId, null);
  assert.equal(foreignTx.orderId, null);
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "finance_transaction", id: txNull.id }),
    /not found/i
  );
  const adminTransactions = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_list_records", { entity: "finance_transaction" })
  );
  assert.ok(adminTransactions.some((row) => row.id === txNull.id), "org-wide actors can see null-division transactions");
  expectToolOk(await call(tokens.prestigeClaude.accessToken, "rhema_get_record", { entity: "finance_transaction", id: txNull.id }));

  const animal = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "animal", id: animalA.id })
  );
  const foreignItem = animal.orderItems.find((item) => item.description === "Foreign product and cohort");
  const visibleItem = animal.orderItems.find((item) => item.description === "Visible product and cohort");
  assert.equal(foreignItem.productId, null, "animal get must hide a foreign product identifier");
  assert.equal(foreignItem.cohortId, null, "animal get must hide a foreign cohort identifier");
  assert.equal(visibleItem.productId, productA.id);
  assert.equal(visibleItem.cohortId, cohortA.id);

  const assets = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_list_records", { entity: "asset" })
  );
  assert.ok(assets.some((row) => row.id === assetNull.id), "null-division null-location assets are visible");
  assert.ok(assets.some((row) => row.id === assetNullVisibleLocation.id), "null-division assets with a permitted location are visible");
  assert.ok(assets.some((row) => row.id === assetDivisionVisibleLocation.id), "own-division assets with a permitted location are visible");
  assert.ok(!assets.some((row) => row.id === assetForeignLocation.id), "foreign-location assets stay hidden");
  assert.ok(!assets.some((row) => row.id === assetDivisionForeignLocation.id), "own-division assets with a foreign location stay hidden");
  assert.ok(!assets.some((row) => row.id === assetOther.id), "cross-organisation assets stay hidden");

  const apiAssets = await boundaryCookie.json("GET", "/api/assets");
  assert.equal(apiAssets.status, 200);
  assert.ok(apiAssets.data.some((row) => row.id === assetDivisionVisibleLocation.id));
  assert.ok(!apiAssets.data.some((row) => row.id === assetDivisionForeignLocation.id));
  const filteredAssets = await boundaryCookie.json("GET", `/api/assets?divisionId=${rab.id}`);
  assert.equal(filteredAssets.status, 200);
  assert.ok(filteredAssets.data.some((row) => row.id === assetDivisionVisibleLocation.id));
  assert.ok(!filteredAssets.data.some((row) => row.id === assetDivisionForeignLocation.id), "the filtered path must hide a foreign location");
  assert.ok(!filteredAssets.data.some((row) => row.id === assetNullVisibleLocation.id), "a division filter must not return null-division assets");

  expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetNull.id }));
  expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetNullVisibleLocation.id }));
  expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetDivisionVisibleLocation.id }));
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetForeignLocation.id }),
    /not found|forbidden/i
  );
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetDivisionForeignLocation.id }),
    /not found|forbidden/i
  );
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_get_record", { entity: "asset", id: assetOther.id }),
    /not found/i
  );
  const updateVisible = await boundaryCookie.json("PATCH", `/api/assets/${assetDivisionVisibleLocation.id}`, {
    name: `Updated Visible Asset ${suffix}`
  });
  assert.equal(updateVisible.status, 200, JSON.stringify(updateVisible.data));
  const updateForeign = await boundaryCookie.json("PATCH", `/api/assets/${assetDivisionForeignLocation.id}`, {
    name: `Updated Foreign Asset ${suffix}`
  });
  assert.equal(updateForeign.status, 403, JSON.stringify(updateForeign.data));

  const tasks = expectToolOk(
    await call(boundaryToken.accessToken, "rhema_list_records", { entity: "task" })
  );
  assert.equal(tasks.find((row) => row.id === taskForeign.id).assignedToId, null, "list hides an ineligible assignee");
  assert.equal(tasks.find((row) => row.id === taskValid.id).assignedToId, boundaryUser.id, "list keeps an eligible assignee");
  assert.equal(
    expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "task", id: taskForeign.id })).assignedToId,
    null,
    "get hides an ineligible assignee"
  );
  assert.equal(
    expectToolOk(await call(boundaryToken.accessToken, "rhema_get_record", { entity: "task", id: taskValid.id })).assignedToId,
    boundaryUser.id,
    "get keeps an eligible assignee"
  );
  expectToolError(
    await call(boundaryToken.accessToken, "rhema_create_record", {
      entity: "task",
      values: { divisionId: rab.id, title: "Invalid assignee", assignedToId: aquaUserId }
    }),
    /write access/i
  );
  expectToolOk(
    await call(boundaryToken.accessToken, "rhema_create_record", {
      entity: "task",
      values: { divisionId: rab.id, title: "Valid assignee", assignedToId: boundaryUser.id }
    })
  );

  const nullTransaction = await boundaryCookie.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    amount: 1,
    occurredAt: "2026-01-01",
    description: "Division-scoped null transaction attempt"
  });
  assert.equal(nullTransaction.status, 403, JSON.stringify(nullTransaction.data));
  const nullReversal = await boundaryCookie.json("POST", `/api/finance/transactions/${txNull.id}/reverse`, {
    reason: "Division-scoped reversal attempt"
  });
  assert.equal(nullReversal.status, 404, JSON.stringify(nullReversal.data));
});


test("downgrading ai:data:write revokes write-scoped tokens and blocks refresh", async () => {
  const operator = await admin.json("POST", "/api/users", {
    name: "Downgrade Operator",
    email: "downgrade@test.local",
    password: "downgrade-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id]
  });
  assert.equal(operator.status, 201, JSON.stringify(operator.data));
  const grantResponse = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: operator.data.id,
    scopes: [READ, WRITE]
  });
  assert.equal(grantResponse.status, 201, JSON.stringify(grantResponse.data));

  const cookie = createCookieClient(BASE);
  await cookie.signIn("downgrade@test.local", "downgrade-password-123");
  const oldToken = await authorize(cookie, clients.claude.client_id);

  const downgrade = await admin.json("POST", "/api/admin/ai-authorizations", {
    userId: operator.data.id,
    scopes: [READ],
    note: "Downgrade test"
  });
  assert.equal(downgrade.status, 201, JSON.stringify(downgrade.data));

  const grant = await db.aiOAuthGrant.findFirstOrThrow({
    where: { userId: operator.data.id, clientId: clients.claude.client_id }
  });
  assert.deepEqual(grant.scopes, [READ], "the active connection must be narrowed to read-only");

  const oldAccess = await mcp(oldToken.accessToken, "tools/call", { name: "rhema_whoami", arguments: {} });
  assert.equal(oldAccess.status, 401, "an access token issued with write scope must be revoked");

  const refreshResponse = await fetch(`${BASE}/api/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: oldToken.refreshToken,
      client_id: clients.claude.client_id
    })
  });
  assert.equal(refreshResponse.status, 400, "a refresh token issued with write scope must be revoked");

  const readOnlyToken = await authorize(cookie, clients.claude.client_id, READ);
  assert.deepEqual(readOnlyToken.scopes, [READ]);
  expectToolError(
    await call(readOnlyToken.accessToken, "rhema_create_record", {
      entity: "animal",
      values: { divisionId: rab.id, species: "RABBIT", tag: "DOWNGRADE-WRITE" }
    }),
    /write|forbidden|not allowed/i
  );
});

test("oversized multipart imports return controlled 413 responses", async () => {
  for (const bytes of [10 * 1024 * 1024 + 1, 13 * 1024 * 1024]) {
    const form = new FormData();
    form.set(
      "file",
      new Blob([Buffer.alloc(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      "oversized.xlsx"
    );
    form.set("entity", "animal");
    form.set("idempotencyKey", `oversized-import-${bytes}`);
    const response = await fetch(`${BASE}/api/ai/imports`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}` },
      body: form
    });
    const text = await response.text();
    assert.equal(response.status, 413, `${bytes} bytes: HTTP ${response.status}: ${text}`);
  }
});

test("invalid workbooks are rejected before a batch or file is created", async () => {
  const beforeFiles = readdirSync(app.importRoot).length;
  const form = new FormData();
  form.set("file", new Blob([Buffer.from("this is not a workbook")], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "broken.xlsx");
  form.set("entity", "animal");
  form.set("idempotencyKey", "invalid-workbook-upload");
  const response = await fetch(`${BASE}/api/ai/imports`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}` },
    body: form
  });
  assert.equal(response.status, 400);
  assert.equal(await db.aiImportBatch.count({ where: { idempotencyKey: "invalid-workbook-upload" } }), 0);
  assert.equal(readdirSync(app.importRoot).length, beforeFiles);
});

test("finance review and reversal reject inaccessible relationships and sanitise responses", async () => {
  const suffix = Date.now().toString();
  const financeEmail = `finance-integrity-${suffix}@test.local`;
  const financeUserResponse = await admin.json("POST", "/api/users", {
    name: "Finance Integrity Operator",
    email: financeEmail,
    password: "finance-integrity-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id],
    canAccessFinance: true
  });
  assert.equal(financeUserResponse.status, 201, JSON.stringify(financeUserResponse.data));
  const financeCookie = createCookieClient(BASE);
  const financeSignIn = await financeCookie.signIn(financeEmail, "finance-integrity-password-123");
  assert.equal(financeSignIn.authenticated, true);
  const financeUser = await db.user.findUniqueOrThrow({ where: { email: financeEmail } });
  const adminUser = await db.user.findUniqueOrThrow({ where: { email: ADMIN.email } });
  const account = await db.financialAccount.findFirstOrThrow();

  const otherOrg = await db.organisation.create({ data: { name: `Finance Other ${suffix}` } });
  const otherDivision = await db.division.create({
    data: { orgId: otherOrg.id, name: "Finance Other Division", code: `FOD${suffix}` }
  });
  const otherUser = await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Finance Other User",
      email: `finance-other-${suffix}@test.local`,
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const foreignCustomer = await db.customer.create({ data: { orgId: otherOrg.id, name: `Foreign Finance Customer ${suffix}` } });
  const foreignSupplier = await db.supplier.create({ data: { orgId: otherOrg.id, name: `Foreign Finance Supplier ${suffix}` } });
  const foreignOrder = await db.order.create({
    data: {
      orderNumber: `FOR-${suffix}`,
      customerId: foreignCustomer.id,
      divisionId: otherDivision.id,
      createdById: otherUser.id
    }
  });
  const foreignSource = await db.transaction.create({
    data: {
      orgId: otherOrg.id,
      accountId: account.id,
      divisionId: otherDivision.id,
      type: "INCOME",
      amount: 3,
      occurredAt: new Date(),
      description: "Foreign source transaction",
      recordedById: otherUser.id
    }
  });

  const foreignLinked = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "EXPENSE",
      amount: 7,
      occurredAt: new Date(),
      description: "Foreign linked transaction",
      customerId: foreignCustomer.id,
      supplierId: foreignSupplier.id,
      orderId: foreignOrder.id,
      recordedById: otherUser.id
    }
  });
  const foreignReversal = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "EXPENSE",
      amount: 4,
      occurredAt: new Date(),
      description: "Foreign reversal identifiers",
      customerId: foreignCustomer.id,
      supplierId: foreignSupplier.id,
      orderId: foreignOrder.id,
      reversesTransactionId: foreignSource.id,
      recordedById: otherUser.id
    }
  });

  const visibleCustomer = await db.customer.create({ data: { orgId, name: `Visible Finance Customer ${suffix}` } });
  const visibleSupplier = await db.supplier.create({ data: { orgId, name: `Visible Finance Supplier ${suffix}` } });
  const visibleOrder = await db.order.create({
    data: {
      orderNumber: `VOR-${suffix}`,
      customerId: visibleCustomer.id,
      divisionId: rab.id,
      createdById: adminUser.id
    }
  });
  const validOriginal = await db.transaction.create({
    data: {
      orgId,
      accountId: account.id,
      divisionId: rab.id,
      type: "INCOME",
      amount: 9,
      occurredAt: new Date(),
      description: "Valid linked transaction",
      customerId: visibleCustomer.id,
      supplierId: visibleSupplier.id,
      orderId: visibleOrder.id,
      recordedById: adminUser.id
    }
  });

  const beforeOriginal = await db.transaction.findUniqueOrThrow({ where: { id: foreignLinked.id } });
  const beforeCount = await db.transaction.count();
  const beforeReverseAudit = await db.auditEvent.count({ where: { action: "finance.transaction.reverse" } });
  const rejected = await financeCookie.json("POST", `/api/finance/transactions/${foreignLinked.id}/reverse`, {
    reason: "Attempt hidden relationships"
  });
  assert.equal(rejected.status, 409, JSON.stringify(rejected.data));
  const afterOriginal = await db.transaction.findUniqueOrThrow({ where: { id: foreignLinked.id } });
  assert.equal(afterOriginal.customerId, beforeOriginal.customerId);
  assert.equal(afterOriginal.supplierId, beforeOriginal.supplierId);
  assert.equal(afterOriginal.orderId, beforeOriginal.orderId);
  assert.equal(afterOriginal.reviewStatus, beforeOriginal.reviewStatus);
  assert.equal(afterOriginal.createdAt.getTime(), beforeOriginal.createdAt.getTime());
  assert.equal(await db.transaction.count(), beforeCount, "a rejected reversal must not create a transaction");
  assert.equal(
    await db.auditEvent.count({ where: { action: "finance.transaction.reverse" } }),
    beforeReverseAudit,
    "a rejected reversal must not write a successful audit event"
  );

  const review = await admin.json("POST", `/api/finance/transactions/${foreignReversal.id}/review`, {
    reviewStatus: "DISPUTED",
    note: "Review hidden links"
  });
  assert.equal(review.status, 200, JSON.stringify(review.data));
  assert.equal(review.data.customerId, null, "review must hide a foreign customer");
  assert.equal(review.data.supplierId, null, "review must hide a foreign supplier");
  assert.equal(review.data.orderId, null, "review must hide a foreign order");
  assert.equal(review.data.reversesTransactionId, null, "review must hide a foreign reversal");
  assert.equal(review.data.recordedById, null, "review must hide a foreign recorder id");
  assert.equal(review.data.recordedBy, null, "review must hide a foreign recorder");
  assert.equal(review.data.reviewStatus, "DISPUTED");
  const reviewedRow = await db.transaction.findUniqueOrThrow({ where: { id: foreignReversal.id } });
  assert.equal(reviewedRow.customerId, foreignCustomer.id, "review must not alter relationship ownership");
  assert.equal(reviewedRow.supplierId, foreignSupplier.id, "review must not alter relationship ownership");
  assert.equal(reviewedRow.orderId, foreignOrder.id, "review must not alter relationship ownership");
  const reviewAudit = await db.auditEvent.findFirst({
    where: { action: "finance.transaction.review", entityId: foreignReversal.id }
  });
  assert.equal(reviewAudit?.actorId, adminUser.id);

  const valid = await financeCookie.json("POST", `/api/finance/transactions/${validOriginal.id}/reverse`, {
    reason: "Valid same-division reversal"
  });
  assert.equal(valid.status, 201, JSON.stringify(valid.data));
  assert.equal(valid.data.customerId, visibleCustomer.id, "a valid reversal must preserve the customer");
  assert.equal(valid.data.supplierId, visibleSupplier.id, "a valid reversal must preserve the supplier");
  assert.equal(valid.data.orderId, visibleOrder.id, "a valid reversal must preserve the order");
  assert.equal(valid.data.reversesTransactionId, validOriginal.id);
  assert.equal(valid.data.recordedById, financeUser.id);
  assert.equal(Object.hasOwn(valid.data, "customer"), false, "reversal response must not expose nested customer records");
  assert.equal(Object.hasOwn(valid.data, "supplier"), false, "reversal response must not expose nested supplier records");
  assert.equal(Object.hasOwn(valid.data, "order"), false, "reversal response must not expose nested order records");
  const reversalRow = await db.transaction.findUniqueOrThrow({ where: { id: valid.data.id } });
  assert.equal(reversalRow.customerId, visibleCustomer.id);
  assert.equal(reversalRow.supplierId, visibleSupplier.id);
  assert.equal(reversalRow.orderId, visibleOrder.id);
  assert.equal(reversalRow.reversesTransactionId, validOriginal.id);
  const reversalAudit = await db.auditEvent.findFirst({
    where: { action: "finance.transaction.reverse", entityId: reversalRow.id }
  });
  assert.equal(reversalAudit?.actorId, financeUser.id, "the reversal audit must name the human actor");
});

test("read-only executives cannot be task assignees", async () => {
  const suffix = Date.now().toString();
  const title = `Executive task ${suffix}`;
  const invalid = await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
    entity: "task",
    values: { divisionId: rab.id, title, assignedToId: daddyId }
  });
  expectToolError(invalid, /write access/i);
  assert.equal(await db.task.count({ where: { title } }), 0);

  const validTitle = `Valid task ${suffix}`;
  const valid = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_create_record", {
      entity: "task",
      values: { divisionId: rab.id, title: validTitle, assignedToId: praiseId }
    })
  );
  assert.ok(valid.after.id);

  const historical = await db.task.create({
    data: {
      divisionId: rab.id,
      title: `Historical executive task ${suffix}`,
      assignedToId: daddyId,
      createdById: prestigeId
    }
  });
  const listed = await admin.json("GET", "/api/tasks");
  assert.equal(listed.status, 200);
  assert.equal(listed.data.find((row) => row.id === historical.id)?.assignedToId, null);
  const complete = await daddyCookie.json("POST", `/api/tasks/${historical.id}/complete`);
  assert.equal(complete.status, 403);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Tasks");
  sheet.addRow(["divisionCode", "title", "assignedToEmail"]);
  sheet.addRow(["RAB", `Imported executive task ${suffix}`, "daddy@test.local"]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const form = new FormData();
  form.set("file", new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "tasks.xlsx");
  form.set("entity", "task");
  form.set("idempotencyKey", `task-import-${suffix}`);
  const uploadResponse = await fetch(`${BASE}/api/ai/imports`, {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.prestigeClaude.accessToken}` },
    body: form
  });
  const upload = await uploadResponse.json();
  assert.equal(uploadResponse.status, 201, JSON.stringify(upload));
  const prepared = expectToolOk(
    await call(tokens.prestigeClaude.accessToken, "rhema_prepare_import", {
      batchId: upload.batchId,
      sheetName: "Tasks",
      mapping: { divisionCode: "divisionCode", title: "title", assignedToEmail: "assignedToEmail" }
    })
  );
  assert.equal(prepared.preview.summary.error, 1);
  assert.match(JSON.stringify(prepared.preview.rows), /does not have write access/i);
  assert.equal(await db.task.count({ where: { title: `Imported executive task ${suffix}` } }), 0);
});
