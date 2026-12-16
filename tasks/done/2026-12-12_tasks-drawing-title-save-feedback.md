# Drawing title save feedback

The December 11 Mac app report described a drawing title reverting after Enter while the toolbar showed Saved. The diagnostic attachment identified v0.3.33 and contained connection failures, timeouts and stale-generation responses. It did not identify the rename request or its result. [Feedback index](../feedback.md)

The hosted shell shared by the Mac app showed its previous Saved label as soon as a rename was dispatched and left it visible if the request failed. The title now has pending and failed states. A failed request retains the entered title for retry or Escape, and an in-flight rename counts toward the unload warning. The file remains guarded by its expected hash.

The [Chromium regression](../../scripts/drawing-title-smoke.mjs) failed on base `505a942d` because a held PATCH still displayed Saved. After the fix, the held request shows Saving title…, a simulated 503 shows Title not saved without changing the file, and a real retry renames the canonical file and survives reload. The exact historical response and the reporter’s Mac setup remain unverified.

## Correction, 2026-12-16

A second reading of the attachment found no failed request from the reporting tab, and none at the gateway after 08:17:16Z (the report arrived at 08:18Z). A rejected rename would have left one, so a failed save is unlikely. In 0.3.33 the title could be edited before the drawing had opened, and `rename()` then restored the old name without an error. Commit `144d85b1` (0.3.34) locks the title until the drawing is open. This explanation fits the code and the attachment but was not reproduced. Live requests were not recorded at that time; [they are now](2026-12-16_tasks-diagnostics-and-log-expiry.md).
