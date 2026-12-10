// One Copy link control for notes and drawings: same glyph, accessible name, title and
// feedback. The copied address is one another signed-in person can open; see
// browser.docs.md#copy-link.
import { browserIcons } from "./browser-icons.js";

export const copyLinkButton = (id: string, hidden = false): string =>
  `<button id="${id}" class="icon-button" type="button" aria-label="Copy link" title="Copy link"${hidden ? " hidden" : ""}>${browserIcons.link}</button>`;

/** Shell script that uses the app URL, connection state and system messages. */
export const copyLinkScript = String.raw`
// An absolute address for an app route such as "/?note=<id>" or "/?drawing=<Name>".
// Hosted pages use their public address, path prefix included. In the app a remote
// brain uses its saved server address. The link for a local folder carries the brain
// ID and opens in this app only.
function shareableAppLink(route) {
  if (!companionMode) return { href: new URL(appUrl(route), location.origin).href, local: false };
  const active = companionState?.active;
  if (active?.kind === "remote" && typeof active.url === "string" && active.url) {
    const server = new URL(active.url);
    return { href: new URL(server.origin + server.pathname.replace(/\/+$/, "") + route).href, local: false };
  }
  return { href: new URL(appUrl(companionScopeUrl(route)), location.origin).href, local: true };
}
let copyLinkRevision = 0;
async function copyAppLink(route) {
  const revision = ++copyLinkRevision;
  const credentials = credentialRevision;
  const generation = companionMode ? companionState?.generation : undefined;
  const notify = (text, severity, duration) => {
    if (revision !== copyLinkRevision || credentials !== credentialRevision || (companionMode && generation !== companionState?.generation)) return;
    toast.dispatch({ source: "copy-link", text, severity, duration, revision: String(revision) });
  };
  let link;
  try { link = shareableAppLink(route); }
  catch { notify("Could not make a link for this brain.", "error"); return; }
  try {
    await navigator.clipboard.writeText(link.href);
    notify(link.local ? "Link copied. It opens in this app on this Mac." : "Link copied.", "success", 6_000);
  } catch {
    notify("Could not copy the link. Check clipboard access.", "error");
  }
}
`;
