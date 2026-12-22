import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBooleanFlag } from "../../src/lib/forms";

test("yes maps to true", () => {
  assert.equal(parseBooleanFlag("yes"), true);
});

test("no maps to false", () => {
  assert.equal(parseBooleanFlag("no"), false);
});

test("true maps to true", () => {
  assert.equal(parseBooleanFlag("true"), true);
});

test("false maps to false", () => {
  assert.equal(parseBooleanFlag("false"), false);
});

test("checkbox on maps to true", () => {
  assert.equal(parseBooleanFlag("on"), true);
});

test("empty value maps to undefined", () => {
  assert.equal(parseBooleanFlag(""), undefined);
  assert.equal(parseBooleanFlag("   "), undefined);
});

test("absent value maps to undefined", () => {
  assert.equal(parseBooleanFlag(null), undefined);
  assert.equal(parseBooleanFlag(undefined), undefined);
});

test("invalid boolean input is rejected explicitly", () => {
  assert.throws(() => parseBooleanFlag("maybe"), /valid yes or no value/);
});
