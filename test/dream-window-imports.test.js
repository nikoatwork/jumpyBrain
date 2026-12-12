import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getDreamWindow } from "../dist/app/dream/index.js";

const now = new Date("2024-03-01T12:00:00Z");
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "jumpy-window-imports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function doc(root, file, metadata, body = "Fictional old source; its historical date is unknown.", mtime = now) {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, ["---", ...Object.entries(metadata).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), "---", body].join("\n"));
  await utimes(absolute, mtime, mtime);
}
async function snapshot(root) {
  return Promise.all((await readdir(root, { recursive: true })).sort().map(async (file) => {
    const info = await stat(path.join(root, file));
    return [file, info.mtimeMs, info.isFile() ? createHash("sha256").update(await readFile(path.join(root, file))).digest("hex") : null];
  }));
}

test("old undated imports crowd bounded evidence without fabricated dates; explicit pagination and modified review retain source bytes", async (t) => {
  const root = await fixture(t);
  for (let i = 0; i < 8; i++) await doc(root, `notes/import-${i}.md`, { created_at: "2024-03-01" });
  await doc(root, "notes/z-recent.md", { date: "2024-03-01", id: "mem_recent" }, "Current fictional evidence.");
  await doc(root, "notes/2020-01-01-ambiguous.md", { date: "2023-02-29", created_at: "invalid" });
  await doc(root, "notes/missing.md", {});
  await doc(root, "sessions/2020_01_02.md", { created_at: "2024-03-01" });
  const before = await snapshot(root);
  const request = { from: "2024-03-01", days: 1, maxFiles: 2, bytesPerFile: 64 };
  const first = await getDreamWindow({ root, now, request });
  assert.equal(first.totalFiles, 11);
  assert.equal(first.diagnostics.scannedFiles, 12);
  assert.equal(first.diagnostics.fallbackFiles, 10);
  assert.equal(first.diagnostics.outsideWindowFallbackFiles, 0);
  assert.equal(first.diagnostics.outsideWindowDateDiagnosticFiles, 1);
  assert.equal(first.files[0].dateBasis, "mtime", "ordinary filename is not promoted to an event date");
  assert.equal(first.files[0].date, "2024-03-01");
  assert.ok(first.files.every((f) => f.dateConfidence === "fallback"));
  assert.match(first.warnings.join("\n"), /invalid frontmatter date/);
  assert.match(first.warnings.join("\n"), /invalid created_at/);
  assert.match(first.instructions.join("\n"), /dateBasis modified.*from.*days 1/);
  const seen = [...first.files];
  let page = first;
  while (page.hasMore) {
    page = await getDreamWindow({ root, now, request: { ...request, from: first.window.to, offset: page.nextOffset } });
    seen.push(...page.files);
  }
  assert.equal(seen.length, 11);
  assert.equal(new Set(seen.map((f) => f.file)).size, 11);
  assert.equal(seen.at(-1).file, "notes/z-recent.md");
  assert.equal(seen.at(-1).dateConfidence, "declared");
  assert.equal(page.hasMore, false);
  assert.match(page.warnings.join("\n"), /does not prove complete review/);
  assert.match(page.warnings.join("\n"), /truncated content; pagination does not retrieve/);
  const historical = await getDreamWindow({ root, request: { from: "2020-01-02", days: 1 } });
  assert.equal(historical.files[0].dateConfidence, "filename");
  const modified = await getDreamWindow({ root, request: { from: "2024-03-01", days: 1, dateBasis: "modified", maxFiles: 30 } });
  assert.equal(modified.totalFiles, 12);
  assert.ok(modified.files.every((f) => f.dateConfidence === "modified" && f.date === "2024-03-01"));
  assert.equal(modified.diagnostics.fallbackFiles, 0, "modified is not an audit of evidence metadata");
  assert.deepEqual(await snapshot(root), before);
});
