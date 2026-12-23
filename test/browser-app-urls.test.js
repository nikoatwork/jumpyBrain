// A hosted brain can be served under a path prefix that the reverse proxy strips
// (https://host/sherpa/ -> server sees /). Every app URL the browser builds must go
// through the shell's appUrl helper (browser-app-url.ts); see browser.docs.md#app-urls.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { graphPageHtml } from "../dist/adapters/http-server/graph-page.js";
import { appUrlScript } from "../dist/adapters/http-server/browser-app-url.js";

function markupOutsideScripts(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "");
}

test("the hosted shell carries its base path once and renders its own links under it", () => {
  const html = graphPageHtml("nonce", "home", { basePath: "/sherpa" });
  const rootLinks = [...markupOutsideScripts(html).matchAll(/\b(?:href|src|action)="(\/[^"]*)"/g)].map(match => match[1]);
  assert.ok(rootLinks.length >= 3);
  assert.deepEqual(rootLinks.filter(link => !link.startsWith("/sherpa/")), [], "every root-absolute markup link carries the base");

  const nested = graphPageHtml("nonce", "graph", { basePath: "/team/sherpa" });
  assert.match(nested, /id="graph-link"[^>]*href="\/team\/sherpa\/graph"/);
  assert.match(nested, /id="open-claude"[^>]*href="\/team\/sherpa\/claude"/);
});

test("without a base path the shell is unchanged, and invalid base paths are refused", () => {
  const html = graphPageHtml("nonce", "home");
  assert.equal(html, graphPageHtml("nonce", "home", { basePath: "" }));
  assert.match(html, /id="graph-link"[^>]*href="\/graph"/);
  // The companion (Mac app) UI is served at the root of its local gateway.
  assert.throws(() => graphPageHtml("nonce", "home", { companion: true, basePath: "/sherpa" }), /root/);
  for (const basePath of ["/", "sherpa", "/sherpa/", "//sherpa", "/a//b", "/a/../b", "/./a", "/..", '/a"b', "/a<b", "/a'b", "/a&b",
    "/a b", "/a?b", "/a#b", "/a\\b", "/</script>", 7]) {
    assert.throws(() => graphPageHtml("nonce", "home", { basePath }), /base path/, String(basePath));
  }
});

test("appUrl adds and appRoute removes the base for app routes only", () => {
  const helpers = (basePath) => {
    const context = vm.createContext({});
    vm.runInContext(appUrlScript(basePath) + "this.appUrl = appUrl; this.appRoute = appRoute;", context);
    return context;
  };
  const prefixed = helpers("/sherpa");
  assert.equal(prefixed.appUrl("/"), "/sherpa/");
  assert.equal(prefixed.appUrl("/memories/all/recent"), "/sherpa/memories/all/recent");
  assert.equal(prefixed.appUrl("/ws"), "/sherpa/ws");
  for (const other of ["//evil.example/x", "https://evil.example/", "relative", ""]) assert.equal(prefixed.appUrl(other), other);
  assert.equal(prefixed.appRoute("/sherpa/"), "/");
  assert.equal(prefixed.appRoute("/sherpa"), "/", "a proxy that does not add the trailing slash still opens home");
  assert.equal(prefixed.appRoute("/sherpa/graph"), "/graph");
  // App routes pass through: only the base followed by "/" is stripped.
  assert.equal(prefixed.appRoute("/graph?focus=a"), "/graph?focus=a");
  assert.equal(prefixed.appRoute("/sherpax/graph"), "/sherpax/graph");
  // "/graph" is the app's own Graph route, so it cannot be a base path.
  assert.throws(() => appUrlScript("/graph"), /base path/);
  const nested = helpers("/graph/team");
  assert.equal(nested.appRoute("/graph"), "/graph");
  assert.equal(nested.appRoute("/graph/team/graph"), "/graph");
  const root = helpers("");
  for (const value of ["/", "/graph", "/?note=x", "//x"]) {
    assert.equal(root.appUrl(value), value);
    assert.equal(root.appRoute(value), value);
  }
});
