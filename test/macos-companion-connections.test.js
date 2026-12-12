import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ConnectionStore, upstreamUrl } from "../integrations/macos-companion/connections.mjs";

class Credentials {
  items = new Map();
  calls = [];
  async get(reference) { this.calls.push(["get", reference]); return this.items.get(reference); }
  async set(reference, key) { this.calls.push(["set", reference]); this.items.set(reference, key); }
  async delete(reference) { this.calls.push(["delete", reference]); this.items.delete(reference); }
}
async function fixture(t, { offline = false, empty = false } = {}) {
  // macOS /var is a symlink: explicitly canonicalize the OS temporary parent.
  const temporary = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(temporary, "companion-connections-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "support");
  const memory = path.join(root, "memory");
  if (!offline) {
    await mkdir(memory);
    await writeFile(path.join(memory, "jumpybrain.json"), '{"schemaVersion":1}\n');
    await writeFile(path.join(memory, "unchanged.md"), "# Canonical memory\n");
  }
  const credentials = new Credentials();
  const store = await ConnectionStore.open({ directory, initialRoot: empty ? undefined : memory, credentials });
  const filename = path.join(directory, "connections.json");
  return { root, directory, memory, credentials, store, filename };
}
const remote = (url = "https://brain.example", extra = {}) => ({ name: "Team", kind: "remote", url, key: "fixture-key-DO-NOT-PERSIST", ...extra });
async function save(f, input) { return f.store.save(input, f.store.snapshot().revision); }
async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "ConnectionError");
    assert.equal(error.code, code);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.message, /fixture-key|secret-echo|brain\.example/);
    return true;
  });
}
async function disk(f) { return JSON.parse(await readFile(f.filename, "utf8")); }
async function secondLocal(f, name = "Other") {
  const root = path.join(f.root, name);
  await mkdir(root);
  await writeFile(path.join(root, "jumpybrain.json"), "{}");
  return { name, kind: "local", root };
}

test("seeds privately once; snapshots/get are clones; touches neither canonical memory nor CLI settings", async (t) => {
  const f = await fixture(t);
  const cli = path.join(f.root, "cli-config.json");
  await writeFile(cli, "unchanged CLI and agent targets");
  const before = await readFile(path.join(f.memory, "jumpybrain.json"), "utf8");
  const snapshot = f.store.snapshot();
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.revision, 0);
  assert.equal(snapshot.profiles.length, 1);
  assert.equal(snapshot.activeId, snapshot.profiles[0].id);
  assert.deepEqual(snapshot.profiles[0], { id: snapshot.activeId, name: "Local brain", kind: "local", root: f.memory });
  snapshot.profiles[0].name = "poison";
  snapshot.profiles.push({ key: "secret" });
  const profile = f.store.get(snapshot.activeId);
  profile.root = "/poison";
  assert.equal(f.store.get(snapshot.activeId).root, f.memory);
  assert.equal(f.store.get("missing"), undefined);
  assert.deepEqual(f.store.snapshot(), await disk(f));
  assert.equal((await lstat(f.directory)).mode & 0o777, 0o700);
  assert.equal((await lstat(f.filename)).mode & 0o777, 0o600);
  const reopened = await ConnectionStore.open({ directory: f.directory, initialRoot: "ignored-invalid-root" });
  assert.deepEqual(reopened.snapshot(), f.store.snapshot());
  await save(f, remote());
  assert.deepEqual(await readdir(f.directory), ["connections.json"]);
  assert.equal(await readFile(path.join(f.memory, "jumpybrain.json"), "utf8"), before);
  assert.equal(await readFile(path.join(f.memory, "unchanged.md"), "utf8"), "# Canonical memory\n");
  assert.equal(await readFile(cli, "utf8"), "unchanged CLI and agent targets");
  assert.deepEqual(await readdir(f.memory), ["jumpybrain.json", "unchanged.md"]);
});

test("empty stores activate their first profile, and local creation requires existing roots without provisioning", async (t) => {
  const f = await fixture(t, { empty: true });
  assert.deepEqual(f.store.snapshot(), { version: 1, revision: 0, activeId: null, profiles: [] });
  const nonexistent = path.join(f.root, "never-created");
  await rejectsCode(save(f, { name: "No", kind: "local", root: nonexistent }), "INVALID_ROOT");
  await assert.rejects(lstat(nonexistent), { code: "ENOENT" });
  const state = await save(f, { name: " Main ", kind: "local", root: f.memory });
  assert.equal(state.activeId, state.profiles[0].id);
  assert.equal(state.profiles[0].name, "Main");
  assert.equal("allowWrites" in state.profiles[0], false);
});

test("normalizes HTTPS origins/default ports and only permits literal HTTP loopback authorities", async (t) => {
  const f = await fixture(t);
  for (const [input, output] of [
    ["HTTPS://Brain.Example:443/", "https://brain.example"],
    ["https://brain.example:8443", "https://brain.example:8443"],
    ["http://LOCALHOST:80/", "http://localhost"],
    ["http://127.0.0.1:3788", "http://127.0.0.1:3788"],
    ["http://[::1]:3788/", "http://[::1]:3788"],
  ]) {
    const state = await save(f, remote(input));
    const profile = state.profiles.at(-1);
    assert.equal(profile.url, output);
    assert.deepEqual(Object.keys(profile).sort(), ["credentialRef", "id", "kind", "name", "url"]);
    assert.equal(profile.key, undefined);
    assert.match(profile.credentialRef, /^jumpybrain-companion:/);
  }
  await rejectsCode(save(f, remote("https://BRAIN.EXAMPLE:443")), "DUPLICATE_DESTINATION");
  for (const url of [
    "http://brain.example", "http://localhost.evil", "http://localhost.", "http://127.0.0.2",
    "http://127.1", "http://2130706433", "http://0x7f000001", "http://[::ffff:127.0.0.1]",
    "http://%6cocalhost", "http://localhost:bad", "https://user:secret-echo@brain.example",
    "https://@brain.example", "https://brain.example?", "https://brain.example?key=secret-echo",
    "https://brain.example#", "https://brain.example#secret-echo", "https://brain.example/api?x=1", "https://brain.example/api#x",
    "https://brain.example/a/../b", "https://brain.example/.api", "https://brain.example/api//", "https://brain.example//api", "https://brain.example/a%20b",
    "https://brain.example/./", "https://brain.example//", "https://brain.example/%2e",
    "https://brain.example\\@localhost", " https://brain.example", "https://brain.example\n",
    "//brain.example", "file:///etc/passwd", "ftp://brain.example", "https://", null, 4,
  ]) await rejectsCode(save(f, remote(url)), "INVALID_URL");
});

test("accepts a plain path prefix per brain on one host; stored form survives reopen; upstream routes keep it", async (t) => {
  const f = await fixture(t);
  for (const [input, output] of [
    ["https://Brains.Example:443/sherpa/", "https://brains.example/sherpa"],
    ["https://brains.example/team/Vladimir_2", "https://brains.example/team/Vladimir_2"],
    ["http://127.0.0.1:3788/sherpa", "http://127.0.0.1:3788/sherpa"],
    ["https://brains.example", "https://brains.example"],
  ]) {
    const state = await save(f, remote(input));
    assert.equal(state.profiles.at(-1).url, output);
  }
  await rejectsCode(save(f, remote("https://brains.example/sherpa")), "DUPLICATE_DESTINATION");
  const reopened = await ConnectionStore.open({ directory: f.directory, credentials: f.credentials });
  assert.deepEqual(reopened.snapshot().profiles.map(profile => profile.url).slice(1),
    ["https://brains.example/sherpa", "https://brains.example/team/Vladimir_2", "http://127.0.0.1:3788/sherpa", "https://brains.example"]);
  assert.equal(upstreamUrl("https://brains.example/sherpa", "/memories/all/status?x=1").href, "https://brains.example/sherpa/memories/all/status?x=1");
  assert.equal(upstreamUrl("https://brains.example", "/ws").href, "https://brains.example/ws");
  assert.equal(upstreamUrl("http://127.0.0.1:3788", "//evil.example/x").host, "127.0.0.1:3788", "a route is never resolved as another host");
  assert.throws(() => upstreamUrl("https://brains.example/sherpa", "ws"));
});

test("profiles store no write permission; remote destination changes require new keys", async (t) => {
  const f = await fixture(t);
  await save(f, remote("https://one.example", { allowWrites: true }));
  let profile = f.store.snapshot().profiles[1];
  const { id, credentialRef } = profile;
  await save(f, { id, name: "Renamed", kind: "remote", url: profile.url });
  profile = f.store.get(id);
  assert.equal(profile.credentialRef, credentialRef);
  assert.equal(JSON.stringify(await disk(f)).includes("allowWrites"), false);
  await rejectsCode(save(f, { id, name: "Changed", kind: "remote", url: "https://two.example" }), "MISSING_CREDENTIAL");
  await save(f, remote("https://two.example", { id }));
  assert.equal(f.store.get(id), undefined, "old destination IDs must not resolve after replacement");
  profile = f.store.snapshot().profiles[1];
  assert.notEqual(profile.id, id);
  assert.notEqual(profile.credentialRef, credentialRef);
  assert.equal(f.credentials.items.has(credentialRef), false);
  const priorRef = profile.credentialRef;
  const local = await secondLocal(f);
  const priorId = profile.id;
  await f.store.setActive(priorId);
  await save(f, { ...local, id: priorId });
  assert.equal(f.store.get(priorId), undefined);
  profile = f.store.snapshot().profiles[1];
  assert.equal(f.store.snapshot().activeId, profile.id);
  assert.equal(profile.kind, "local");
  assert.equal(profile.credentialRef, undefined);
  assert.equal(f.credentials.items.has(priorRef), false);
  await rejectsCode(save(f, { ...remote(), allowWrites: "true" }), "INVALID_INPUT");
});

test("immutable opaque credentials rotate only after commit and never appear in disk, snapshots, or errors", async (t) => {
  const f = await fixture(t);
  await save(f, remote());
  const first = f.store.snapshot().profiles[1];
  const originalKey = f.credentials.items.get(first.credentialRef);
  const newKey = "second-fixture-key-DO-NOT-PERSIST";
  await save(f, remote(first.url, { id: first.id, key: newKey }));
  const second = f.store.get(first.id);
  assert.notEqual(second.credentialRef, first.credentialRef);
  assert.equal(f.credentials.items.has(first.credentialRef), false);
  assert.equal(f.credentials.items.get(second.credentialRef), newKey);
  assert.deepEqual(f.credentials.calls.map(([action]) => action), ["set", "set", "delete"]);
  for (const content of [await readFile(f.filename, "utf8"), JSON.stringify(f.store.snapshot()), JSON.stringify(f.store.get(first.id))]) {
    assert.ok(!content.includes(originalKey));
    assert.ok(!content.includes(newKey));
  }
  assert.equal((await lstat(f.filename)).nlink, 1);
  assert.equal((await lstat(f.filename)).mode & 0o777, 0o600);
});

test("active removal refuses before cleanup; inactive removal cleans credentials best effort after commit", async (t) => {
  const f = await fixture(t);
  const localId = f.store.snapshot().activeId;
  await save(f, remote());
  const profile = f.store.snapshot().profiles[1];
  await rejectsCode(f.store.remove(localId, f.store.snapshot().revision), "ACTIVE_PROFILE");
  await f.store.setActive(profile.id);
  await rejectsCode(f.store.remove(profile.id, f.store.snapshot().revision), "ACTIVE_PROFILE");
  assert.equal(f.credentials.items.has(profile.credentialRef), true);
  await f.store.setActive(localId);
  f.credentials.delete = async () => { throw new Error("secret-echo cleanup denied"); };
  const state = await f.store.remove(profile.id, f.store.snapshot().revision);
  assert.equal(state.profiles.length, 1);
  assert.deepEqual(state, await disk(f));
  assert.equal(f.credentials.items.has(profile.credentialRef), true, "denied cleanup leaves a non-referenced orphan, not a dangling profile");
  await rejectsCode(f.store.remove(profile.id, state.revision), "NOT_FOUND");
});

test("pre-role profile files open as they are: keys, IDs and selection kept, the write flag ignored and dropped on the next save", async (t) => {
  const f = await fixture(t);
  await save(f, remote("https://admin.example"));
  await save(f, remote("https://reader.example"));
  await f.store.setActive(f.store.snapshot().profiles[1].id);
  const current = await disk(f);
  // The shape older builds wrote: every profile carries the device write flag.
  const legacy = { ...current, profiles: current.profiles.map((profile, index) => ({ ...profile, allowWrites: index === 0 })) };
  assert.equal(legacy.profiles[1].allowWrites, false, "an admin connection restricted on the old device");
  const bytes = JSON.stringify(legacy, null, 2) + "\n";
  await writeFile(f.filename, bytes, { mode: 0o600 });
  const keys = new Map(f.credentials.items);
  const calls = f.credentials.calls.length;

  const reopened = await ConnectionStore.open({ directory: f.directory, initialRoot: f.memory, credentials: f.credentials });
  const opened = reopened.snapshot();
  assert.deepEqual(opened, current, "the same connections, without the flag");
  assert.equal(opened.activeId, legacy.activeId);
  assert.deepEqual(opened.profiles.map((profile) => profile.credentialRef), legacy.profiles.map((profile) => profile.credentialRef));
  assert.equal(await readFile(f.filename, "utf8"), bytes, "opening never rewrites an old file");
  assert.equal(f.credentials.calls.length, calls, "opening never touches keys");
  await reopened.setActive(opened.activeId);
  assert.equal(await readFile(f.filename, "utf8"), bytes, "selecting the active connection again is not a save");

  const remoteProfile = opened.profiles[1];
  const renamed = await reopened.save({ id: remoteProfile.id, name: "Renamed", kind: "remote", url: remoteProfile.url }, opened.revision);
  assert.equal(renamed.profiles[1].credentialRef, remoteProfile.credentialRef);
  assert.equal(renamed.profiles[1].id, remoteProfile.id);
  const written = await readFile(f.filename, "utf8");
  assert.equal(written.includes("allowWrites"), false, "the next deliberate save drops the flag from disk");
  assert.deepEqual(JSON.parse(written), renamed);
  assert.deepEqual(new Map(f.credentials.items), keys, "no key was removed or replaced");
  assert.equal(f.credentials.calls.slice(calls).some(([action]) => action !== "get"), false);

  // A file may be half migrated by hand; each profile is judged on its own.
  const mixed = structuredClone(renamed);
  mixed.profiles[2].allowWrites = true;
  await writeFile(f.filename, JSON.stringify(mixed), { mode: 0o600 });
  assert.deepEqual((await ConnectionStore.open({ directory: f.directory, credentials: f.credentials })).snapshot(), renamed);
});
