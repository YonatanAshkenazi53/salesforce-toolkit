# Backlog

Every ask the owner fires in chat lands here the same day, with how it was verified when it closed.
"Verified" means a live run, a test that pins it, or the owner's own hands — never "it should work".
Dates are absolute. Newest asks at the top of each list.

## Where the handover of 2026-11-07 stands (Opus, 2026-11-08)

Done, each with its live proof below: 1 ✂ Remove / ⇄ Replace inside every declarative blocker with the XML shown
(fde2b57) · 2 the ✎ XML editor for the declarative kinds (6e28fc9) · 3 the Matching kit for parents and every tree
card (a94d147) · 4 every object read on open, 🔄 Rescan all, Refresh state, a changed key re-reads its subtree
(a94d147) · 5 PII suggestions on the Deploy page with the record of each example, ▸ record "written as" (54ff606) ·
6 per-field before/after in the History JSON export (f4c74f4) · 7 the 1.1 QA sweep, docs/QA-1.1.md, findings fixed.
Opened by the work (below): a composite key for a parent OUTSIDE the deployment (engine bridge is single-field); the ✎
editor for Tooling/code kinds; ✂/⇄ on duplicate rules (waiting for the owner's word — standing rule); live-fix3.mjs
needs its live5/ folder. Not tested live: the ▸ record "No such column" retry (no such field for this user in npc).
Untouched, still waiting for the owner: fixture clean-up, master fast-forward, store submission, LinkedIn post.

## Open

| Ask (owner's words) | Date | Status | How it will be verified |
|---|---|---|---|
| "תתקן גם פה וגם בסרטון ונעלה היום את 1.1.1" (owner 2026-12-23) — fix the items left open from the scan too, put the fixes in the video, and release 1.1.1 today | 2026-12-23 | code done and packed (a0ccc76, gate 8,120, store build navigated live with no page errors); video and master/tag still open | Left: the video chapters recorded again on the 1.1.1 build (needs the screen); master fast-forward and tag v1.1.1 on the owner's word; the store upload is the owner's |
| "Damn, we need to scan for these issues" (owner 2026-12-23) — a scan of the whole extension for the three kinds of defect the recording found in released 1.1.0: (a) pale boxes with no text colour of their own, unreadable in dark theme; (b) a redraw after one row's action that reopens another row's finished state; (c) a list read once per page that Rescan does not read again | 2026-12-23 | fixed in the branch, NOT packed (1.1.0 is the released build) — 2026-12-23: (a) scripts/dev/contrast-scan.mjs measures every stylesheet rule in the running extension: about 40 text rules below 3:1 in dark only, now 0, plus 9 inline styles; dark gallery screenshots checked. (b) Field Cleaner: done blockers counted again after an undo, a row's failure line wiped by another row's redraw, Copy values re-enabled mid-run; Deploy: a child-only re-read cleared every object's ticks. (c) Rescan/Refresh/Load now read again: Automation lists, both orgs' describes, rule messages (60 s), Field Cleaner describes, Seeder describes, Schema object list. SEEN LIVE in the scratch orgs: a rule made in the target after the page opened is listed after Rescan, 0 page errors. Tests only: the Field Cleaner and tick fixes. Gate 8,109 passed | Each kind: the scan's hit list checked against the code, every real hit fixed with a test; kind (a) also with dark harness screenshots; gate green |
| Left from the 2026-12-23 scan, by choice — parent "synced ✓" verdicts are not re-checked by Rescan (the card shows their age and has Check again); Field Cleaner drops Done rows when a late scan answer redraws the list (their Undo stays in Undo all and History); a fixed row can come back from a scan read before the fix (rare order of events, unconfirmed); History cards' opened sections close on a redraw; Flows → Restore keeps succeeded items ticked after a partly failed restore (unconfirmed); builder hints on External IDs and five object pickers keep their first read until the view or org changes | 2026-12-23 | fixed in 1.1.1 (c11f417), tests in test/gaps-1223.test.mjs; not emptied on purpose: the Org compare and Readiness object tick-lists | Seen live: Rescan stamps and re-reads parents, History sections restored; the rest by tests |
| Light theme, from the same measurement: four small coloured texts sit between 2.6:1 and 3:1 on the page background (.ds-drift-row-yellow .ds-drift-row-pct, .ds-fa-low / .ds-sync-c, .ds-fm-leg-same, .ds-drift-row-green .ds-drift-row-pct) | 2026-12-23 | fixed in 1.1.1 (c11f417), tests in test/gaps-1223.test.mjs; not emptied on purpose: the Org compare and Readiness object tick-lists | Seen live: Rescan stamps and re-reads parents, History sections restored; the rest by tests |