# v0.3.34 release verification

## Scope and feedback

- Patch beta from committed `master`, starting from `505a942d` plus the drawing title fix and release notes. The previous published tag is v0.3.33, published December 4 in Europe/Berlin. The original checkout contains untracked evaluation artifacts, so release preparation uses an isolated checkout.
- The live inbox check completed at **2026-12-12T13:19:06.783Z**. It scanned all received non-spam messages with no date bounds and complete pagination (two pages, October 20–December 11). Of 85 scanned messages, two were synthetic tests, 82 matched the feedback index and one new report described a drawing title reverting while Saved was visible. The drawing title fix covers the false save status and retry. The historical rejection remains unconfirmed. Previously parked org MCP access and the unrelated P3 smoke/Connect findings stay deferred. [Feedback index](../feedback.md) · [Drawing title follow-up](../done/2026-12-12_tasks-drawing-title-save-feedback.md)
- `npm run dogfood:status` found a superseded v0.3.21 candidate (`ace92efa`). The owner asked to cut the release. The final candidate has no normal-use window on the owner's Mac.

## Gate

- [x] On macOS 15.7.7 arm64 with Node 26.7.0 and QMD 2.8.3, the pre-bump candidate passed a clean locked dependency install, build, fresh signed desktop pack and packaged desktop normal/crash/recovery smoke.
- [x] Chromium passed note lifecycle and drawing title failure/retry. The 15 focused drawing/server/gateway/CLI tests passed. The copy-link smoke recovered from `c41b8b67` passed against this build through a prefixed hosted URL and the real Mac gateway. No fixture backend remained.
- [x] Reused the archived QMD 2.8.3/2.9.0 topic-page retrieval evidence and the code reduction's Chromium overlap, brain switching and uncertain-save checks. Their relevant implementation is unchanged since those checks. [Retrieval](../done/2026-12-10_tasks-retrieval-simplification-follow-ups.md) · [Code reduction](../done/2026-12-12_tasks-code-reduction.md)
- [ ] Run the release dry run and full versioned workflow.
- [ ] Verify the published tag, prerelease status, notes, version alignment and three assets.
- [ ] Archive the exact public notes and QA, and reset the pending notes.
