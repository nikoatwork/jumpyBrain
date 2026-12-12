import { shellFunctions } from "./browser-shell-helpers.js";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { graphPageHtml } from "../dist/adapters/http-server/graph-page.js";

const script = [...graphPageHtml("dailytest").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].at(-1)[1];
function runtime(names, globals = {}) {
  const context = vm.createContext({ companionMode: false, ...globals });
  vm.runInContext(shellFunctions(script, names, context), context);
  return context;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const id = "mem_a0000000-0000-4000-8000-000000000001";

test("Cmd/Ctrl+Enter creates notes while browser shortcuts remain untouched", () => {
  let opened = 0, created = 0;
  const searchDialog = { open: false }, connectionDialog = { open: false }, dreamDialog = { open: false };
  const { handleNoteShortcut } = runtime(["handleNoteShortcut"], {
    searchDialog, connectionDialog, dreamDialog, feedback: { isOpen: () => false },
    openSearch() { opened++; }, closeSearch() {}, newNote() { created++; },
  });
  const untouched = { preventDefault() { throw new Error("reserved/inactive key intercepted"); } };
  for (const modifier of ["ctrlKey", "metaKey"]) {
    for (const [key, shiftKey] of [["n", false], ["t", false], ["N", true], ["Enter", true]]) {
      handleNoteShortcut({ key, shiftKey, [modifier]: true, ...untouched });
    }
    for (const key of ["k", "Enter"]) {
      let prevented = false, stopped = false;
      handleNoteShortcut({ key, [modifier]: true, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
      assert.equal(prevented, true); assert.equal(stopped, true, "handled chord never reaches editor Enter handling");
    }
    for (const flags of [{ isComposing: true }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true }]) {
      handleNoteShortcut({ key: "Enter", [modifier]: true, ...flags, ...untouched });
    }
    handleNoteShortcut({ key: "Enter", [modifier]: true, repeat: true, preventDefault() {}, stopPropagation() {} });
  }
  for (const dialog of [searchDialog, connectionDialog, dreamDialog]) {
    dialog.open = true;
    handleNoteShortcut({ key: "Enter", metaKey: true, ...untouched });
    dialog.open = false;
  }
  handleNoteShortcut({ key: "Enter", ...untouched });
  assert.equal(opened, 2); assert.equal(created, 2, "repeat/composition/dialogs never create extra notes");
});

test("local-midnight capture keeps the selected day across positive and negative timezone offsets", () => {
  const { datedNoteDraft } = runtime(["datedNoteDraft"]);
  const program = `const capture = ${datedNoteDraft.toString()}; process.stdout.write(JSON.stringify(process.argv.slice(1).map(value => capture(new Date(value)).dailyDate)));`;
  for (const [timezone, instants, dates] of [
    ["Pacific/Kiritimati", ["2026-12-31T09:59:59.999Z", "2026-12-31T10:00:00.001Z"], ["2026-12-31", "2027-01-01"]],
    ["America/Los_Angeles", ["2026-12-31T07:59:59.999Z", "2026-12-31T08:00:00.001Z"], ["2026-12-30", "2026-12-31"]],
  ]) {
    const result = execFileSync(process.execPath, ["-e", program, ...instants], { env: { ...process.env, TZ: timezone }, encoding: "utf8", timeout: 10000 });
    assert.deepEqual(JSON.parse(result), dates, timezone);
  }
});

test("capture coalesces concurrent creates and retries the identical body/key after a lost response", async () => {
  const { createNoteCapture } = runtime(["datedNoteDraft", "isValidMemoryDocumentId", "createNoteCapture"]);
  const requests = [];
  let keys = 0;
  const capture = createNoteCapture({
    now: () => new Date(2026, 8, 19, 12, 0, keys),
    key: () => "attempt-" + ++keys,
    write(draft, key) { const request = { draft, key, ...deferred() }; requests.push(request); return request.promise; },
  });
  const first = capture.create();
  assert.equal(capture.create(), first);
  assert.equal(requests.length, 1);
  requests[0].reject(new Error("response lost"));
  await assert.rejects(first, /response lost/);
  const retry = capture.create();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].key, requests[0].key);
  assert.equal(requests[1].draft, requests[0].draft);
  requests[1].resolve({ id });
  await retry;
  assert.equal((await capture.create()).id, id, "confirmed creation is reused until navigation succeeds");
  assert.equal(requests.length, 2);
  capture.complete();
  capture.create();
  assert.equal(requests[2].key, "attempt-2", "a completed note frees the next capture");
});

test("reference titles reject syntax/control characters and known ambiguity, not arbitrary HTML", () => {
  const { pageReferenceError } = runtime(["pageReferenceError"]);
  for (const title of [null, "", " spaced ", "Page#heading", "Page|alias", "Page/name", "Page\\name", "Page]]", "Page\nname", "Page\tname", "Page\u0000name"]) {
    assert.match(pageReferenceError({ referenceTitle: title, documentId: id }, []), /safe exact page title/);
  }
  const target = { referenceTitle: "Exact Page Name", documentId: id };
  assert.equal(pageReferenceError(target, [target]), "");
  assert.match(pageReferenceError(target, [target, { referenceTitle: "exact page name", documentId: "another" }]), /share this title/);
  assert.equal(pageReferenceError({ referenceTitle: '<img onerror="alert(1)">', documentId: id }, []), "", "safe text is inserted as text, never HTML");
});

test("creation destination runs after save approval and resumes editor on failure", async () => {
  const { createPageNavigation } = runtime(["createPageNavigation"]);
  let allowed = false, created = 0, resumed = 0;
  const pushed = [];
  const nav = createPageNavigation({
    initial: { index: 0, url: "/" }, beforeLeave: async () => allowed,
    resume: () => resumed++, push: (entry) => pushed.push(entry), show() {}, go() { throw new Error("unexpected history move"); },
  });
  const destination = async () => { created++; throw new Error("POST failed"); };
  assert.equal(await nav.navigate(destination), false);
  assert.equal(created, 0);
  allowed = true;
  await assert.rejects(nav.navigate(destination), /POST failed/);
  assert.equal(created, 1);
  assert.equal(resumed, 2);
  assert.equal(pushed.length, 0);
  assert.equal(await nav.navigate(async () => "/?note=" + id), true);
  assert.equal(pushed.length, 1);
});

test("reference insertion rejects changed, closed, and navigation-locked drafts without mutation", () => {
  for (const failure of ["changed", "closed", "locked"]) {
    const editor = {};
    const markdown = failure === "changed" ? "new draft" : "original";
    const richEditor = { getMarkdown: () => markdown, insertReference() { throw new Error("must not mutate"); } };
    const originalController = { state: { loaded: true, navigationPending: failure === "locked" } };
    const noteSearch = { state: { results: [] } };
    let renders = 0;
    const { insertPageReference } = runtime(["insertPageReference"], {
      $: () => editor, richEditor, referenceSelection: { value: "original", selection: {} },
      state: { editor: failure === "closed" ? null : originalController }, searchDocument: originalController,
      noteSearch, renderNoteSearch: () => renders++, closeSearch() { throw new Error("must not close"); },
    });
    insertPageReference({ documentId: id, referenceTitle: "Page" });
    assert.match(noteSearch.state.feedback, /draft changed/);
    assert.equal(renders, 1);
    assert.equal(richEditor.getMarkdown(), failure === "changed" ? "new draft" : "original");
  }
});
