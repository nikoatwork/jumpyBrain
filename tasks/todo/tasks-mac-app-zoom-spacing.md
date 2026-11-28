# Keep Mac app navigation proportional at every zoom level

## Goal

When using ⌘+ or ⌘− in the Mac app, sidebar icons, labels, rows, and controls should scale together. Gaps within each group should stay even relative to the elements they separate, and ⌘0 should restore the original layout. Use T3 Code as the behavioral reference.

## Source findings

- jumpyBrain currently uses Electron’s built-in zoom menu roles. Its shared sidebar already uses spacing tokens, flex and grid layouts, and a viewport-dependent width. [Mac View menu](../../integrations/electron/window.mjs#L169), [sidebar styles](../../src/adapters/http-server/notes-browser.ts#L24), [sidebar resize logic](../../src/adapters/http-server/browser-sidebar.ts#L62).
- T3 Code routes the shortcuts to the main window, changes the Chromium zoom level by half a step, resets to zero, and realigns the macOS traffic lights after zooming. Its sidebar uses shared width and spacing values for layout. The source gives concrete points to compare. Measure the installed apps to establish which differences affect spacing. [T3 Code View menu](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/desktop/src/window/DesktopApplicationMenu.ts#L342-L378), [window zoom](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/desktop/src/window/DesktopWindow.ts#L445-L456), [sidebar layout](https://github.com/pingdotgg/t3code/blob/9eaac040dedb154405dd0ee24230e5ca35198111/apps/web/src/components/ui/sidebar.tsx#L390-L415).

## Tasks

- [ ] Reproduce and compare both Mac apps at the same window sizes. Record builds, zoom factors, and screenshots at default size, two steps in, two steps out, and after reset. Check a normal window and a narrow window near the sidebar breakpoint. Identify which groups shift and whether the shift comes from zoom step size, sidebar sizing or reflow, or native window controls.
- [ ] Fix the confirmed cause. Check whether consistent spacing and alignment in the shared sidebar layout are sufficient. Evaluate smaller zoom steps or zoom-aware native positioning where the baseline shows they would help. Preserve the intended narrow-window behavior and keep controls reachable when space runs out.
- [ ] Verify with the actual Mac shortcuts and View menu commands. Cover ⌘+ (including ⌘=), ⌘−, and ⌘0 with focus in the sidebar and editor, with the sidebar expanded and collapsed, and at the supported zoom extremes. Check for irregular gaps, overlap, clipping, and drift near the traffic lights. If shared styles change, check the affected layout in Chromium too. [Desktop smoke guidance](../../integrations/electron/electron.docs.md#L25), [focused testing guide](../../docs/testing.md).
- [ ] Where practical, add a geometry assertion to the existing window chrome smoke. Compare gaps, row heights, and icon-to-label alignment across zoom factors in the same layout state. Normalize rendered measurements for zoom or compare gap-to-row-height ratios, allow for subpixel rounding, and test breakpoint transitions separately. Capture the final before-and-after evidence in this list.
