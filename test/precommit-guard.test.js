import assert from "node:assert/strict";
import test from "node:test";
import { blockedPathReason, scanText } from "../scripts/precommit-guard.mjs";

test("precommit guard blocks private local paths", () => {
  assert.match(blockedPathReason("AGENTS.md"), /local\/private/);
  assert.equal(blockedPathReason("tasks/todo/plan.md"), undefined);
  assert.match(blockedPathReason(".dogfood-memory/jumpybrain.json"), /private\/generated/);
  assert.match(blockedPathReason(".env.local"), /environment files/);
  assert.equal(blockedPathReason(".env.example"), undefined);
});

test("precommit guard flags likely secrets and personal deployment URLs", () => {
  const findings = scanText("deploy.md", [
    "JUMPYBRAIN_SERVER_API_KEYS=super-real-token-12345",
    "https://coolify.juttu.co/project/example",
    "-----BEGIN PRIVATE KEY-----",
  ].join("\n"));

  assert.deepEqual(findings.map((finding) => finding.line), [1, 2, 3]);
  assert.match(findings[0].reason, /possible committed secret assignment/);
  assert.match(findings[1].reason, /personal Coolify/);
  assert.match(findings[2].reason, /private key/);
});

test("precommit guard flags public operational breadcrumbs in task logs", () => {
  const findings = scanText("tasks/done/tasks-cloud.md", [
    "Deployed to VPS 89.167.65.196 with root@89.167.65.196.",
    "Created SSH key at ~/.ssh/jumpybrain-coolify-server.",
    "Allowed placeholder root@<server-ip>, ~/.ssh/..., and localhost 127.0.0.1 examples.",
  ].join("\n"));

  assert.deepEqual(findings.map((finding) => finding.line), [1, 1, 2]);
  assert.match(findings[0].reason, /root SSH login/);
  assert.match(findings[1].reason, /public IPv4/);
  assert.match(findings[2].reason, /SSH key path/);
});
