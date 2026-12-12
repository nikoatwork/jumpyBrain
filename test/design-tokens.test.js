import assert from "node:assert/strict";
import test from "node:test";

import { builtInPalettes } from "../dist/adapters/http-server/browser-palettes.js";
import { themeStyles } from "../dist/adapters/http-server/browser-theme.js";

test("every palette and mode defines the same semantic color roles", () => {
  const keys = (css) => new Set([...css.matchAll(/--([\w-]+):/g)].map((match) => match[1]));
  const lightStart = themeStyles.indexOf(":root {");
  const emberLight = keys(themeStyles.slice(lightStart, themeStyles.indexOf("}", lightStart)));
  const darkStart = themeStyles.indexOf(':root[data-theme="dark"] {');
  const emberDark = keys(themeStyles.slice(darkStart, themeStyles.indexOf("}", darkStart)));
  assert.deepEqual([...emberDark].sort(), [...emberLight].sort(), "Ember light and dark define the same roles");
  for (const [name, modes] of Object.entries(builtInPalettes)) {
    for (const [mode, tokens] of Object.entries(modes)) {
      const own = new Set(Object.keys(tokens));
      const missing = [...emberLight].filter((key) => !own.has(key));
      const extra = [...own].filter((key) => !emberLight.has(key) && key !== "sidebar-wash");
      assert.deepEqual(missing, [], `${name}/${mode} is missing roles`);
      assert.deepEqual(extra, [], `${name}/${mode} defines roles Ember lacks`);
    }
  }
});
