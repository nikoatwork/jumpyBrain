import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createDreamHandoff, dreamScript } from "../dist/adapters/http-server/dream-handoff.js";

const now = new Date("2024-03-01T00:00:01Z");

test("Dream scope uses frozen inclusive UTC dates across month, leap-day and year boundaries", () => {
  for (const [time, from, to] of [
    ["2024-03-01T00:00:01Z", "2024-02-28", "2024-03-01"],
    ["2025-01-01T23:59:59Z", "2024-12-30", "2025-01-01"],
    ["2025-03-01T00:00:00Z", "2025-02-27", "2025-03-01"],
    ["2024-12-31T23:30:00-08:00", "2024-12-30", "2025-01-01"],
  ]) {
    const result = createDreamHandoff("https://brain.example", new Date(time));
    assert.equal(result.from, from);
    assert.equal(result.to, to);
    assert.match(result.prompt, new RegExp(`--from ${to} --days 3`));
  }
  for (const date of [new Date(NaN), new Date("0001-01-01"), new Date("+010000-01-01")]) {
    assert.throws(() => createDreamHandoff("https://brain.example", date), /UTC date/);
  }
});

test("Dream accepts only HTTP(S) origins, canonicalizes them, and rejects credential/path/command injection", () => {
  for (const [origin, target] of [
    ["https://Brain.Example:443/", "https://brain.example"],
    ["http://localhost:8123", "http://localhost:8123"],
    ["http://[::1]:8123", "http://[::1]:8123"],
    ["https://bücher.example", "https://xn--bcher-kva.example"],
    // A brain served under a reverse-proxy path prefix.
    ["https://brain.example/graph", "https://brain.example/graph"],
    ["https://Brain.Example/team/sherpa/", "https://brain.example/team/sherpa"],
  ]) {
    const result = createDreamHandoff(origin, now);
    assert.equal(result.target, target);
    const commands = result.prompt.split("\n").filter((line) => line.startsWith("jumpybrain "));
    assert.ok(commands.length > 0);
    for (const command of commands) assert.ok(command.includes(`--target-url '${target}'`));
  }
  for (const origin of [
    "", "null", "file:///tmp", "javascript:alert(1)", "//brain.example", "https:brain.example",
    "https://user:secret@brain.example", "https://user@brain.example", "https://brain.example//graph",
    "https://brain.example/x/..", "https://brain.example/./x", "https://brain.example/a'b", "https://brain.example/$(x)", "https://brain.example?apiKey=SECRET", "https://brain.example#apiKey=SECRET",
    "https://brain.example?", "https://brain.example#", "https://brain.example\n", " https://brain.example",
    "https://brain.example\\other", "https://evil'host", "https://$(touch.bad)", "https://evil;command",
    "https://evil`command`", "https://bad_host.example", "https://brain.example:99999",
  ]) assert.throws(() => createDreamHandoff(origin, now), /HTTP\(S\) memory origin/, origin);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function browserHarness() {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, {
      value: "", textContent: "", disabled: false, open: false, dataset: {}, listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; },
      showModal() { this.open = true; }, close() { this.open = false; },
      focus() { this.focused = true; }, select() { this.selected = true; },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
    });
    return elements.get(id);
  };
  const globals = {
    $, state: { view: "graph" }, URL, Date, cancelReferenceInteraction() {}, appBasePath: "",
    location: { origin: "https://brain.example", hash: "#apiKey=NEVER_COPY", search: "?note=PRIVATE_NOTE_SENTINEL" },
    navigator: { clipboard: { async writeText() {} } },
    document: { querySelector() { return $("dream-handoff").open; } },
  };
  const context = vm.createContext({ companionMode: false, ...globals });
  vm.runInContext(dreamScript, context);
  return { $, context };
}

test("browser formatter matches server test helper without leaking other browser data", () => {
  const { context, $ } = browserHarness();
  const compiled = context.createDreamHandoff("https://brain.example", now);
  assert.equal(compiled.prompt, createDreamHandoff("https://brain.example", now).prompt);
  context.openDreamHandoff();
  assert.equal($("dream-handoff").open, true);
  assert.equal($("dream-copy").focused, true);
  assert.equal($("dream-target").textContent, "https://brain.example");
  assert.doesNotMatch($("dream-preview").value, /NEVER_COPY|PRIVATE_NOTE_SENTINEL/);
  context.closeDreamHandoff();
  assert.equal($("open-dream").focused, true);
});

test("clipboard copies the exact preview once and confirms only after success", async () => {
  const { context, $ } = browserHarness();
  const request = deferred();
  const copies = [];
  context.navigator.clipboard.writeText = (text) => {
    copies.push(text);
    return request.promise;
  };
  context.openDreamHandoff();
  const pending = context.copyDreamHandoff();
  assert.deepEqual(copies, [$("dream-preview").value]);
  assert.equal($("dream-feedback").textContent, "Copying prompt…");
  await context.copyDreamHandoff();
  assert.equal(copies.length, 1);
  request.resolve();
  await pending;
  assert.equal($("dream-feedback").textContent, "Prompt copied. Paste it into your agent to start dreaming.");
});

test("clipboard missing, denied and synchronous failure keep a selectable manual-copy fallback", async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw new Error("denied"); } }, { writeText() { throw new Error("blocked"); } }]) {
    const { context, $ } = browserHarness();
    context.navigator.clipboard = clipboard;
    context.openDreamHandoff();
    const preview = $("dream-preview").value;
    await context.copyDreamHandoff();
    assert.equal($("dream-preview").value, preview);
    assert.equal($("dream-preview").selected, true);
    assert.equal($("dream-preview").focused, true);
    assert.match($("dream-feedback").textContent, /copy it manually/);
  }
});
