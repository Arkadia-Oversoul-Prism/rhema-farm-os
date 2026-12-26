import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTIONS = readFileSync(path.join(process.cwd(), "src/app/actions.ts"), "utf8");
const FORMS = readFileSync(path.join(process.cwd(), "src/components/aquaculture/AquacultureForms.tsx"), "utf8");

function actionBlock(name: string): string {
  const start = ACTIONS.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} should exist`);
  const end = ACTIONS.indexOf("\nexport async function", start + 1);
  return ACTIONS.slice(start, end === -1 ? undefined : end);
}

test("the observation form lets the operator pick a cohort", () => {
  assert.match(FORMS, /<select id="obsCohort" name="cohortId"/);
});

test("the observation action passes cohortId through to the service", () => {
  const block = actionBlock("addObservationAction");
  assert.match(block, /cohortId:\s*text\(formData,\s*"cohortId"\)/);
});

test("the observation form preserves an explicit yes or no for pump and power", () => {
  assert.match(FORMS, /<select id="obsPump" name="pumpRunning"[\s\S]*?<option value="yes">Yes<\/option>[\s\S]*?<option value="no">No<\/option>/);
  assert.match(FORMS, /<select id="obsPower" name="powerAvailable"[\s\S]*?<option value="yes">Yes<\/option>[\s\S]*?<option value="no">No<\/option>/);
});

test("the flag helper delegates to explicit tri-state parsing", () => {
  assert.match(ACTIONS, /parseBooleanFlag\(form\.get\(key\)\)/);
  assert.doesNotMatch(ACTIONS, /=== "on" \|\|/, "the legacy on/true-only check must be gone");
});

test("incident and observation actions pass a cohort through", () => {
  assert.match(actionBlock("addIncidentAction"), /cohortId:\s*text\(formData,\s*"cohortId"\)/);
});
