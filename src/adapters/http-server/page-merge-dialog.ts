// Confirmation before pages that share a title become one page. The merge itself
// is the server's (app/page-merge); this dialog only asks, sends one request and
// reports the outcome. One request per confirmation; an uncertain result is never retried.
import { HTTP_MEMORY_ROUTES } from "../http-protocol.js";
import type { PageMergeResult } from "../../core/writing/page-merge.js";

export const pageMergeDialogMarkup = String.raw`
<dialog id="page-merge" class="dialog--sm" aria-labelledby="page-merge-title" aria-describedby="page-merge-text">
  <h2 id="page-merge-title" class="dialog-title"></h2>
  <p id="page-merge-text"></p>
  <p id="page-merge-message" class="status-text" role="status" aria-live="polite"></p>
  <div class="dialog-actions"><button id="page-merge-cancel" class="quiet-button" type="button">Cancel</button><button id="page-merge-confirm" class="button button-primary" type="button">Merge</button></div>
</dialog>
`;

export type PageMergeRequest = {
  /** "reference": several pages already share the title; "rename": this page takes a title another page has. */
  kind: "reference" | "rename";
  title: string;
  include?: string[];
};

export function installPageMergeDialog(options: {
  document: Document;
  json(url: string, init?: RequestInit): Promise<unknown>;
  actor(): unknown;
}) {
  const doc = options.document;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => doc.getElementById(id) as T;
  const dialog = $<HTMLDialogElement>("page-merge");
  const confirmButton = $<HTMLButtonElement>("page-merge-confirm");
  let settle: ((result: PageMergeResult | null) => void) | null = null;
  let request: PageMergeRequest | null = null;
  let busy = false;

  function finish(result: PageMergeResult | null) {
    const done = settle; settle = null; request = null; busy = false;
    if (dialog.open) dialog.close();
    done?.(result);
  }
  async function merge() {
    if (!request || busy) return;
    busy = true; confirmButton.disabled = true; confirmButton.setAttribute("aria-busy", "true");
    $("page-merge-message").textContent = "Merging pages…";
    try {
      const result = await options.json(HTTP_MEMORY_ROUTES.mergePages, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: request.title, ...(request.include?.length ? { include: request.include } : {}), apply: true, actor: options.actor() }),
      }) as PageMergeResult;
      if (result?.status === "merged" || result?.status === "single") { finish(result); return; }
      $("page-merge-message").textContent = result?.status === "unmergeable"
        ? "These pages cannot be merged here: " + (result.reason === "missing_id" ? "some files have no memory ID." : "some files share a memory ID.") + " Nothing changed."
        : "No page has this title any more. Nothing changed.";
    } catch (error) {
      const status = Number((error as { status?: unknown })?.status);
      $("page-merge-message").textContent = status === 412 || status === 409
        ? "A page changed while merging. Nothing was lost; check the pages, then try again."
        : status === 401 || status === 403 ? "Your access to this brain cannot merge pages."
        : "The merge could not be confirmed. Check the pages before trying again.";
    } finally {
      busy = false; confirmButton.removeAttribute("aria-busy");
      confirmButton.disabled = !request;
    }
  }
  confirmButton.addEventListener("click", () => { void merge(); });
  $("page-merge-cancel").addEventListener("click", () => { if (!busy) finish(null); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); if (!busy) finish(null); });

  return {
    /** Resolves with the server's merge result, or null when the person cancels. */
    confirm(next: PageMergeRequest): Promise<PageMergeResult | null> {
      if (settle) finish(null);
      request = next;
      $("page-merge-title").textContent = next.kind === "rename"
        ? "A page named “" + next.title + "” already exists"
        : "Merge pages named “" + next.title + "”?";
      $("page-merge-text").textContent = next.kind === "rename"
        ? "Merge this page into it? The text of both pages is kept on one page."
        : "Several pages share this name. Merging keeps all their text on one page, so the reference opens it.";
      $("page-merge-message").textContent = "";
      confirmButton.disabled = false;
      const result = new Promise<PageMergeResult | null>((resolve) => { settle = resolve; });
      dialog.showModal();
      confirmButton.focus();
      return result;
    },
    isOpen: () => dialog.open,
    isBusy: () => busy,
    close() { if (!busy) finish(null); },
  };
}
