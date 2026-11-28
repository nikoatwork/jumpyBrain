# Keep Mac app navigation proportional at every zoom level

## Outcome (2026-11-28)

With ⌘+/⌘=, ⌘− and ⌘0, the sidebar's rows, gaps and icons already scaled together. What went wrong was around the native window controls and the sidebar width:

1. **Traffic-light drift (main cause).** The native buttons don't zoom and stayed at y=18 while the 48px header scaled, so the header moved off them: −5pt two steps out, +3.8pt two steps in (at 100% the buttons sit 1pt below the header centre, the original calibration).
2. **Overlap when zoomed out.** The 76px traffic-light inset is CSS px, so it shrank with zoom. With the sidebar collapsed, three steps out (76%), the toggle started at 66.9pt, on top of the green button, which ends at about 70pt. It got worse at further zoom-out, and the expanded header's minimum leading column shrank the same way.
3. **⌘0 did not restore the sidebar width.** The resize script overwrote the chosen width whenever the viewport clamp tightened. In a 720pt window, zooming in two steps and resetting left the sidebar at 240px instead of 288px. Shrinking and re-widening the window had the same effect.

Zoom steps are not a cause: Electron's roles and T3 Code both step by 0.5 levels, and ⌘=, ⌘⇧=, keypad + and −, ⌘− and ⌘0 each moved exactly one step in the native app. Zooming the 720pt window into the narrow layout is ordinary responsive reflow, which T3 Code's breakpoint sidebar also does, so it is kept.

Fix (T3 Code's approach, plus the inset and width):
- `window.mjs`: the View menu's Actual Size, Zoom In and Zoom Out are custom items using the same accelerators and half-level steps. After a zoom they realign every editor window, because zoom is shared per origin. The host moves the traffic lights to `y = round(18 + 24·(zoom − 1))`, which keeps them centred on the zoomed header, and publishes `--native-zoom` alongside `data-native-mac`. It also does this at DOM ready (zoom persists per origin across reload and reopen) and after leaving full screen.
- `notes-browser.ts`/`folder-explorer-view.ts`: the Mac inset is `--native-controls-inset = 76px / --native-zoom`, a constant 76pt.
- `browser-sidebar.ts`: the chosen width is kept separately from the clamped width that is shown. Drag, keyboard and double-click behave as before.

Tested snapshot: worktree on top of `e605b074`, the final build of the committed source. T3 Code reference: [its source](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/desktop/src/window/DesktopWindow.ts#L445-L456) (`syncMacosWindowButtons` recentres the 14pt buttons on the zoomed 52px top bar; zoom ±0.5). I did not measure the installed T3 Code app, because it is the host running this agent and driving its zoom would disturb the parent session.

Verification:
- Native app, built from this worktree with a disposable Markdown root and gateway. I used real OS keystrokes (System Events `key code`, with the target confirmed frontmost) for ⌘=, ⌘⇧=, ⌘− and ⌘0, and the production View-menu items (their `click` handlers; AX menu clicking is not permitted in this session). Covered: 1200pt and 720pt windows at 100%, two steps in, two steps out and reset; focus in the editor and in a sidebar link (focus kept, note text unchanged, not dirty); sidebar expanded and collapsed at both extremes (25% and 500%); reload while zoomed; zooming while in full screen and then leaving; the 480pt minimum window. After the fix:
  - Group-gap/row-height (0.667) and icon-gap/icon-width (0.125) ratios, and the icon-to-label centre offset, are constant from 25% to 500%. Measured deviations are ≤0.01px.
  - Header-to-traffic-light offset stays −1.0pt ±0.3pt (rounding) everywhere in the 48px header (before: −5.0 to +3.8pt at two steps).
  - The collapsed toggle starts at ≥79pt at every zoom (before: 66.9pt at 76%, 35pt at 40%).
  - The 720pt window crosses into narrow at 110% and returns to a 288px sidebar on reset (before: 240px). No horizontal overflow at any step.
- Evidence (scratch, not committed): before/after sheet `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/zoom-before-after.png` (renderer captures with the API-reported native-button positions drawn on; this session has no Screen Recording grant, so native chrome is not in captures). Raw measurements and captures: `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/before/`, `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/before-extremes/`, `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/after/`, `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/after-matrix/`, `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/after-text/`. Harness: `/private/tmp/claude-501/-Users-monkey--t3-worktrees-jumpyBrain-t3-ecdfae92-f6c88d71434467be/61cae95a-66b5-473b-b6bd-3ae3ff3d69d1/scratchpad/zoom/`.
- `npm run build`: pass.
- `npx --package=playwright node scripts/window-chrome-smoke.mjs`: PASS. It includes the new View-menu zoom geometry assertion (ratios within 0.01 two steps in and out; traffic lights within 1pt of the 100% offset; collapsed toggle at 76pt + 12px three steps out; narrow-breakpoint round trip restores the sidebar width). Against the unfixed code, the same smoke fails at "two steps in: traffic lights stay centred on the header: 3.79 vs -1".
- Making the smoke runnable needed three fixes for pre-existing failures (clean `e605b074` failed at the first one): narrow layouts use the 40px touch toggle (still centred, y=4); narrow navigation auto-collapses the sidebar, so the loop re-expands it; saves now publish over the live socket, so the failed-save fixture answers a blocked `edit` RPC with a rejection instead of blocking `fetch` PUTs.
- `npx --package=playwright node scripts/sidebar-layout-smoke.mjs` (Chromium, shared resize script and sidebar layouts): PASS.
- `node --test test/electron-history-menu.test.js test/electron-live-network.test.js`: 6/6 pass.
- `git diff --check`: clean.

Limits:
- Native button pixels were not screen-captured (no Screen Recording or Accessibility UI grant). Positions come from `getWindowButtonPosition()` plus the 14pt button size. View-menu commands were run through the production items' handlers, not by clicking the physical menu bar.
- In narrow layouts the collapsed toolbar is 56px (40px touch toggle). The buttons centre on the 48px header row, so they sit 3pt above that toggle's centre at 100%, scaling with zoom (3.6pt at two steps in). This is pre-existing narrow geometry.
- At 25% the header (12pt) is shorter than the 14pt buttons, which sit at y=0.
- Ctrl+scroll and pinch zoom are disabled by Electron defaults and not covered.

## Goal

When using ⌘+ or ⌘− in the Mac app, sidebar icons, labels, rows, and controls should scale together. Gaps within each group should stay even relative to the elements they separate, and ⌘0 should restore the original layout. Use T3 Code as the behavioral reference.

## Source findings

- jumpyBrain currently uses Electron’s built-in zoom menu roles. Its shared sidebar already uses spacing tokens, flex and grid layouts, and a viewport-dependent width. [Mac View menu](../../integrations/electron/window.mjs#L186), [sidebar styles](../../src/adapters/http-server/notes-browser.ts#L24), [sidebar resize logic](../../src/adapters/http-server/browser-sidebar.ts#L62).
- T3 Code routes the shortcuts to the main window, changes the Chromium zoom level by half a step, resets to zero, and realigns the macOS traffic lights after zooming. Its sidebar uses shared width and spacing values for layout. The source gives concrete points to compare. Measure the installed apps to establish which differences affect spacing. [T3 Code View menu](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/desktop/src/window/DesktopApplicationMenu.ts#L342-L378), [window zoom](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/desktop/src/window/DesktopWindow.ts#L445-L456), [sidebar layout](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/web/src/components/ui/sidebar.tsx#L390-L415).

## Tasks

- [x] Reproduce and compare both Mac apps at the same window sizes. Record builds, zoom factors, and screenshots at default size, two steps in, two steps out, and after reset. Check a normal window and a narrow window near the sidebar breakpoint. Identify which groups shift and whether the shift comes from zoom step size, sidebar sizing or reflow, or native window controls.
- [x] Fix the confirmed cause. Check whether consistent spacing and alignment in the shared sidebar layout are sufficient. Evaluate smaller zoom steps or zoom-aware native positioning where the baseline shows they would help. Preserve the intended narrow-window behavior and keep controls reachable when space runs out.
- [x] Verify with the actual Mac shortcuts and View menu commands. Cover ⌘+ (including ⌘=), ⌘−, and ⌘0 with focus in the sidebar and editor, with the sidebar expanded and collapsed, and at the supported zoom extremes. Check for irregular gaps, overlap, clipping, and drift near the traffic lights. If shared styles change, check the affected layout in Chromium too. [Desktop smoke guidance](../../integrations/electron/electron.docs.md#L25), [focused testing guide](../../docs/testing.md).
- [x] Where practical, add a geometry assertion to the existing window chrome smoke. Compare gaps, row heights, and icon-to-label alignment across zoom factors in the same layout state. Normalize rendered measurements for zoom or compare gap-to-row-height ratios, allow for subpixel rounding, and test breakpoint transitions separately. Capture the final before-and-after evidence in this list.
