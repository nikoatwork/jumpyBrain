import assert from "node:assert/strict";
import test from "node:test";

import { numberArg, parseArgs, stringArg, stringListArg } from "../dist/cli/args.js";
import { runMemoryCommand } from "../dist/cli/memory-commands.js";
import { resolveCliTarget } from "../dist/cli/targets.js";

test("CLI parser keeps positionals, accumulates repeated flags and reads string/list/number helpers", () => {
  assert.deepEqual(parseArgs(["a", "b c"]), { _: ["a", "b c"] });
  const parsed = parseArgs(["remember", "--tag", "one", "--tag", "two", "--json"]);
  assert.deepEqual([parsed._, parsed.tag, parsed.json], [["remember"], ["one", "two"], true]);
  const generic = parseArgs(["--key", "first", "--key", "second"]);
  assert.equal(stringArg(generic, "key"), "first");
  assert.deepEqual(stringListArg(generic, "key"), ["first", "second"]);
  assert.equal(stringArg(generic, "missing", "fallback"), "fallback");
  assert.equal(stringArg(generic, "missing", false), "");
  assert.equal(numberArg({ _: [], limit: "42" }, "limit", 5), 42);
  for (const value of ["0", "-3", "1.5", "ten"]) assert.throws(() => numberArg({ _: [], limit: value }, "limit", 5), /--limit must be a positive integer/);
});

test("bounded reads name the flag for a bare phrase instead of rejecting it opaquely", () => {
  assert.throws(() => parseArgs(["recall", "what did we decide"]), /Pass the text with --query "what did we decide"/);
  assert.throws(() => parseArgs(["search", "--limit", "3", "releases"]), /Pass the text with --query "releases"/);
  assert.throws(() => parseArgs(["expand", "mem_1"]), /Pass the memory with --id <id>/);
});

test("process rejects repeated apply before last-flag coercion", () => {
  for (const command of [["process"], ["run", "memory:process"]]) {
    for (const flags of [["--apply", "false", "--apply"], ["--apply", "--apply"], ["--apply=false", "--apply"], ["--apply=true", "--apply=true"]]) {
      assert.throws(() => parseArgs([...command, "--mode", "lint", ...flags]), /--apply must not be repeated/);
    }
    assert.equal(parseArgs([...command, "--apply", "false"]).apply, "false");
    assert.equal(parseArgs([...command, "--apply"]).apply, true);
  }
});

test("invalid retrieval depth is explained before local engine or remote credentials are touched", async () => {
  const noTransport = new Proxy({}, { get(_target, key) { assert.fail(`invalid input must not access local transport: ${String(key)}`); } });
  for (const command of ["search", "recall"]) for (const compact of [false, true]) for (const target of [{ root: "/unused-root" }, { "target-url": "https://brain.example" }]) {
    await assert.rejects(runMemoryCommand(command, { ...target, query: "anything", depth: "sideways", ...(compact ? { compact: true } : {}) }, noTransport), /Invalid --depth 'sideways'\. Use one of: shallow, normal, deep/);
  }
});

test("CLI target selectors: one selector only, equivalent remote flags, flag-specific empty errors, discovery fallback", () => {
  for (const flag of ["target-url", "remote-url"]) assert.throws(() => resolveCliTarget({ root: "/r", [flag]: "https://b.example" }), /only one target selector/);
  assert.throws(() => resolveCliTarget({ "target-url": "https://b.example", "remote-url": "https://b.example" }), /only one target selector/);
  assert.deepEqual(resolveCliTarget({ "target-url": "https://b.example" }), resolveCliTarget({ "remote-url": "https://b.example" }));
  for (const key of ["target-url", "remote-url", "root"]) for (const value of ["", "   ", true, []]) {
    assert.throws(() => resolveCliTarget({ [key]: value }), new RegExp(`--${key} (must not be empty|requires a value)`));
  }
  assert.deepEqual(resolveCliTarget({}, { allowDiscovery: true }), { kind: "local", source: "recipe-discovery" });
  assert.deepEqual(resolveCliTarget({ root: " /r " }, { allowDiscovery: true }), { kind: "local", root: "/r", source: "flag" });
});
