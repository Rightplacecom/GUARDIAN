"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { isValidInspection } = require("../extension/validation.js");

const validPayload = {
  decision: "BLOCKED",
  risk_score: 100,
  category: "PASSWORD",
  confidence: 0.95,
  findings: [{
    category: "PASSWORD",
    severity: "CRITICAL",
    action: "BLOCK",
    reason: "Password-like credential detected."
  }],
  corrected_prompt: "password: [SENSITIVE_DATA]",
  redacted_prompt: "password: [SENSITIVE_DATA]"
};

test("accepts a well-formed inspection response without secret values", () => {
  assert.equal(isValidInspection(validPayload), true);
});

test("rejects malformed or secret-bearing API responses", () => {
  assert.equal(isValidInspection({ ...validPayload, risk_score: 101 }), false);
  assert.equal(isValidInspection({
    ...validPayload,
    findings: [{ ...validPayload.findings[0], value: "must-not-be-returned" }]
  }), false);
  assert.equal(isValidInspection({ ...validPayload, confidence: "high" }), false);
});

test("prevents duplicate concurrent submissions for one prompt field", () => {
  const context = {};
  const source = fs.readFileSync(
    path.join(__dirname, "..", "extension", "submission-gate.js"),
    "utf8"
  );
  vm.runInNewContext(source, context);
  const field = {};
  const gate = context.GuardianSubmissionGate;

  assert.equal(gate.enter(field), true);
  assert.equal(gate.enter(field), false);
  gate.leave(field);
  assert.equal(gate.enter(field), true);
  gate.leave(field);
});
