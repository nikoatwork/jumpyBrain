import { actorFromArgs } from "./recognition.js";
import { failedCreationIndex, pendingCreationIndex } from "../runtime/index.js";
import type { MemoryWriteResult } from "../types.js";
import { stringArg, stringListArg, type ParsedCliArgs } from "./args.js";
import type { LocalMemoryTransport } from "./local-transport.js";
import type { CommandMemoryTarget } from "./memory-target.js";
import { readStdin } from "./stdin.js";

export async function rememberFromStdin(
  target: CommandMemoryTarget,
  localMemory: LocalMemoryTransport,
  args: ParsedCliArgs,
): Promise<MemoryWriteResult & Record<string, unknown>> {
  const type = stringArg(args, "type", "note");
  // Without a title the writer derives one from the body; callers warn.
  const title = stringArg(args, "title", false).trim() || undefined;
  const actor = await actorFromArgs(args);
  const body = readStdin();
  const draft = { type, ...(title ? { title } : {}), body, ...(actor ? { actor } : {}), tags: stringListArg(args, "tag"),
    ...(args.date === undefined ? {} : { date: stringArg(args, "date") }) };
  if (target.kind === "remote") {
    const result = await target.memory.rememberMemory(draft);
    return { ...pendingCreationIndex(), ...result };
  }
  const result = await localMemory.rememberMemory(target.root, draft);
  // Publication errors above must propagate. Only derived indexing is partial success.
  try {
    return { ...await localMemory.ensureSavedMemoryIndexed(target.root, result) };
  } catch (error) {
    return { ...result, ...failedCreationIndex(error) };
  }
}
