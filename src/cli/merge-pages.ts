import { stringArg, type ParsedCliArgs } from "./args.js";
import type { LocalMemoryTransport } from "./local-transport.js";
import type { CommandMemoryTarget } from "./memory-target.js";
import { actorFromArgs } from "./recognition.js";
import type { PageMergeResult } from "../core/writing/page-merge.js";

/** `merge-pages`: list same-title groups, preview one or all merges, or apply them. */
export async function mergePagesFromArgs(target: CommandMemoryTarget, localMemory: LocalMemoryTransport, args: ParsedCliArgs): Promise<void> {
  const title = args.title === undefined ? undefined : stringArg(args, "title");
  if (title !== undefined && args.all) throw new Error("Use either --title <title> or --all, not both.");
  if (args.apply && title === undefined && !args.all) throw new Error("--apply needs --title <title> or --all.");
  const actor = await actorFromArgs(args);
  const list = () => target.kind === "remote" ? target.memory.listSameTitlePageGroups() : localMemory.listSameTitlePageGroups(target.root);
  const merge = (value: string) => {
    const options = { title: value, ...(args.apply ? { apply: true } : {}), ...(actor ? { actor } : {}) };
    return target.kind === "remote" ? target.memory.mergeSameTitlePages(options) : localMemory.mergeSameTitlePages(target.root, options);
  };

  if (title === undefined && !args.all) {
    const { groups } = await list();
    if (args.json) { console.log(JSON.stringify({ groups }, null, 2)); return; }
    if (!groups.length) { console.log("No pages share a title."); return; }
    for (const group of groups) {
      console.log(`${group.title} (${group.pages.length} pages)`);
      for (const [index, page] of group.pages.entries()) console.log(`  ${index === 0 ? "keep  " : "merge "} ${page.file}${page.id ? "" : " (no ID: cannot merge)"}`);
    }
    console.log("Preview one with --title <title>; add --apply to merge it, or use --all --apply.");
    return;
  }

  const titles = title !== undefined ? [title] : (await list()).groups.map(group => group.title);
  const results: PageMergeResult[] = [];
  for (const value of titles) results.push(await merge(value));
  if (args.json) { console.log(JSON.stringify(title !== undefined ? results[0] : { results }, null, 2)); return; }
  if (!results.length) { console.log("No pages share a title."); return; }
  for (const result of results) console.log(describe(result));
  if (!args.apply && results.some(result => result.status === "preview")) console.log("Nothing changed. Add --apply to merge.");
}

function describe(result: PageMergeResult): string {
  if (result.status === "missing") return `${result.title}: no page has this title.`;
  if (result.status === "single") return `${result.title}: only one page (${result.file}); nothing to merge.`;
  if (result.status === "unmergeable") return `${result.title}: cannot merge; ${result.reason === "missing_id" ? "these files have no memory ID" : "duplicate memory IDs"}: ${result.files.join(", ")}.`;
  const verb = result.status === "merged" ? "Merged" : "Would merge";
  const lines = [`${verb} ${result.removed.length + 1} pages named ${JSON.stringify(result.title)} into ${result.file} (${result.id}).`];
  for (const item of result.removed) lines.push(`  ${result.status === "merged" ? "moved to" : "remove"} ${item.retainedAs ?? item.file}`);
  if (result.redirected.length) lines.push(`  ${result.status === "merged" ? "updated" : "update"} links in ${result.redirected.join(", ")}`);
  if (result.boards?.length) lines.push(`  updated boards ${result.boards.join(", ")}`);
  if (result.status === "merged") lines.push(`  Index ${result.indexing?.status ?? "pending"}.`);
  return lines.join("\n");
}
