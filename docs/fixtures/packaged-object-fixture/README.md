# Packaged-object fixture (2026-11-08)

The owner (2026-11-08): "צריך ליצור אובייקט חבילתי או פלואו מהסוגים האלו על אובייקט חבילתי ולבדוק" and "כל הטולקיט
שלנו צריך להתחשב ולהציג גם מטאדאטה על אובייקטים חבילתיים".

The managed package is **Declarative Lookup Rollup Summaries Tool (DLRS) 2.25**, namespace `dlrs`, installed by the
owner in npc and npc2 (the CLI's package install is refused by the session's permission classifier). It ships two
test objects with a lookup between them — `dlrs__LookupParent__c` and `dlrs__LookupChild__c` — createable, updateable,
triggerable. (`dlrs__LookupRollupSummary2` is custom metadata, not an object.)

What this folder deploys on top of them:

| component | kind | why |
|---|---|---|
| `dlrs__LookupChild__c.SFTK_Pkg_Tag__c` | Text field on the packaged object | the field Field Cleaner scans and deletes |
| `dlrs__LookupChild__c.SFTK_Pkg_Tag2__c` | Text field | the replacement for ⇄ |
| `SFTK_Pkg_Red_Needs_Tag` | validation rule on the packaged object | names the field (🔒); blocks a red child without a tag — the deploy fixture's records — unless the ⏸ panel pauses it |
| `SFTK_Pkg_Child_Trigger` | record-triggered flow (after save) on the packaged object | ⏻ Switches under the packaged object; reads the field in a decision (Field Cleaner rewrites it); calls the subflow |
| `SFTK_Pkg_Sub` | autolaunched subflow | "↰ called by 2"; a Get Records with two filters, one the field |
| `SFTK_Pkg_Auto` | autolaunched, no trigger | calls the subflow ("↳ calls 1") |
| `SFTK_Pkg_Parent_Sched` | scheduled flow on `dlrs__LookupParent__c` | the ⏰ Scheduled group on a packaged object |
| `SFTK_Pkg_Screen` | screen flow | the 🖥 Screen flow group; reads the packaged object filtered by the field; calls the child screen flow |
| `SFTK_Pkg_Screen_Child` → `SFTK_Pkg_Screen_Leaf` | child screen flow, then an autolaunched leaf | a three-level SCREEN tree (user 2026-11-08: "screen flow with child screen flow") |
| `SFTK_Pkg_Parent_Trigger` | record-triggered (after save, on create) on `dlrs__LookupParent__c` with a SCHEDULED PATH an hour later | "record triggered with subflows … with a scheduled path": the immediate path calls `SFTK_Pkg_Path_Now_Sub`, the scheduled path `SFTK_Pkg_Path_Later_Sub` → `SFTK_Pkg_Path_Deep_Sub` |
| `SFTK_Pkg_Sched_Sub` | autolaunched subflow of the scheduled flow | the ⏰ Scheduled tree |
| `SFTK_Pkg_Access` | permission set | field access to both fields (👀) |

Deploy: `cd docs/fixtures/packaged-object-fixture && sf project deploy start -o npc --source-dir force-app --test-level NoTestRun`
(then `-o npc2` for the deployment proofs). Deployed to npc 2026-11-08.

Records for the Data Deployment proof (npc → npc2): a few `dlrs__LookupParent__c` with `dlrs__LookupChild__c` children,
some of them red with no tag, so the target's validation rule refuses them unless the panel pauses it — inserted in
npc BEFORE the rule is deployed there, by the live script.

2026-11-10: `matchingRules/dlrs__LookupParent__c` (SFTK_Pkg_Parent_Name, exact Name) and `duplicateRules/dlrs__LookupParent__c.SFTK_Pkg_Parent_Dupes` (Allow + Alert, never blocks) — a duplicate rule on a packaged object for the Deploy page's ⏸ panel. Deployed to npc and npc2.


## fc-app — Field Cleaner on a packaged object (2026-11-10)

A second package directory. Org-built metadata on `dlrs__LookupChild__c` that uses `SFTK_Pkg_Tag__c`: a formula field, a list view, a field set, a compact layout, a page layout, a workflow rule (inactive) and a field update, a matching rule (inactive) and a report type. With the validation rule and the three flows of `force-app` the field has 13 places.

```bash
sf project deploy start -o npc -d fc-app
```

Redeploy after a Field Cleaner write test to put the references back.

## The rest of the kinds (2026-11-11)

`node build-more.mjs` writes `more-app/` — everything the Account demo has that this field did not: an Apex class and
trigger, a Visualforce page and component, an LWC with a schema import, an Aura component, a custom button, a lookup
filter (Contact.SFTK_Pkg_Lk__c → the packaged object), a scoping rule, an approval process, a quick action, an inactive
validation rule, a custom metadata record (SFTK_Live_Cmt.PkgRef), and an outbound message in fc-app's workflow file.

Deploy: `sf project deploy start -o npc --source-dir more-app --test-level NoTestRun`, then
`--source-dir fc-app/main/default/workflows`. Field Cleaner then reads `dlrs__LookupChild__c.SFTK_Pkg_Tag__c` in 32
places. Not possible here: an email alert whose recipient is the field (Email fields only).

## all-app — the kinds that were still missing (2026-11-16)

Owner: "with all the possible metadata's?" — `all-app/` adds, on `dlrs__LookupChild__c.SFTK_Pkg_Tag__c`: a Process
Builder process (`SFTK_Pkg_PB`, draft), a report on the fixture's report type (`SFTK_Pkg_Report`; a custom report
type's columns are written `Object$Field`), a picklist `SFTK_Pkg_Stage__c` and a path on it (`SFTK_Pkg_Path`) that
shows the field as a KEY FIELD of the step New. Deploy each folder of `all-app/main/default` with
`sf project deploy start -o npc --source-dir <folder> --test-level NoTestRun` (flows, reports, objects, then
pathAssistants).

The two twin Lookup Parents added by hand in npc on 2026-11-29 (`SFTK Pkg Parent Twin`, `SFTK PKG PARENT TWIN`), for the dry run's
look for duplicates INSIDE a run, were deleted on 2026-11-30 on the owner's word. To repeat that test, create two parents
whose names differ only by case (the second with the header `Sforce-Duplicate-Rule-Header: allowSave=true`): a dry run at
batch size 1 refuses one as a duplicate of the other; at batch size 200 both pass, as in a real run.

Not files here:
- a custom setting record: `sf data create record -o npc -s SFTK_Gap_Set__c -v "Name=PkgRef Field_Name__c='dlrs__LookupChild__c.SFTK_Pkg_Tag__c'"` (the setting comes from gap-kinds-fixture);
- the search layout: retrieve `CustomObject:dlrs__LookupChild__c` (mdapi format), replace `<searchLayouts/>` with
  `<searchLayouts><searchResultsAdditionalFields>SFTK_Pkg_Tag__c</searchResultsAdditionalFields></searchLayouts>`
  and deploy that file back — a bare object file with only the search layout is refused ("Must specify a non-empty label").

Field Cleaner then lists 34 kinds for the field (33 by the scan, the report by the on-request report scan). Kinds
that cannot exist for this field: lead-conversion mapping, assignment / auto-response / escalation rules and
entitlement processes (Lead / Case only), a dependent picklist and a service-channel priority (picklist fields), an
email alert's recipient (Email fields).

## total-app — things to remove from a PACKAGE field (2026-12-01)

`node build-total.mjs` writes `total-app/`: 29 org-built components on the package field
`dlrs__LookupParent__c.dlrs__Total__c` — 6 validation rules, 4 formula fields, 6 list views, 3 field sets, 3 compact
layouts, 3 page layouts, 4 flows (two active, two drafts), all named `SFTK_Tot_*`. With the package's own rule
`Not_42` and layout `Lookup Parent Layout` (read-only rows) Field Cleaner lists 31 places.

Deploy: `sf project deploy start -o npc --source-dir total-app --test-level NoTestRun`. Redeploy after a removal
test to put the references back.
