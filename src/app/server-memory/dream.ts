import { getDreamWindow as getSharedDreamWindow, REMOTE_DREAM_WORKFLOW } from "../dream/index.js";
import type { DreamWindow, DreamWindowRequest } from "../../types.js";

export async function getDreamWindow(options: { root: string; request?: DreamWindowRequest }): Promise<DreamWindow> {
  return getSharedDreamWindow({ ...options, config: REMOTE_DREAM_WORKFLOW });
}
