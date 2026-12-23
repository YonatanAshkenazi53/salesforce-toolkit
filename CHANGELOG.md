# What's New — Admin Toolkit for Salesforce

Everything that ships, newest first, in plain language.

This file is the single source of truth for release notes: the in-app **What's New**
page (Data Studio nav + Toolkit home) renders it directly, and the Chrome Web Store
listing's "what's new" text is copied from the newest section. Write the notes here,
with the code. The newest entry's version must always match `manifest.json` — the
test suite enforces it.

The public story starts at 1.0.0. Internal development history from before launch
lives in `CHANGELOG_HISTORY.md` (repo only, never shipped — the packer only ships
`CHANGELOG.md` itself; no leading underscore, Chrome refuses to load unpacked
extensions containing root files that start with `_`).

## 1.1.1 — 2026-12-23

### Fixes
- **Dark theme:** about 40 labels, chips and notes that could not be read in dark are readable now, among them the green Success button, the run status chips and the notes in the run confirmation.
- **Data Deployment, Rescan:** it reads the Automation lists, both orgs' field lists and the parents' "synced" marks again, so a rule or a field added after the page was opened is picked up.
- **Data Deployment:** merging duplicates in a child object no longer clears the ticks on the other objects.
- **Field Cleaner:** after an undo, finished rows are no longer counted as blockers again (Delete Field could stay locked). Finished rows and a row's "not finished" line stay on the page when a late scan answer redraws the list. Copy values cannot be started twice.
- **Flows, Restore:** after a partly failed restore the restored flows are unticked, so a second press does not create a second draft of them.
- **History:** a card's opened sections stay open when the list is redrawn.
- **Schema and Picklists:** Re-load and Load values read the org's objects and fields again.

## 1.1.0 — 2026-12-22

### Data Deployment
- **Dry run.** Next to Deploy: a real write that Salesforce rolls back, so every validation rule, trigger, flow and duplicate rule runs on your own records and nothing is kept. It checks inserts and updates, the first 5,000 of an object or every selected record, and you can untick the objects to leave out.
- **A dry run is set up like the run.** The flows and validation rules ticked in the Automation panel are off for the dry run too, and back on when it ends, so it shows the result the real run would give.
- **A run says whether it did what the dry run said.** A run of the selection a dry run checked is compared with it, for every object and operation, and History keeps the table of the two.
- **A result you can read.** A dry run and a real run end the same way: one line that says what happened, and one drawer for each object with what was inserted, updated, refused and skipped, and the records behind each number.
- **A refused record says what refused it, and how to fix it.** The card names the validation rule, duplicate rule, flow, trigger or required field, lists the records it stopped and opens each one in the source org. A button switches the rule or flow off for the run; a duplicate refusal offers to pair the record with the one Salesforce names.
- **Every automation on every object of the deployment, up front**. The Deploy page lists the target's active validation rules, record-triggered flows and duplicate rules under each object, each with a tick that is remembered for the deployment. Ticked flows and validation rules are off during the run and back on after it, those of an installed package included; duplicate rules are never switched off, the bypass header passes them for the ticked objects.
- **Large deployments.** One run writes more than 100,000 records of an object and can be rolled back, and a restore point no longer needs the whole target object. The numbers are under Known limits.
- **A run that was cut off can be rolled back or continued.** A deployment is written to History before its first record, so a closed browser leaves a run you can still act on.
- **Missing parents are brought along.** When a record points at a parent of an object outside the deployment and the target does not have it, the run inserts that parent first.
- **Records a run wrote are recognised again.** Every object of the tree remembers which source record became which target record, so the next scan pairs them whatever their values are now.
- **Owners are kept.** A new deployment keeps record owners: each owner is found in the target by Federation ID, then by email and name, and a queue by its API name. The record editor and the compare window say who will own the record.
- **Matching.** How a record is recognised in the target is one sentence you fill in, with suggestions measured on the records of both orgs. Every object on the Deploy page opens its own matching, a parent outside the deployment can be found by several fields, and the lists say how each pair was found.
- **Duplicate names in one place.** Needs a decision lists every name used by more than one record with its merge, and a lookup that finds two parents of one name offers their merge instead of guessing.
- **The record editor.** A record opens with the values it will be written with, saved as you type, with a row for its owner and one for its record type.
- **A Deploy page that keeps up.** Opening a deployment reads every object of it again, your ticks are remembered, a line at the top names the next step, and Retry failed ticks exactly the records that failed.
- **History.** One History button for both apps lists what every tool did. The export of a run lists, field by field, the value before and after for every updated record.

### Data blending
- **Data blending.** Fill a sandbox from production without the real people in it. Suggest reads the records and proposes a treatment for each field, with real examples: names, emails, phones, valid card numbers that keep their last four digits, IBANs, ID numbers, streets, cities, postal codes, moved dates, or another value of a picklist's own list. The same value always becomes the same blended value, and the source org is never changed.
- **Blend from the Deploy page.** One action suggests the fields to blend for every selected record, and each record on the lists has its own blending mark.
- **Blended values hold together.** A title follows the blended first name, every person gets a name of their own, two different values never end on the same blended value, a value is made to fit the target field, and a free-text note takes the record's own blended values.
- **A blended record reads Synced.** A record already deployed with data blending is no longer listed under Changed on the next scan.
- **A report for every field.** The run log and History say, for each blended field, how many records were blended, written empty or left as written, and a sample is read back from the target after the run.

### Field Cleaner
- **One scan, one list.** Every scan reads everything and shows what must be fixed before the delete apart from what only breaks after it. Each scan ends by asking Salesforce whether it would accept the delete, and what it names joins the list.
- **Many more kinds are read.** Workflow rules, email alerts, approval processes, sharing rules, duplicate and matching rules, Lightning web components, Aura components, custom metadata, email templates, search layouts, custom report types, related-list columns, prompt templates, Agentforce actions, custom labels, and Apex that names the field only inside a string.
- **Every row can be fixed in place.** Remove, Replace, Edit XML and Delete, each with the change shown line by line before you confirm, a restore point, and Undo. Code gets Replace and an editor for each file.
- **Validation rules and flows.** A rule offers three ways to let the field go and warns when the rule would get stricter. A flow can lose the field's condition or a whole outcome and keep running. A fix that cannot work is switched off before the click, with the reason.
- **All at once, and Undo.** One screen shows every item that uses the field and what will be done to it, with a progress row for each. Undo sits on each row, and Undo all takes back the changes you tick.
- **Installed packages.** A component that came with a package is marked and has no fix button, a package field shows what the package itself built on it, and a package field is never called safe to delete.
- **Full metadata text scan.** One button reads the org's metadata as a whole and finds every file that names the field. The cost in API calls and time is shown before anything is read, and the result exports as CSV.

### Flows, Debugger and the rest
- **Flows: one list.** Versions and dependencies are one view with a tab for each kind of flow. Flows that call each other are drawn as a tree, and flows of an installed package are listed under their package.
- **Workflow rules.** A workflow rule can be backed up, deleted and restored like a flow, on its own tab.
- **Flow switches lists every flow.** Scheduled, autolaunched and screen flows are listed beside the record-triggered ones, with a filter box and one click to tick a flow's whole chain.
- **Apex Debugger.** Replay walks through a log step by step with the call stack and the variables. A log has a call tree and a flame graph, recursion is marked where it happens, and a log can be opened from a file or from pasted text.
- **Org health: guest access.** A new check for orgs with Experience Cloud sites shows what a visitor who is not logged in can reach.
- **Copy Permissions and Flow Access.** Copy Permissions shows every permission set, the licence-based ones included. Flow Access adds a flow to a permission set without touching its other permissions, and says which flows it leaves out.
- **Progress with the time left.** Every long load shows a bar, the step it is on and a time left that one slow item no longer throws off.
- **Report a problem**. A button next to What's New opens a GitHub issue form with the extension version and the browser already filled in.
- **You see when the Toolkit was updated.** The version stands beside the name, and the first open after an update says which version you are on.
- **A new look.** A new icon, and a loading animation to match.
- **Reviewed before release.** This version was reviewed several times and every confirmed fault was fixed with a test. A call to Salesforce that fails is now said as a failure and never read as an empty answer.

### Known limits
- A rollback cannot undo automation that already ran; hard-deleted records cannot come
  back; a Draft flow rewritten in place by ⚙ API versions has no previous copy to restore.
- Bulk API 2.0 cannot bypass duplicate rules, and no API passes a rule set to Block.
- **How many records — a deployment.** The lists of the Deploy page show up to 100,000
  inserts and 100,000 updates of an object. The records past a list are carried by the scan
  and selected as a whole with All, so one run writes them too. Under 2,000 records of an
  object go in synchronous calls of up to 200 records (the batch size, 1–200). From 2,000 the
  run uses Bulk API 2.0, in uploads of 10 MB each; the threshold can be changed per
  deployment. All records of an object are held in the browser's memory while the run works.
  The engine itself reads and writes an object in parts of 100,000 records, one after the
  other in Id order, and the counts of a run are the sums of its parts. What has been tested,
  between two scratch orgs, on a custom object of four fields with no automation and no
  duplicate rule: a scan of 120,000 records against 120,000 (102 seconds), one run that
  inserted 120,000 (under 3 minutes) and its rollback (7 minutes, verified), and one run that
  updated 120,000 (12 minutes) and its rollback (6 minutes, verified). Above 120,000 nothing
  was run against a real org; parts beyond that were measured without an org only (a simulated
  Salesforce: 1,000,000 records in 10 parts). Children were run under 120,000 parents (3,000
  children, each landed under the right parent); a child object with more than 100,000 records
  of its own still lists 100,000. Not tested at that size: data blending, and an org with
  flows, triggers or duplicate rules. A restore point is taken when the target object holds up
  to 250,000 records. Above that it holds only the records the run is set to update, relink
  or delete and a list of the records it creates, up to 250,000 of each; a run that changes
  more than that asks first and says it cannot be rolled back for that object. Example: 500
  updates of Contacts in an org holding 300,000 Contacts can be rolled back; an update of all
  300,000 cannot, so export them first or run it in a sandbox. Three cases still have no
  restore point above 250,000 records: an object written by upsert, an update of the source
  org, and a run closed before its end (its list of created records is never saved). This
  kind of restore point was run with the limit lowered for the test: 500 inserts and 2,000
  updates of an object holding 119,500 records, rolled back and verified. Try a
  large deployment in a sandbox first.
- **How many records — a dry run.** Never Bulk. 200 records of an object in each rolled-back
  transaction. It checks the first 5,000 inserts and 5,000 updates of an object and says how
  many it left out, or, when you choose so in its dialog, every selected record: a selection above
  100,000 records of an object is checked 100,000 at a time, and a record of one part is not
  seen by the rules of another. A dry run whose child object carries hand-picked records
  still checks the first 100,000 of the parent object.
  Measured on an object with no automation: about 1 minute for the first 5,000 of 50,000
  selected, about 4 minutes for all 50,000, about 7 minutes for 120,000 inserts and about 12 minutes for 120,000 updates; flows, triggers and rules make it longer. Duplicates inside the run are looked for among the
  first 1,000 records of an object that passed (the first 200 at some batch sizes, 50 and 100 among them).
  Up to 5 object levels in one dry run; a deeper
  deployment is not checked, so dry-run a smaller selection. Above 2,000 records the real
  run goes through a different API than the dry run did.
- **How many records — data blending.** Every record a deployment writes is blended before
  it is sent, through both APIs; data blending sets no limit of its own, so the deployment's
  limits above are the ones that count. It has not been tested on a very large Bulk job. The
  check after the run re-reads the first 2,000 written records of an object (example: of
  8,000 written Contacts, 2,000 are read back and the line says so; the other 6,000 went
  through the same code but were not read again), and Suggest PII treatments reads 200
  records of an object to make its proposals.
- **How many records — a scan.** Each list of an object (insert, changed, in target only,
  synced, needs a decision) holds its first 100,000 records, and link differs its first
  2,000. The page says when a list is cut, and how many records there are in all.
- **How many records — a rollback.** Never Bulk: 200 records in each call, for the deletes of
  what the run created and for the restores of what it changed. It needs the restore point
  of the run (see a deployment, above). Restore points are kept for the newest 10 runs; an
  older run can no longer be rolled back, so roll back soon or keep an export. Every record
  is counted, and the report names the first 5,000 deleted and the first 5,000 restored
  records of an object and the first 200 that Salesforce refused. Where a report holds no
  names they are read from the Recycle Bin of the org, up to 50,000 records. Example: a run
  that inserted 100,000 records is taken back in 500 calls, and its report names 5,000 of
  them and counts 100,000.
- **How many records — parents outside the deployment.** Before a run, the records that the
  ticked ones point at and the target does not hold are looked up and brought along: up to
  2,000 records in one run, up to 3 levels up (a parent, its parent, and the parent of that
  one), and only for an object with up to 10,000 records in the run. Past a limit no record
  of that object is brought along, its lookup stays empty and the run says so. Example: a
  run of 12,000 Contacts whose Accounts are not in the target looks up no Account: deploy
  Account first from Start with parents first, or run the Contacts in smaller selections.
- **How many records — files.** 📎 Files on an object copies the latest version of each file
  attached to the records the run wrote, each file downloaded and uploaded on its own, with
  no limit of our own on how many. A file larger than 35 MB is skipped and named in the
  result (example: a 40 MB video stays behind while the 2 MB PDF beside it is copied):
  upload it in the target by hand. A file the target record already holds is not copied
  again. No file is copied while data blending is on, because the body of a file cannot be
  blended: upload those files in the target by hand. With 📎 Files on an object, a scan
  also compares the files of its first 1,000 records that are in both orgs, and says so
  when there are more: a record past those can read in sync while a file of it is missing,
  so scan a filtered part to check the rest. Only the latest version of a file is copied: its
  earlier versions stay in the source, and a file edited in the source after an earlier copy
  arrives as a second file beside the old one.
- **How many records — Field Cleaner.** 📦 Stored values copies the values of a field into
  another for up to 100,000 records in one run, 200 in each call; with more, the page says
  so and a second run takes the rest. History can take a copy back when it wrote up to
  1,000 records; a larger copy has no undo, so tick the receipt CSV before it runs. The
  data verdict of a field counts every record; where Salesforce cannot count a field (a
  long text or an encrypted one) it reads the first 5,000 records and says the verdict is
  partial. 💾 Back up values (CSV) saves the first 50,000 records that hold a value; for a
  larger object export the field with Data Loader before deleting it.
- **How many records — Flows.** The paused and failed interviews of an org are read from
  its newest 2,000. Whether a workflow rule is active is read for the first 150 rules, one
  call each; the others say "state not read", and Setup shows their state.
- **How many entries — History.** History keeps its newest 100 entries at hand; older ones
  move to the archive kept on this PC.
- **How many records — Org Seeder (Labs).** A seed runs the deployment engine on every record
  of each chosen object, so the limits of a deployment above apply, Bulk API 2.0 from 2,000
  records included. A wipe deletes every record of an object, 200 in each call.
- **Which objects a data deployment takes.** Any object the API can read and create, standard
  or custom. The deployment builder marks the others where an object is picked, with the
  reason and what to do in the badge: "not deployable" for an object the API cannot read or
  create (field history, feeds, custom metadata records) and for files and attachments as
  objects of their own (use 📎 Files); "read the note" for one that needs care. Contact
  roles, campaign members, cases, tasks and other objects with no name of their own are
  matched by an external ID, a unique field, or the records they point at: check the key
  in 🎯 Pick Records before the first run. Price book entries are best added as a child of
  Product2, standard price book first. Users, record types, price books and other setup
  records are never created on the way: a lookup at one is matched, not copied. The Contact
  that belongs to a Person Account is left out and counted, because Salesforce creates it
  with the account.
- **Blended names after the update from 1.0.** This version blends a person's name from a
  larger list of names, so the same source value with the same key gives another name than
  1.0 gave. Example: a Contact that 1.0 wrote as one name is written under another name when
  1.1 deploys it again, while its Account, seeded by 1.0 and not deployed again, keeps the
  old one. Nothing is lost and records are still matched by their keys. To have the names
  agree, deploy or seed again with this version every object that holds the same people.

## 1.0.0 — 2026-11-02

The first public release. Two tools in one extension, working through the Salesforce tabs
you already have open — no separate login, no server of ours in between. Anything that
changes something in Salesforce shows you what it is about to do and asks first; where a
tool reads the org back afterwards it says "verified", and where it can only report what
Salesforce answered, it says that instead.

### Open source
- Data Deployment › Needs a decision: a name with copies on either side offers 🔀 Merge first — the copies in the source, the copies in the target, or both sides one after the other with one re-read at the end. After the merge the name is unique and the pair lands under 🟢 Synced when its values are equal. Different records that share a name are still told apart by hand, below the merge offer.
- The extension is **open source under the Apache License 2.0** (the LICENSE file, and the Licence
  page inside the app). The agreement you accept on the first start is version 3: it says so, and
  keeps the one thing that did not change — what you do to your orgs is your responsibility.

### Toolkit (the popup)
- **Flows** — every flow with its versions; delete the versions you tick (with a backup
  offered first, paused interviews and calling flows checked), back up versions as a file,
  restore a backup as a new Draft.
- **Dependencies** — what calls what, "what uses…" a field or value, blast radius, call
  chains, an export. **⏻ Flow switches** turn record-triggered and scheduled flows off and
  back on at the version that was active. **⚙ API versions** move flows to a newer API
  version and verify what runs.
- **Debugger** — start a one-hour trace for a user, read the logs line by line with
  automation analysis, compare two, open one in its own tab.
- **Lightning Pages** — every record page and its assignments (org default, app default,
  app + record type + profile), add or remove them, deactivate, clone, and "who sees what".
- **Field Cleaner** — everything that references a field (flows, failed flow runs,
  permission sets, layouts, Lightning pages, reports), fixed automatically where it safely
  can be; **replace** the field with another one instead of removing it, copy its access
  and its stored values; deprecate first; delete when nothing is left.
- **Copy Permissions** — one user's profile, role, permission sets, groups and settings
  onto another, adding only.
- **Flow Access** — grant flows to permission sets in one action.

### Data Studio

- **▸ record on the Deploy page.** Every Insert and Changed row opens the whole record — values and lookups in one editor: each writable field with the source's value (and the target's, on a Changed row) and a box for the value it is written with instead — one record, or one value for every ticked record of the list. Each lookup says where it lands in the target (the one record named like the source parent, several — the first wins, or none — empty) and is picked from the target org in the same dialog. Typed values are saved on the deployment per target org and written by ▶ Deploy; the run log and History say how many. A field the PII policy covers keeps its masked value.
- **🔗 Pair records by hand, redrawn.** The Match review says what a pair does (the record then shows under Changed or Synced instead of Insert), every candidate carries a bar, a % and a word for how alike the names are — the best of three measures: the start they share, the letter pairs in common, the words in common — with the three numbers on hover and "How the % is measured" in the dialog; both records open; a pair made here can be taken back; the memory line says how many pairs are remembered for the target org.
- **⚠ Needs a decision: merge first.** When a side holds copies, the per-copy "say what it is" question folds behind "Not copies but different records that share a name?" — merge above and skip it.
- **Flows page, drawn tighter.** The view strip and the Delete · Backup · Restore switch are sized to their words and share one row with the search; the restore drop zone is a card; the action button sits to the right. **Whole flow + subflows:** a flow that calls subflows offers "+ N subflows" — every version of the flow and of every flow down its subflow tree, selected in one click (on delete the parents go first and a subflow another flow still calls is flagged).
- **Deploy page: "Set one value on the N selected"** replaces "Edit the selected records" — it says what the bulk editor does, carries the count and sleeps at zero; the editor's header says that one value is written to every one of the N records.
- **Builder: "Check all targets" is gone.** A deployment is checked against every open org from All open orgs; the schema check stays in the import dialog, where a tree from another org needs it.
- **Plain words where codes were.** A scan on an expired session says which org to sign in to again instead of "SESSION_EXPIRED"; a merge that could not delete a copy says why in the sentence instead of "see the lines".
- **Field Cleaner: a flow fix can be undone from History.** The version that used the field comes back from its restore point as the active version (Salesforce numbers it anew); the fixed version stays as an obsolete version; the other deleted versions are under ↩ Restore points below the results, and the backup zip, when ticked, is on disk — the entry says all of it. The confirmation says that the way back exists.
- **"No undo" says why.** A disabled undo prints its reason next to the button — in History, in Deployment history and in a tool's own list — instead of a hover title only.
- **🔀 Merge, with many copies.** The copies are rows, not columns — twelve read like two: each row says what tells it apart (its values in the fields that differ), when it was made and changed, how many fields it has filled, with "oldest", "newest", "most filled" and the one ticked for you (the fullest, the oldest when they tie). Each field that differs lists its DISTINCT values, each with the copies that hold it — a lookup such as the owner shown by name — plus a value you type; the record that stays is marked on every field.
- **Parents first, visibly at work.** Each parent object's row carries a bar while its alignment is read — live on the one being read, quiet with "waiting · N ahead of it" on the rest — and the rows settle one by one as the checks finish; the card no longer looks frozen on first load.
- **🧾 History, in both top bars — the one history.** One feed of everything the Toolkit and Data Studio did, and when — grouped by day, then by the tool or deployment, with a search, an app filter and ⬇ Export all. Every line carries its actions: in Data Studio the run's fix · undo · open · report groups (roll back, retry, continue, which records, deploy, profile, report) and ↩ Undo of a tool's change; in the Toolkit ↩ Undo and ⬇ Report of a tool's change. History left Data Studio's sidebar; its full cards open from a group's "details".
- **History, easier to use.** Each run says in one sentence what it did and what failed, and its actions sit in labelled groups: fix (continue, retry), undo (roll back, which records), open (deploy, profile), report.
- **🔒 Masked fields can be unmasked.** The "N masked" chip on an object opens the list of its masked fields, says in plain words what masking does (a pseudonym or empty — never the real value, the source untouched), and unmasks one field or all of them.
- **Parents synced, with the records.** The parents card lists, for each outside parent object, the aligned records — the source record, the target record it lands on, and the field they are matched by.
- **All open orgs shows its progress.** Scan names the deployment being scanned and marks that cell while it runs.
- **⚠ Needs a decision, redrawn.** Each shared name shows the two orgs side by side — the copies in the source, the copies in the target, each side with its own 🔀 Merge button — and, for each source copy, one sentence to complete: it is the same record as #1 in the target, a new record, or not decided yet. **🔀 Merge all** walks every name whose org holds copies, one merge at a time, each with its own picker and confirmation; Cancel stops the walk. The merge dialog says what a person picks by (oldest, most filled) and takes all of one copy's values with one click; how the merge is done folds away.
- **Connected Orgs** — the orgs open in Chrome; rename, lock writes, or treat an org as
  production everywhere.
- **Data Deployment** — a saved deployment (a root object, the objects under it, how a
  record is recognised in the other org) opens on the 🚀 Deploy page: both orgs are read,
  every record sorted into insert / changed / only in target / synced / needs a decision,
  nothing ticked for you. A whole tree goes in one run, parents first; lookups connect;
  record-triggered flows, validation rules and duplicate rules can be paused or bypassed
  for the run (and what cannot be bypassed is said); ↻ Retry failed; the 🪪 identity field
  makes matching exact across orgs. A long run can be ⏸ paused after the batch in flight and
  ▶ continued later with the records not reached; closing the tab mid-run asks first.
  One button ticks every record the target lacks, in every object read, parents before children.
  Where a name exists more than once in one org, 🔀 **Merge** makes it one record: you choose
  the record that stays and, for every field that differs, the value it keeps; the copies are
  merged into it (Salesforce's own merge for Accounts, Contacts, Leads and Cases; for other
  objects what hangs under a copy is moved first, then the copy deleted) and both orgs are read
  again. A merge cannot be undone — the dialog says so.
- **All open orgs** — every deployment against every open org at a glance.
- **History** — every run with its counts, exports as CSV or JSON, and ↩ Roll back, which
  deletes what a run created and restores what it changed, then verifies.
- **Org Compare** — record counts of any objects between two orgs, by name, external id or
  a field you choose.
- **Org health** — one card per finding, each with its API cost first.

### Known limits
- A Toolkit tool's changes are listed in that tool's History; Data Studio's History lists
  deployments and rollbacks.
- A rollback cannot undo automation that already ran; hard-deleted records cannot come
  back; a Draft flow rewritten in place by ⚙ API versions has no previous copy to restore.
- Bulk API 2.0 cannot bypass duplicate rules, and no API passes a rule set to Block.
