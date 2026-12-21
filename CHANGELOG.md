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

## 1.1.0 — 2026-12-17

- **Data blending: a note agrees with the record's own fields** (2026-12-21). A free-text field with the "replace what looks like PII" treatment used to keep the person's name and any number it could not recognise by shape. It now also replaces what the same record holds in its other blended fields, with the value each field was given. Example: the first name is blended to Frank and the tax ID to a code; a note that said "Call Dana, tax ID 98-7654321" now reads "Call Frank, tax ID" followed by that code. Another person's name written in the text is still not found: use Null for such a field.
- **Deploy: a dry run checks every selected record, also above 100,000** (2026-12-17). Choosing Every selected record in the dry run dialog used to stop at 100,000 records of an object. A larger selection is now checked 100,000 at a time, inserts and updates alike. Example: 120,000 records selected, 120,000 checked, none left as not checked.
- **Deploy: a roll back for an object of any size** (2026-12-17). A restore point used to need the whole target object, up to 250,000 records. For a larger object it now holds the records the run is set to update, relink or delete, and a list of the records the run creates; a roll back restores and deletes exactly those and reads nothing else. Example: 500 updates of an object holding 300,000 records can be rolled back from History. Not covered: a deployment where an object is written by upsert, because an upsert can update records nobody ticked. For an object above 250,000 records such a run asks first; export the records, or switch the write mode to Insert.
- **Deploy: a large run remembers all its records** (2026-12-17). A run of more than 100,000 inserts remembered the first 100,000 pairs of source and target record; it now remembers up to 250,000 of an object, and a deployment keeps 500,000 for each target.
- **Deploy: one run passes 100,000 records, and can be rolled back** (2026-12-15). An object with more than 100,000 records to insert or update goes in one run: the scan compares both orgs in parts, the lists show the first 100,000, and All selects the rest with them. A restore point now covers an object of up to 250,000 records, so such a run can be rolled back from History. Child objects follow: the children of every parent are scanned and can be ticked, also under the parents past the list. Run between two scratch orgs: 120,000 records inserted and rolled back, then 120,000 updated and rolled back, each verified by reading the org again, and 3,000 children inserted under 120,000 parents, each under the right one. A run that changes more than 250,000 records of one object asks before it starts, because it has no restore point; export the records first, or run it in smaller parts.
- **A fix on a duplicate refusal** (2026-12-14). When a dry run reports that a duplicate rule would refuse a record, the card now offers two ways out. Pair with the record Salesforce names: the two become one record for the deployment, so the next run updates it or leaves it instead of inserting a second one, and the pairing can be taken back. Or, where the rule only alerts, bypass duplicate rules on that object for the run. No rule is switched off or edited.
- **Custom labels in the Field Cleaner scan** (2026-12-14). A custom label whose text names the field is listed in its own group. It never blocks the delete; the group says what happens to the label and what to do.
- **Dry run: choose which objects it checks** (2026-12-13). The dry run dialog lists every object of the run with a tick, all ticked. Untick one to leave its records out of this dry run; they stay selected for the real run, and the result names what was left out. A new parent is still sent with its ticked children, because Salesforce cannot check a child without the parent it points at.
- **Data blending: blend only the records you mark** (2026-12-13). On the Insert and Changed lists every record has its own blending mark, beside Blend all and Blend only the ticked. A record marked off is written with its real values while the others are blended; the list, the bar under it and the confirmation of the run each say how many are not blended.
- **Deploy: a lookup that finds two records offers their merge** (2026-12-13). When a record points at its parent by name and the target holds two parents of that name, the run does not guess: the result names both records and offers to merge them. After the merge both orgs are read again, and the next run links to the record that stayed. If they are different records, the card says how to tell them apart instead.
- **Replay a debug log step by step** (2026-12-12). The Apex Debugger has a Replay button on an open log. It opens the log in a new tab and walks through it like a debugger: step forward, back, over and out, the call stack, the variables with what changed on each step, and breakpoints that stop every time a line runs. Variables need a log taken at the FINEST level for Apex code; on a lower level the panel says which level to set.
- **A deployment ends with one result you can read** (2026-12-12). A real run now ends the way a dry run does: one line that says what happened, one table of what was inserted, updated, refused and skipped for each object, and a card with what to do for each reason a record was refused. The step-by-step log is still there, folded under the result, and opens by itself when a run did not finish.
- **Data blending: a record you already deployed reads Synced** (2026-12-09). The scan used to compare the source's real value with the blended value in the target, so every record written with data blending was listed under Changed for ever. A blended field is now compared as the run would write it, and updating a record writes the same blended name and e-mail the first run gave it.
- **You see when the Toolkit was updated** (2026-12-09). The installed version stands beside the name, and the first time you open the Toolkit after an update one line says which version you are on now, with a link to What's New.
- **Field Cleaner: components from an installed package are marked** (2026-12-09). A flow, Lightning page, layout, validation rule or Apex class that came with a package shows a package badge and no fix button, because Salesforce refuses every change to it. The header counts them apart, the bulk button leaves them out, and one line says what can still be done.
- **Deploy: the automation ticks stay with the deployment** (2026-12-08). The flows, validation rules and duplicate rules you tick in the Automation panel are remembered for each deployment and target. Open a parents-first step, or another deployment, and come back: the same ones are ticked, like the records you ticked. A flow or rule added to the org since then starts unticked.
- **Deploy: a run brings along the missing parents outside the deployment** (2026-12-07). When a record you deploy points at a record of an object that is not part of the deployment, and the target does not have it, the run now inserts that parent first and the record lands connected, instead of landing with an empty lookup. Example: a deployment of Contacts only, where the Account of a ticked Contact is not in the target: the run inserts that one Account, then the Contact under it. The confirmation and the dry run list what is brought along, ↩ Roll back takes it back with the run, and only the records the run needs are brought, never the whole object. Users, groups, record types and price books are never created this way. Since 2026-12-08 this also covers a record the run updates: a Changed Contact whose Account is not in the target gets that Account inserted first.
- **Deploy: a record written without its parent is recognised as the same record** (2026-12-07). A child record that an earlier run wrote without its parent, for example a Contact whose Account was not part of that run, used to be listed under Insert again, with its own copy under In target only, so the next run would have created it a second time. The plan now recognises it by the pair the deployment kept from that run, or by the identity field, and lists it once under Link differs, where a tick connects it to its parent. The records under such a record are listed and can be deployed in the same run.
- **Dry run: it does what you ticked** (2026-12-06). A validation rule or flow ticked in the Automation panel is now switched off for the dry run too, and back on when it ends, so the dry run shows the result the real run would give. The dry run still writes no record. Its confirmation names what is switched off and for how long.
- **Deploy: flows of an installed package can be switched off for a run** (2026-12-05). The Automation panel of a deployment now lists the record-triggered flows of a managed package beside the org's own, marked with the package name, and a ticked one is switched off before the first write and back on at the same version when the run ends. Until now they were only named as flows that stay on. Example: with Animal Shelter Starter installed, the six flows on Animal and the one on Breed can be ticked together with the package's validation rules.
- **Org health: what a visitor who is not logged in can reach** (2026-12-04). A new check for orgs with Experience Cloud sites. It reads the permissions of each site's guest user, the objects it can read, their Default External Access and the guest switches of Sharing Settings, the settings that the 2026 data thefts from public sites read through. Each finding says where to change it, for example "API Enabled is on for the guest profile: switch it off in its System Permissions". Read only: nothing is changed.
- **A Deploy page that says what to do next** (2026-12-04). A line at the top of a deployment names the next step of four: merge duplicate names, pick records, dry run, deploy. Its button takes you there. After a dry run that refuses records, the Deploy button says how many will be left out, for example "Deploy 32 selected into the target — 2 will be left out". The options of a run (engine, batch size, duplicate rules, delete mode, restore point) are one line that opens when you want to change them.
- **Fix a refusal from its card** (2026-12-04). A record the dry run or the run refused opens in the source org from its name on the card. When a validation rule or a record-triggered flow refused it, a button on the card switches that rule or flow off for the run and back on after. A dry run now shows the same drawers as a run: one per object, opening on the records that would be refused.
- **The result of a deploy, in drawers** (2026-12-03). A finished run now ends on one headline and one closed drawer per object, with its bar and its numbers: created, updated, failed. Open a drawer to see the records of the run, the failed ones first with the reason. Every record has a link that opens it in its org and View, which opens the record window of the Deploy page: for a record that was refused, fix the value there and deploy it again. The lines of the run are still there, folded under "Step by step".
- **A deployment is read again when you open it** (2026-12-03). Opening a deployment that was read before now reads every object of it again, so the numbers on the page are the orgs as they are now and not as they were on the last visit. A scan made in the last minute is kept as it is.
- **Field Cleaner: a warning before a validation rule gets stricter** (2026-12-02). Taking a field's condition out of a rule whose conditions must all be true leaves a rule that refuses more records: `AND(Amount > 100, ISBLANK(Ext))` becomes `Amount > 100`, which refuses every record above 100. The dialog now shows the formula as it is and as it would be, and chooses "Switch the rule off" first. In All at once every validation rule now has Switch off as a choice of its own next to Remove and Delete; the plan reads each rule and picks Switch off where a cut would make the rule stricter or the field is in every condition, with the reason on the row. The cut is still there if the stricter rule is what you want.
- **A time left you can rely on** (2026-12-02). The time left of a counted run was the time so far divided over the items done, so one item that hung made the estimate climb for every item still to come (5 minutes turning into 26). It is now the usual time of an item multiplied by the items left, it does not grow while one item waits, and the line says when the item in work is taking longer than the others.
- **Data blending: no two different values end on the same blended value** (2026-12-02). In a large run a few different source values could end on one blended value: of 100,000 different seven-digit numbers, 988 shared a result with another, and so did 112 of 100,000 ID numbers. Where the target field is unique, the second record was refused. A run now keeps a register of the values it gave, as it does for names: a blended value already given to a different source value is passed over and the next one is taken. This covers ID numbers, phone numbers, social security numbers, digits, card numbers, IBANs, e-mail addresses, streets and pseudonyms. The same source value still gets the same blended value, in this run and in later runs into the same org. A city, a postal code, a moved date, a picklist value and a first or last name on its own still repeat, as they do in real data. When a field is too short to hold that many different values, the run log says how many share one.
- **History: a run next to the dry run before it** (2026-12-02). When you deploy the selection a dry run has just checked, the run's card in History now holds a table of the two: for every object and operation, what the dry run said would be written and refused, what the run wrote and refused, and whether they agree. A record refused in only one of them is named with its error. A dry run's own card now shows its updates as well as its inserts.
- **Data blending: every person gets a name of their own** (2026-12-02). A run used to choose among 4,096 full names, so in a large run many different people ended with the same blended name. The name lists are now about a hundred times larger, and a run keeps track of which name went to whom: a person whose name is already taken by somebody else gets the next free one, with a title and an email address that agree with it. The same person twice in the source is still the same person twice in the target. Company names work the same way. The names given are remembered on this computer per target org, so a later run gives each person the name they had before. Names blended by an earlier build come out different after this update.
- **Data blending: values are made to fit the target field** (2026-12-01). A blended value is now made for the field it lands in: the shorter of the two lengths, and, where the target's picklist is restricted, only values the target accepts. The dry run also checks a unique target field: a fixed value on it is an error, a value from a short list (names, cities) is a warning, and both say which treatment to use instead.
- **Data blending: related fields agree** (2026-12-01). A title such as Salutation follows the blended first name: Mr. beside a man's name, Ms. or Mrs. beside a woman's, a neutral title beside a name that can be either. A new treatment, "Postal code, same area", keeps the opening part of the code and changes the rest, so the code still agrees with a city and a state that are kept.
- **Data blending: a report per field, and long text** (2026-12-01). The run log lists every blended field with how many records were blended, written empty, empty in the source or left as written; History shows the same on the object's chip. The suggestions window offers every long text field, and one button sets them all to be written empty, because a name written in a sentence is found by no detector. A run of 100,000 records also holds far less memory while blending.
- **Data blending: a picklist such as Salutation gets another value of its own list** (2026-12-01). A picklist field used to offer only "write empty". It now offers "Another value of the list": one of the field's own active values, never the original, and the same value always becomes the same one. A list with a single value is written empty, and the note says that a target whose list is restricted and shorter can refuse the value.
- **Field Cleaner: a package field shows what the package itself built on it** (2026-11-30). The validation rules and page layouts a package ships are readable by the org, and Salesforce's dependency index never lists them. The scan now reads them for the object and lists the ones that use the field, marked with the package and read-only: they open and lead to Setup, and carry no fix or delete button. The note under the list names what stays hidden — the package's Apex and flows — and says to ask the vendor about them.
- **Debugger: a call tree and a flame graph of the transaction** (2026-11-30). A log now has an Execution section. The call tree shows what ran inside what — triggers, methods, flows and their elements, queries, DML, callouts — with the total time of each row, its self time, and the queries and DML inside it; the same unit is one row at each level, and one button opens the slowest path. The flame graph shows the same transaction over time: each bar is a unit, what it ran sits under it, a click zooms into a bar, and exceptions are marked on the time axis. Every row and bar leads to its line in the log. The section is built when it is opened, so reading a log costs what it did before.
- **Debugger: recursion is shown where it happens** (2026-11-30). A unit the Recursion / Loop detection lists is marked LOOP in the call tree and outlined in the flame graph, and each line of the Recursion banner opens the call tree at the place where the unit started again. The detection also finds a flow that its own save starts again through another object, which it could not see before.
- **Debugger: open a log from a file or from pasted text** (2026-11-30). Open a log reads a .log file you downloaded, or text you paste, on this computer and analyses it like a log of the list. The org is not asked for anything and nothing is uploaded. A text that is not a Salesforce debug log is refused with what to open instead.
- **Deploy: every name used by more than one record is listed with its merge** (2026-11-30). The card that counts names used by more than one record opens the Needs a decision tab. The tab now lists each of those names also when nothing is left to decide — every copy is already paired by the identity field or by the pairs kept from earlier runs — and says what the scan did with each copy: paired, created by a run, or left as it is. The merge is offered for each name. A scan made before this needs Refresh state once, and the tab says so.
- **Deploy: the Changed and Synced lists say how each pair was found** (2026-11-30). A pair is found by the matching rule, by the identity field, or by the pairs kept from earlier runs. Each row of Changed, Synced and Link differs carries its mark, and a row of chips narrows the list to one of the three. The lists also say what they mean: Synced holds the pairs whose compared fields are equal, Changed the pairs where a compared field differs.
- **Flows: package flows stand under their package** (2026-11-30). On the Package flows tab the rows are grouped by package, packages in alphabetical order and the flows of each in alphabetical order, each group with a heading that counts its rows.
- **Parent matching: suggestions measured on the records** (2026-11-28). In the window that sets how a parent is found, Suggestions asks for one field or for the most unique combination of up to 3 fields. Both are ranked from the records of the two orgs, read once: how many records hold the key and how many it names alone. A combination is offered only when it does better than the best single field. A field that is unique in each org but shares no value between them is left out and named. Composite is greyed out, with the reason, when the parent has a single field to match by.
- **Flows: workflow rules can be backed up, deleted and restored, and have their own tab** (2026-11-28). A workflow rule built in the org has a tick box like a flow. Backup downloads its definition; Delete reads and downloads it first, asks, deletes and re-reads; Restore re-creates it from a backup, inactive, and never overwrites a rule that exists. The actions a rule fires (field updates, email alerts, tasks, outbound messages) are separate components: they are not in the backup and a delete leaves them in the org. A rule installed by a package stays read-only. Process Builder processes and workflow rules each have a tab beside the kinds of flow, and the page separates the org's own flows from package flows.
- **Deploy: a run says whether it did what the dry run said** (2026-11-27). When Deploy runs the same selection a finished dry run checked, the run is compared with it per object and operation, and the refused inserts record by record. The log ends with "Dry run and real run agree", or with what differed and which records; the result is kept on the run in History.
- **Deploy: a run that was cut off can be rolled back or continued** (2026-11-30). A deployment is now written to History before its first record, so a run that ends with the browser, the extension or the computer stopping leaves an entry marked interrupted. ↩ Roll back takes back what it wrote; ▶ Continue scans and offers what is left. Tested on 50,000 records: the run was killed while writing, all of it was found and rolled back. Deployments from the Deploy page only; Transfer and sequences are not covered yet.
- **Deploy: a dry run can check every selected record** (2026-11-30). With more than 5,000 records of an object selected, the dry-run dialog asks how much to check: the first 5,000 of each object, as before, or every selected record, up to 100,000. Each choice says how long it will take.
- **Deploy: one run writes up to 100,000 records of an object** (2026-11-30). A run writes what the lists of the scan hold, and a list held 5,000 records; it now holds 100,000, for inserts and for updates each. A large object goes to Bulk API 2.0 in as many uploads as its size needs, 10 MB each, where it used to be one upload whatever its size. If one upload fails, its records are marked unconfirmed, the uploads after it are not sent, and ↻ Retry failed lists them. A run remembers up to 250,000 written records of an object, so a later scan recognises them. Reading the result files of a Bulk job takes about an eighth of the memory it took. Data Studio reads the records of a large object in parts, where a scan of 100,000 records used to stop on the size of one message.
- **Deploy: a dry run finds duplicates inside the run** (2026-11-29). A real run writes in batches, and a duplicate rule compares each record with the batches written before it; a dry run sent an object in one call, so two records of the same run that duplicate each other both passed, and the real run then refused one. The dry run now sends the records that passed once more, dealt into calls that stand for the real run's batches (the deployment's batch size, or 200 through Bulk), and refuses what a duplicate rule would refuse there, saying that the duplicate is another record of the same run.
- **Deploy: a dry run checks every selected record** (2026-11-27). It used to check the first 200 records of each object. Now the selection is sent in as many rolled-back transactions as it takes, 200 records of an object in each, up to 5,000 of an object; a child always travels with its parent, and the children of a refused parent are not sent. Updates are checked the same way. A record of one transaction is not seen by the rules of another.
- **Flows: package flows are part of the list** (2026-11-27). A flow installed by a managed package is listed in its place by name, with a lock and the name of its package, and the tabs count it. It still cannot be ticked, deleted, backed up or changed. Workflow rules are listed too, under Other: each with its object, whether it is active, a lock when a package installed it, and a link that opens it in Setup.
- **PII treatments: a city and a postal code get their own treatment, and every option explains itself** (2026-11-27). A city is written as another city name and a postal code keeps its length and format (digits stay digits, letters stay letters); until now a ticked city or postal code was written as a long code. In the list of treatments, hovering any option says what it does and shows what it would write for a value of that very field; the closed list carries the explanation of the treatment it shows.
- **Deploy: records a run wrote are recognised again, whatever their values are** (2026-11-26). A run now remembers, for every object of the tree and not the root alone, which source record became which target record; the next scan pairs them from that memory before any field is compared. So a child record written with data blending is no longer listed under Insert a second time. Where the target has the identity field (SFTK_ID__c), each new record also carries its source record's Id, written by the run itself, and every scan reads that field first: the pairing then lives in the org and works from any computer. A run on a target without the field says so and points to Identity… on the Deploy page, where the field is created and the remembered pairs are stamped. The identity field is never compared and never overwritten by an update. The tree shows per object how many records were recognised by the identity field and how many from memory.
- **Deploy: a dry run checks updates too, and says the operation** (2026-11-26). The updates of changed records are sent in a transaction Salesforce rolls back, like the inserts, so their validation rules, triggers, flows and duplicate rules answer before the real run. The result table has a row per object and operation (Insert, Update), and every refusal card carries the operation next to the reason and the record names. The target is re-read before and after: a record that changed would be reported as an error. Deletes, relinks and pulls are still not checked.
- **Deploy: a dry run you can read** (2026-11-23). The result is one table at the top: a row per object with how many records were in the dry run, would be written, would be refused and were not checked, and a total that is the headline's number. Under it: the reasons for the refusals, any error, and what a dry run does not cover (for example, files and deletes). The engine's notes use plain words.
- **Flows: a kind tab says which flows of a tree it counts** (2026-11-23). Under Screen, Record-Triggered and the other kind tabs a tree is still shown whole; a flow of another kind in it is dimmed and labelled with its kind, and the tree says how many of its flows are of the tab's kind.
- **Deploy: the owner is found on its own** (2026-11-22). The "Match owners by" boxes are gone. Each owner of the source is looked for in the target by Federation ID, then by email and name, then by email, then by name; a rule that finds more than one user is never taken as an answer, and an owner no rule settles gets the fallback. Inserts and updates use the same rule (an update used to look by name only). The run speaks of owners only when one was not found.
- **Flows: a managed package flow is marked on Switches too** (2026-11-22), as it already was on API versions and, in its own section, on the list.
- **PII: plainer words** (2026-11-22). The screen speaks of data blending and blended values; the pseudonym option says what it writes: a code made from the value, the same code for the same value, which cannot be turned back.
- **Flows: the list is the only view, and it carries the dependency tools** (2026-11-22). The separate Dependencies section is gone. On the list: a "What uses…" search that narrows the list to the flows whose metadata mentions a field, an object or a value, each with its count and with a line that says how much of the org was read; Export report and Rescan beside it; on every flow a blast radius button and a chain button; on every version who created and changed it, when, and its API version; and the flows of managed packages at the end of the list, read-only.
- **Deploy: who "You" is as the fallback owner** (2026-11-22). The fallback owner list says who "You" is today, and marks that person's own row: "You" is whoever runs the deployment, the row by name stays that user.
- **Debug logs: a bigger loading cat** (2026-11-22). The log list shows the full-size cat while it loads, purges or deletes.
- **Needs a decision: which org is the source, which the target** (2026-11-22). Wherever the tab names an org it now says its side, as a small SOURCE or TARGET label beside the name, so two orgs with similar names cannot be confused. A child object's names that one org holds more than once are now listed on that object's own Needs a decision tab, with the merge; the note about them has a button that opens it.
- **A second review, and its fixes** (2026-11-22). The code changed since the first review was read again by independent reviewers, and all 25 defects they confirmed are fixed, each with a test. Among them: every CSV export now guards cells a spreadsheet would run as a formula; a deploy that Salesforce is still working on is no longer shown as refused; a validation rule whose switch-off got no answer is treated as possibly off and is switched back; the matching rule shows what the scan really uses until you change it, and its examples come from the same pairing as its counts; a fallback queue is spoken of only where it takes the object.
- **Deploy: a parent outside the deployment can be found by several fields** (2026-11-21). The parent's matching dialog offers Composite: a second and a third field, tested against both orgs before it is used. A run, an update, the comparison of a lookup and the parents' check all read every field of the key and compare them together. A parent with one of those fields empty is not found by the key, and the run says so.
- **Flows: Select All takes only the kind on screen** (2026-11-21). With a kind tab picked, Select All ticked every flow of the org; it now ticks the flows of that kind and the search.
- **Field Cleaner: Agentforce actions, topics, agents and bots have their own groups** (2026-11-21). The full metadata text scan listed them under Other components. A field named in the description of an action or in the instructions of a topic is listed as something that breaks later, since an agent acts on that text.
- **Matching: a suggested rule no longer blames a filled field** (2026-11-21). In Try another rule, a rule of several fields warned that a field adds almost nothing when it was the field before it that was empty, and took points off the rule for both. Each field is now counted on its own.
- **When the org is out of API calls** (2026-11-21). Every tool was checked against the answer Salesforce gives at the daily limit. Three places said it badly and now say it in words: Org health showed Salesforce's raw answer on each card; the Deploy page showed a message for nine seconds and then read as if no read had been tried, and now keeps the reason on the page, naming the org, until a read finishes; Picklist Manager showed the raw answer in its object list.
- **Field Cleaner: Edit XML on a page layout and a Lightning page** (2026-11-21). The 🔍 of a layout or a Lightning page has ✎ Edit XML next to ✂ Remove. It is the editor the other kinds have: the XML as the org holds it, ✓ Validate that writes nothing, the changed lines shown before the deploy, a restore point, and ↩ Undo in History. A flow is not edited this way: a flow deploy makes or overwrites a version, so it stays in Flow Builder and under ✂ Remove.
- **Deploy: blend every selected record in one action** (2026-11-21). The action bar has 🎭 Blend the N selected: it reads every record selected for an insert or an update, in every object, and suggests which fields to blend, each with a real example. One Apply covers them all and saves the rules; a chip next to the selection says how many fields are blended. Every selected record is read, 200 at a time, up to 2,000 an object, and the window says when it read fewer. Under a PII policy three things changed: an update writes an empty value into a blended field the source holds empty, where it used to leave what the target had; an update of the source never copies a blended value back over the real one; and the audit after a run reads back up to 2,000 records an object, where it read 200. A scan now says when the policy blends a field the record filter names, since records written under it cannot be found by that filter again.
- **Flows: one list, with the kinds of flow on it** (2026-11-21). Versions and Dependencies are one view, Flows. The list has the tabs All, Record-Triggered, Screen, Auto-launched and Scheduled, each with its count, and every flow shows its kind as an icon. A flow that calls subflows is shown with them when it is of the kind picked. The dependency tools are on the list itself (see the entry of 2026-11-22).
- **Log viewer: text size** (2026-11-21). The A−, A and A+ buttons sit at the right end of the filter row, named Text size.
- **Deploy: duplicate names are in one place** (2026-11-21). Needs a decision now also lists the names that only one org holds more than once, under the questions: each name with its copies as links, what a run does with them, and a Merge button. The warning above has four short steps, each with its button, and a button that opens the tab. On a child object the warning shows only the two steps that apply.
- **Log viewer: Hide noise hides the limits block** (2026-11-20). In a short log the button hid nothing, because the governor-limits and profiling blocks were not counted as noise. They are now hidden from their first line to their last, with their indented rows, and the button says how many lines it hid, or that the log has none to hide.
- **Smaller fixes** (2026-11-20). Copy Permissions shows one loading cat, larger and centred, where it showed two. The duplicate-names warning on the Deploy page says which names are listed under Needs a decision and what happens to a name only one org holds. The builder's target card is headed "Target".
- **Pick Records: the matching rule is one question** (2026-11-20). "How do we know a record is already in the target?" is answered with a sentence you fill in: it has the same Name, and the same Email, up to four fields. A unique-ID field is one more field in the list. Under the sentence the rule is checked on the records of both orgs as you change it: how many are already in the target, how many are new, how many it cannot tell apart, each with a real example. When the rule leaves records it cannot tell apart, other rules are checked the same way and a clearly better one is offered with its score; nothing changes until you press Use it. One switch ignores small differences (capitals, spaces, phone punctuation). A rule that was never set is shown as the scan reads it, exact; the switch turns on with the first field picked for a new rule and is saved with it. A saved rule keeps its own settings. The other rules and the full numbers are behind Try another rule and Full report.
- **Deployment builder** (2026-11-20). The fallback owner sits under the match fields as step 2, every match option explains itself on hover with an example from the target org, and the source and target cards are the same height.
- **Record owners: the source's owner, a user or a queue** (2026-11-20). A deployment that keeps owners now keeps queues too: a record owned by a queue goes to the target queue with the same API name, when that queue takes the object. One picker says who gets a record whose owner is not in the target: you, a user of the target, or one of its queues. A queue picked there is used only on the objects it takes; on the others a new record belongs to you and a changed record keeps its owner, and the run says so. The object names in the root-object list are readable in dark mode.
- **A review of 1.1 and its fixes** (2026-11-20). Every change of this version was read again and 76 faults were fixed. The ones that matter most: Delete Field always deletes the field you confirmed, even if you pick another one while it works. A scan that could not read some kinds no longer says nothing was found. History keeps changes past its 100 newest in an archive you can list, undo and back up, and Clear All in Data Studio no longer removes Toolkit changes. A dry run no longer deletes records that were already in the target. A second deployment run reads each rule again before switching it. Suggest PII and the mask in Fields & mapping keep the rest of the saved deployment. Flow Access and Copy Permissions never send a change to another org after the session ends. CSV exports are safe to open in a spreadsheet.
- **Field Cleaner: each item shows its own progress** (2026-11-20). During All at once and Undo all, every item gets its own row under the main bar. Its three-part bar fills as the item is read from the org, changed in Salesforce and read again to verify, one item after the other. A finished row keeps its result; a refused one turns red and says why.
- **Field Cleaner: a clearer done line** (2026-11-20). After a fix, the row shows what was done as a green chip (Deleted, Removed, Replaced), then what happened in plain words, then a small mark when the change was read back from the org. A row that was undone, or where nothing had to change, shows a quiet chip. A run now shows its count once, under the bar.
- **Field Cleaner rows are lighter and line up** (2026-11-17). Every row now ends with a Setup link that opens that kind in Salesforce Setup. The actions sit in fixed columns (Replace, Remove, Delete, view, Setup), the buttons have no boxes, and the delete button just says Delete.
- **Every confirmation closes with an X** (2026-11-17). Each confirmation window has a close button in its top corner.
- **Rows that cannot be removed keep their name** (2026-11-17). A Field Cleaner row with a note saying Remove is not possible lost its name and showed its buttons on the left. The name and buttons now stay on one line and the note sits under them.
- **Field Cleaner: all at once** (2026-11-17). A new button on the list's header opens one screen with every item that uses the field and what will be done to it: replaced where a replacement field is picked, removed where the component works without the field, deleted only where that is the one way and the item holds no logic of its own. Flows, code and rules are never set to Delete by the tool; each row has its own choice, so you can remove the field from one component and delete another. One confirmation runs them all, each with its own restore point, with a progress bar and a stop. A report lists what was done and what was not, and Undo all takes everything back. It takes the place of one dialog per item; each group’s button opens the same screen for that group.
- **Data Deployment: a record's editor says who it will belong to** (2026-11-19). The Owner row names the user the record gets in the target: you, the matching user, or the fallback user. You can still pick another user or a queue for that record.
- **Data Deployment: owners are kept by default in a new deployment** (2026-11-19). The Record owners setting now reads "Keep the same owner — the matching user in the target; when there is none, the fallback user, else you". A new deployment starts on it; saved deployments are not changed.
- **A larger loader everywhere** (2026-11-19). The small loading cat in lists, dropdowns and fact rows is more than twice its size, in the Toolkit and in Data Studio; a deployment run's header and a record that is opening show it large too.
- **Data Deployment can pause a validation rule that came with a package** (2026-11-19). Rules from an installed package were left on during a run. They are now listed in the pause panel with a tick like your own rules, switched off before the first write and back on when the run ends.
- **Data Deployment: the pause panel's sections stand out** (2026-11-19). Record-triggered flows, validation rules and duplicate rules each have their own colour, in the light, dark and black themes.
- **Data Deployment: the composite key option says what it does** (2026-11-19). "Most specific first" is now "Still match a record when one of its key fields is empty", with what that means.
- **Field Cleaner lists prompt templates that use the field** (2026-11-19). Salesforce refuses to delete a field that a Prompt Builder or Agentforce prompt template merges into its text, and nothing listed those templates. They are now a blocker group of their own, with the inspector, Edit, Replace and Delete.
- **Data Deployment: a record's compare window says who owns it in both orgs** (2026-11-19). A line above the fields names the owner in the source and in the target and says what the deployment does about it: the record keeps its owner in the target, or it is given the matching user on Deploy.
- **Field Cleaner lists related-list columns and child objects' list views** (2026-11-19). A parent object's page layout can show the field as a column of a related list, and a child object's list view can show it through a lookup. Neither blocks a delete; both lose the column. The scan now lists them under "might break", and Remove or Replace fixes them, with Undo.
- **A list view that shows a parent's field can be edited and restored** (2026-11-19). Salesforce returned such a column in a form it would not accept back, so an undo of that view failed. The column is now read in the form Salesforce accepts.
- **Field Cleaner lists Apex that names the field only inside a string** (2026-11-18). Dynamic SOQL and get(…) calls do not block a delete, so they were never listed, and the code failed later at run time. Classes and triggers like that are now listed under "might break", with the inspector, Replace, Edit code and Delete. The scan reads every class and trigger of the org’s own.
- **Field Cleaner lists a Lightning web component that only names the field** (2026-11-18). A component that uses the field in its template, or as text in its script, without importing it does not block the delete but breaks afterwards. The scan now lists it under "might break", with the inspector, Replace, Edit code and Delete.
- **The full metadata text scan reads four more kinds** (2026-11-18). Data integration rules, Embedded Service (chat) configuration, home page components and s-controls are now read, each listed in its own group when it names the field.
- **Undo only the changes you tick** (2026-11-18). The Undo all confirmation lists every change with a tick, a filter and Tick all / Untick all; the button says how many go back. Each line shows the component's name first, then its kind and what was done. Undo all is also on the header of the list of places, next to All at once.
- **A tool's History window: actions on top, one entry can be deleted** (2026-11-18). Close, a filter, Back up, Restore a backup and Clear all are above the list, so there is no scrolling to reach them. Each card is shorter and says once why a change cannot be undone. A bin on every card removes that one entry from the list; nothing in Salesforce changes.
- **Undo all no longer skips its oldest changes** (2026-11-17). On a long run, the first changes made could answer that they were no longer in History and stay as they were. Every change of the run is now undone.
- **Field Cleaner: a Lightning page that only mentions the field in its description is settled** (2026-11-17). Remove used to answer that nothing was found and send you to App Builder, and the row stayed a blocker. It now says nothing uses the field there and clears the row. The scan no longer lists such a page in the first place.
- **Field Cleaner: a search layout of a packaged object is fixed here** (2026-11-17). It used to be sent to Setup. Its Setup link also opened an empty page; it now opens the object’s Search Layouts.
- **Field Cleaner finds every object in a large org** (2026-11-17). In an org with more than 2,000 objects, an object late in the alphabet could not be picked: Salesforce refused the two requests that load the rest of the list and search it by name. The list is now loaded page by page and the search asks for the API name and the label separately.
- **The full metadata text scan is offered when the scan finds nothing** (2026-11-17). Its box was left empty on a field with no listed dependencies. The scan also reads the org’s own text static resources (scripts, style sheets, JSON, XML, up to 1 MB each) and lists them under Static Resources; a Change Data Capture channel that sends the field has its own group. Neither blocks a delete.
- **Custom metadata records: blocker or not** (2026-11-16). Field Cleaner now reads each custom metadata type and lists a record as a blocker only when the field’s name sits in a relationship column, which is what makes Salesforce refuse the delete. A record that holds the name as plain text is listed under “might break”. Export and backup files are named with your local date. A custom setting value can also be pointed at the replacement field.
- **Undo on the row** (2026-11-16). A row that Field Cleaner cleared has its own Undo button, which takes back that row’s change after one confirmation and scans the list again. The list of changes and the restore points are no longer on the Field Cleaner page: History lists every change, and its Restore points button opens the saved metadata.
- **Every row in Field Cleaner has an action** (2026-11-16). The three kinds that only linked to Setup can now be cleared in place: a custom setting record (✂ takes the field’s name out of its value; the value before and after is shown first), an email alert that sends a template using the field (🗑 deletes the alert), and a path (✂ or ⇄ on a step’s key field). Each keeps what it changed and can be undone. A path itself is deleted in Setup: Salesforce does not allow it from outside.
- **One place for what was done: History** (2026-11-16). The top bar has a single History button, and the separate History button of each tool is gone: what any tool did is listed there. From History, the Toolkit’s changes can be backed up to a file together with what each Undo needs, restored from that file on this or another browser, and cleared. Clearing removes the record only; nothing in Salesforce is changed.
- **Field Cleaner: undo everything for a field** (2026-11-15). A bar above the results says how many of the changes made for the picked field can still be undone, and ↩ Undo all takes them back in one go — one confirmation, newest first, each step re-read from the org, with the progress and a line per change. Every fixed row also carries its own ↩ Undo. The ✎ XML and code editors have ✓ Validate: Salesforce checks the edited text exactly as a deploy would and writes nothing. Delete Field unlocks as soon as nothing that blocks is left and Salesforce accepts the delete; a layout, list view, report or template that only loses the field no longer holds it. Deleting a blocker no longer asks for a “permanent” tick — it keeps a restore point and an undo. A choice that is not available in the flow dialog is no longer drawn greyed out; its reason is one folded line.
- **An example for every masked field** (2026-11-15). The Masked fields window of an object shows, under each field, a real value from the source, what Deploy writes instead, and the record it comes from.
- **Release check across both apps** (2026-11-15). Flow Access adds a flow to a permission set without touching the set’s other permissions. Field Cleaner no longer edits or lists another object’s field of the same name (list views, field sets, flows, the full metadata scan) and keeps every restore point of a flow fix. Typed numbers with a decimal comma and dates in a local format are refused with the format to use instead of being read wrongly. A typed whole number takes digits only and is never cut to fit. Counts are shown the same way (1,250) in every browser language. Clone Page refuses an API name that is taken. Undo of a layout fix and a partial rollback report exactly what was restored. Parents first orders steps by what each needs. A dropped connection or the daily API limit is named as such. Wider and narrower screens and dark mode got layout and contrast fixes.
- **Report a problem** (2026-11-14). A flag button next to What's New in both apps, and a row in each Quick nav, opens a GitHub issue form with the extension version, the browser and its version, the OS family, the browser language, the app, the tool or view you were in and the theme filled in. Nothing from your org is put in it — no org address, user, record or error text. You read the form on GitHub and decide whether to send it.
- **A flow’s decisions and yes/no formulas no longer keep it “by hand”** (2026-11-10). ✂ Remove · flow keeps running now also takes the field’s condition out of a decision outcome that has other conditions to stand on, and the field’s part out of a yes/no formula when the rest still tests something. The confirmation lists each condition that comes out and shows a rewritten formula as old → new. Left to you, and said so: an outcome that rests on the field alone (taking it out would delete a path), a numbered condition logic, and any formula that is not a plain yes/no test.
- **Copy Permissions shows every permission set** (2026-11-10). The standard, licence-based permission sets of the source user — Service Cloud User, Data Cloud, Agentforce and the like — were missing from the list, so they were never copied. They are listed now, marked "needs a seat" with the licence named; Salesforce gives the seat with the assignment when one is free.
- **Salesforce is asked with every scan** (2026-11-10). Field Cleaner ends each scan with a check-only delete: Salesforce says whether it would accept the delete of the field and names what refuses it. Nothing is deleted. A refusal keeps Delete Field locked; when the list is cleared Salesforce is asked again. It answers only what blocks, not what breaks quietly afterwards. "Safe to delete" is no longer claimed from the scan alone.
- **A dry run and a deployment say WHY each record is refused, by name** (2026-11-11). One line per reason with the records it stopped (“2 would be refused — <the rule’s message> → Child 5 · Child 1”). Errors are printed before notes and none is cut: until now only the first five lines of Salesforce’s answer were shown, so a second reason could go unsaid.
- **Data Studio Builder: every object says its matching field** (2026-11-11). A “🔗 Matched by Name” chip on each object of the tree; it opens the Matching window, which until now was reachable only through 🎯 Records and the Deploy page.
- **Field Cleaner’s flow dialog reads plainly** (2026-11-11). Each choice for the active version is a card that answers the same three questions — what happens, what the flow does afterwards, what it means for the field — with a tag that says the catch.
- **A new look** (2026-11-14). The icon is a blue-point ragdoll, and while something loads he flies in a circle on his back, his tail stretching out behind him and catching up.
- **Every automation on every object of the deployment, up front** (2026-11-13). The Deploy page lists the target’s active validation rules, record-triggered flows and duplicate rules under each object of the tree as soon as it opens, each with a tick. A ticked flow or validation rule is switched off for the run and back on after it; duplicate rules are never switched off — when Bypass is on, the bypass header passes them. Nothing has to be ticked first to see what could refuse a record. A dry run adds, under each refusal, what your ticks would change in a real run.
- **A refused record says what refused it** (2026-11-13). The run and the dry run name the kind of thing that stopped each record — a validation rule by its name, a duplicate rule, a flow or Apex trigger, a required field, a restricted picklist, a lookup filter and more — and quote Salesforce’s own error code and message under it.
- **The History export lists the before and after of every updated record** (2026-11-13). It used to stop at the first 200 updated records per object. The full list is kept per run and follows the History retention settings; counts-only mode keeps none.
- **Stability pass before release** (2026-11-11). Across the tools, a call to Salesforce that fails is now said as a failure instead of being read as an empty answer: Field Cleaner shows which kinds of metadata it could not read and keeps Delete Field locked until Salesforce itself accepts the delete; no fix runs unless its restore point was saved; a merge keeps a copy whose child records could not be read; a dry-run check that could not run is not counted as passed; Copy Permissions, Flow Access, Flows and Lightning Pages stop and say which read failed. Record types now load on a custom object’s Lightning record page.
- **A failed read is never taken as “nothing there”** (2026-11-11). Field Cleaner said “could not locate this field” when Salesforce had not answered; the identity stamp, the record-type mapping of an overwrite and switching paused flows back on had the same flaw. Each now says the read failed and changes nothing.
- **Salesforce’s refusal names flows, not ids** (2026-11-11): “Flow SFTK Pkg Screen — v1 (not active) · v2 (Active)” instead of “Flow Version - 301…”.
- **The ⏸ panel on the Deploy page is a list** (2026-11-11). One row per flow, validation rule or duplicate rule, under its object: a tick, the name, what it is, and what happens to it during the run in words (“Off during the run, back on after” / “Stays on”). One sentence of explanation, the rest behind “more”.
- **Field Cleaner reads entitlement processes and custom-setting records** (2026-11-11). An entitlement process whose criteria name a Case or Work Order field blocks the delete and Salesforce’s index does not list it — it is now found and can be deleted from its row. A custom-setting record that holds the field’s name as text is listed under “might break”.
- **Field Cleaner finds email alerts and outbound messages on custom and packaged objects** (2026-11-11). They were looked up by the object’s name, which Salesforce stores only for standard objects — on every custom object the scan listed none.
- **Full metadata text scan: two scopes** (2026-11-11). “Your objects” as before, or “Your objects + packaged objects”, which also reads what your org added inside objects that came with a package (fields, validation rules, list views, buttons, workflow and sharing rules).
- **Field Cleaner says before the click where ✂ Remove cannot work** (2026-11-11). Right after the scan each row is checked with the same rule the fix uses; a row that would be refused has ✂ switched off and the reason under it.
- **Field Cleaner asks Salesforce by itself — the 🩺 button is gone** (2026-11-11). The check-only delete already ran with every scan; the button only repeated it. The answer line now says when Salesforce was asked, with a small "↻ Ask again" for a fix made by hand in Setup.
- **↻ Retry failed really ticks the failed records** (2026-11-11). Opened right after a run, the Deploy page said "1 of 1 failed record(s) are ticked" and then a fresh read of both orgs cleared the tick, so ▶ Deploy had nothing to write. The failed records are now ticked on the scan you act on.
- **The Deploy page no longer pulls you back** (2026-11-11). Open a deployment, move to Org Compare or History while it is still reading or finishing a run — the Deploy page used to replace the page you were on when it finished. It now stays where it is.
- **What Salesforce names joins the list** (2026-11-10). When Salesforce refuses the delete over something the scan did not find — an Apex class or trigger, a Visualforce page, an Aura component, or anything else — it is added to the list, marked 🩺. A blocker can no longer be missing from the list while Salesforce refuses over it.
- **Aura components are read by the scan itself** (2026-11-10). Salesforce’s index can fail to return an Aura component that uses the field (seen live, and the delete was refused over it). The scan now reads the Aura sources directly, and a component Salesforce names in its answer joins the list.
- **Dependent picklists are listed** (2026-11-10). When the field is the controlling field of another picklist, that picklist shows under "Dependent Picklists". Salesforce lets the delete through and the dependent picklist then offers every value, with no warning — so it is worth seeing first. No extra API call: it rides the read of the object.
- **Search layouts are scanned, and fixed** (2026-11-10). A field listed in one of the object’s search layouts — search results, lookup dialogs, the tab’s recently viewed list, search filter fields — shows under "Search Layouts", with the layout named. It does not stop the delete. ✂ takes the column out and ⇄ puts the replacement field in its place; the confirmation shows the diff, the org is read again afterwards, and ↩ Undo in History puts the layout back.
- **A deleted quick action no longer comes back on a re-scan** (2026-11-10). Salesforce keeps serving a deleted action from its cache for a while; the scan now checks its finds against the live list.
- **A scoping rule says it is one** (2026-11-10). Rows under "Scoping & Restriction Rules" carry their kind and state: "(scoping rule, inactive)".
- **Email rows say what they are** (2026-11-10). Every email template in the list carries its kind — classic text, classic HTML, Lightning or Visualforce — and the email alerts that send it. Each of those alerts also gets a row of its own, under "Email Alerts (send a template that uses the field)": the alert does not name the field, so it does not stop the delete; fixing the template is the fix.
- **A flow outcome that rests on the field alone can go as a whole** (2026-11-10). When a decision outcome tests nothing but the field, the confirmation offers a third way: keep the flow running without that outcome. What went down it takes the default outcome; the dialog names the elements that are no longer reached and so stop running. A decision left with no outcome goes too, and what pointed at it points at where its default led. Not offered when that decision is all the flow does — Salesforce refuses a flow with nothing after Start.
- **Flow Access says which flows it leaves out** (2026-11-10). The list holds the flows a person can be given: screen flows and autolaunched flows with no trigger. Under it, one line counts the active flows that start by themselves (record-triggered, scheduled, event) and are therefore not listed. A before-delete record-triggered flow used to slip into the list; it no longer does.
- **A Lightning page’s visibility rule: the confirm warns when its filter logic goes** (2026-11-10). Taking the field’s criterion out of a rule with a numbered logic, such as 1 AND (2 OR 3), drops that logic — the criteria left are joined by AND. The confirmation now says so above the diff.
- **✂ / 🗑 on a field set of a custom object works** (2026-11-10). On a custom object — your own or a package’s — the field set was looked up under the object’s internal ID and reported "not found in the org". It is now read under the object’s API name.
- **A packaged field is never called "safe to delete"** (2026-11-10). A field that belongs to an installed package (its name starts with the package’s prefix, like `dlrs__Color__c`) cannot be deleted from the org, and the package’s own code, flows and rules cannot be read. Field Cleaner now says so: no Delete button, and what it lists is what this org built on the field.
- **A hand edit counts as done only when it worked** (2026-11-10). After "Deploy my edit" the org is read again: every line you added must be there and every line you took out must be gone. If the component still names the field afterwards (a validation rule: still names it and is still active), the edit stays deployed but the row is not ticked — it keeps its buttons and says the delete is still stopped.
- **✂ on a validation rule: three ways, chosen in the dialog** (2026-11-10). ✂ Remove the field’s conditions — every condition that uses the field is taken out of the formula (through `&&`, `||`, `AND( )`, `OR( )` and `NOT( )`, nested; a rule may test several fields, and the same field more than once) and the rule stays active on the rest. ⏻ Switch the rule off — the formula stays as it is. ✎ Edit the rule myself — your text is what is deployed. The diff and the button follow the choice. When the rule cannot work without the field — every condition uses it, or only a bare TRUE / FALSE would be left — Remove is greyed out with the reason and the switch-off is preselected.
- **✂ / ⇄ show what will change before you confirm** (2026-11-10). The confirmation of a Remove or Replace on a page layout, a Lightning page, an email template, a report or a report type now carries the diff — the lines that go in red, the lines that come in green — worked out from the component as the org holds it right then. Blockers already showed theirs; a flow keeps its numbered plan.
- **Field Cleaner reads every email template** (2026-11-10). Salesforce's dependency index lists few templates, so the scan now reads the text of every one — classic text and HTML, Lightning, Visualforce — and lists those that name the field of this object, each with the email alerts that send it. One more API call per scan (paged on a large org).
- **⏸ The pause panel lists scheduled flows too** (2026-11-10). A schedule-triggered flow that starts on an object the deployment writes is listed under it, marked ⏰ and unticked — it runs on its clock, not on a write; tick it to keep it from firing mid-run. Works on packaged objects like every other kind.
- **🎭 The PII suggestion window reads at a glance** (2026-11-10). One line on top and the long explanation folded away; a bar that counts the ticked fields with ✓ Suggested / All / None; a card per object; each field is one row — tick, the field and why it is offered, what it is written as — with its examples under it. The Apply button says how many fields it applies to.
- **The Deploy page's actions sit with the orgs** (2026-11-10). 🎭 Suggest PII, the scan of every object and ✓ Tick every insert moved from under the table into the "Between which orgs" card. Scan all and Rescan all are one button: it reads every object, and says which ones were never read.
- **⏻ Flow switches shows the switch, not the API version** (2026-11-10). Each row carries ON/OFF and the flow version that runs; the API version lives in ⚙ API versions.


### Data Studio
- **The matching section reads in layers** (2026-11-08): the key as one
  sentence on top — "Key · Account Name · Two records are the same when this field is equal on both sides" — with
  🧪 Test and 💡 Suggestions beside it; the strategy and its fields under it; Normalize and Most specific first
  folded under "Advanced" (open only when something is set); the suggestions as a table — key · score · a short
  reason · Use / Grade — with the grade's detail under each row, the depth sentence said once above the table,
  and the fields that add almost nothing named in ONE line instead of one sentence each.
- **▸ record: the Owner row** (2026-11-08). Right under Record Type: the source owner by name (👤 a user, 👥 a queue), what the run would write by
  default said in words (the owner mapping is off unless the deployment switched it on; a queue is never matched
  by name), and a search over the target's active users and — where the object can be queue-owned — the queues
  that take it. A pick is stored as the value OwnerId and written after the engine's own owner mapping, like any
  typed value; ✕ forgets it. A queue is refused for an object that cannot be queue-owned ("users only").
- **⏸ The pause panel: what this run switches off in the target, per object, with a tick on every item.**
  (2026-11-08) With ⏸ pause flows, ⏸ pause validation rules or Duplicate rules =
  Bypass chosen, the Deploy page lists under each object the deployment writes to the record-triggered flows
  and validation rules that go off and the duplicate rules the bypass header passes; every item has a tick,
  each object has all / none, and the unticked stay exactly as they are. The confirmation names what is left
  on "by your choice", the duplicate-rule bypass is sent only for the objects ticked (the engine's header is
  per write), and an object with nothing to switch is said in one line.
- **🎭 PII suggestions on the Deploy page, with the record each example comes from.** "Suggest PII
  treatment for all N to insert" reads the very records the deployment inserts and proposes a treatment per
  field, each with real examples and the record they come from — for example Omer → Lior, in Omer SFTK CX Lead One.
  ▸ record shows, under every field the policy covers, the value that is actually written — 🎭 written as Lior — and offers the same suggestions for that one record.
- **The History export says what an update changed, field by field.** A run that updates records now keeps,
  for every field it changed, the value the target held just before the run and the value written; a
  run's JSON export lists them (`fieldChanges`: object, record, field, before, after). Every updated
  record is kept; a field under the PII policy keeps no "before"; counts-only mode
  keeps no values at all.
- **Opening a deployment reads every object in it.** No more "not counted yet" cards and Count buttons
  to press one by one: when a deployment opens, the root and every child are read in both orgs, parents
  before their children, and the parents outside the deployment are checked right after. 🔄 Rescan all
  (on "What the two orgs hold") and 🔄 Refresh state read every object again, read before or not. When
  you change how one object's records are matched, only that object and its children are read again.
- **The Matching kit everywhere on the Deploy page.** Every card of "This deployment" says how its records
  are matched and has ✏ matching, which opens that object's full Matching kit — single field, composite,
  external ID, 🧪 Test this key and 💡 Suggestions — right there. A parent outside the deployment gets its
  own kit too: single field, several fields or external ID, the field on both sides, suggestions graded on the
  live data of both orgs, and Test this key.
- **The Deploy page remembers your ticks.** Tick records, refresh, run, open another deployment and
  come back, or close the tab — what you ticked is still ticked. After every scan the page puts back
  each tick whose record is still in the list it was ticked in and drops the ones that are in the target
  by now (or gone). Ticks that come back are simply there; only a dropped tick gets a line, with why.
  Per deployment and target org; a child object not read yet keeps its ticks until it is read.
  Counts-only mode keeps the memory off the disk.
- **▸ record shows the values that are written.** For one record every box now holds the value the
  record is written with — the source's unless you change it — and every change is saved as you type:
  close the dialog or the tab whenever, nothing is lost. ✕ on a row goes back to the source's value,
  ∅ writes the field empty, and the footer counts the changed values. A field that is empty in the
  source carries the ∅ mark from the start — it is written empty — and a typed value lifts the mark.
  A record that could not be read from the source is said so, never shown as empty; a single field
  the org refuses for your user (describe lists it, the query says "No such column") is dropped from
  the read and shown as "not readable". The record type has a row of its own: the source's type by
  name, and a pick among the target's — a record without a pick lands on the target's type of the
  same API name, as before. The bulk dialog (one value for every ticked
  record) keeps its Save button.
- **🧪 Dry run** on the Deploy page, next to ▶ Deploy: a real write that Salesforce rolls back. The
  selected inserts and updates go to the target in transactions that each hold a record that always fails, so
  every validation rule, trigger, flow and duplicate rule runs on your real records — parents first,
  each child linked to its parent — and nothing is kept; the run re-reads the org to confirm. The live
  run view and History say, per object, how many would be written, how many Salesforce refused (with
  its own error and the values sent; the record opens in the source org) and how many were not checked
  because their parent would be refused. The selections stay for the ▶ Deploy that follows, and the
  action bar says "dry run passed" for as long as they are the ones checked. Limits, said in the
  dialog: the first 5,000 records of each object, or every selected record when you choose so; deletes
  and relinks are not part of it; 🔗 lookups connected after insert and 📎 files are not checked. The
  rules and flows ticked in the Automation panel are off while it lasts, and back on when it ends.
- **🎭 PII treatments** in the deployment builder — seed a sandbox from a Full Copy without the
  real people in it. Suggest reads every object's fields, compliance classification and 200 real rows
  and proposes a treatment per field from what the values look like; each row shows two real values
  and what they become. Treatments fabricate values that look real and pass validation: names (Hebrew
  stays Hebrew), e-mails made from the fabricated name on a .invalid domain the Contacts of one Account
  share, phones in the same shape, Luhn-valid cards with the last four kept, IBANs, Israeli IDs, SSNs,
  streets, dates moved 1–180 days, free text with the PII inside it replaced — or a pseudonym, or
  empty. The same value always becomes the same blended value (a key kept on this PC), the source org is never
  changed, and after the write the run reads a sample back and says whether anything still looks like
  PII outside the fields the policy fabricates.

### Toolkit
- **Field Cleaner: the scan has a progress bar with the time left** (2026-11-08). Under the cat, one segment per leg of the scope (the index, Lightning pages, report types, list
  views… up to 17), filled as each leg ends, the current one pulsing; under it "Step 6 of 17 · quick actions ·
  about 17 s left · 20 places so far" — the time left from the legs already done and a weight per leg, said once
  two legs are behind.
- **Field Cleaner: the 👀 mentions get the ways too, the confirm is editable, the gate sits on top** (2026-11-08).
  - **Email templates** — classic text and HTML, Lightning, Visualforce — get 🔍 (the subject, body, HTML and
    markup with the field's lines marked), ✂ Remove (every merge field that names the field taken out of the
    texts), ⇄ Replace (renamed inside them) and ✎ Edit texts, through the EmailTemplate record; a restore point
    puts the texts back, History undo verified by re-reading. Email alerts already had ✂ / ⇄.
  - **List views, compact layouts, quick actions and inactive validation rules** get ✂ / ⇄ / ✎ / 🗑 like the
    blockers (a view's column and filter, a numbered filter logic refusing ✂; a compact layout's field but not its
    last; an action's layout field and predefined value; an inactive rule's formula by ⇄).
  - **"✎ Edit the XML before deploying"** inside every ✂ / ⇄ confirm (and a code file's text in the code ⇄): the
    proposal in a box, well-formed or the button stays off, the name locked, and the deploy sends what the box holds.
  - The **🔒 gate** (the chips, the Delete button) sits above the lists.
- **Field Cleaner: every kind has its ways, and the page reads in one glance** (2026-11-08).
  - **Code**: an Apex class or trigger, a Visualforce page or component, an LWC or an Aura bundle gets 🔍 with every
    file and the field's lines marked, **⇄ Replace** as a whole-word rename of the field's API name in every file
    (the diff of each changed file confirmed first), and **✎ Edit code** — one box per file, deployed back as the
    whole component. ✂ is not offered on code: which line of a program goes is yours, in ✎. In a production org the
    deploy runs the org's Apex tests when Salesforce asks for them. Restore point, History undo verified by
    re-reading the source (line endings aside).
  - **Duplicate rules** get ✂ / ⇄ / ✎ like every other declarative kind — your own click, the diff first, a restore
    point. Nothing switches a duplicate rule off or edits one behind a deployment (that rule stands).
  - **The 🔒 box under the results** is one header, one chip per kind (click → its group; the tooltip says its
    ways) and one sentence; the count follows every fix.
  - The Reports row says the scan itself read every custom report type (it always did).
- **Every long load shows the cat, a bar, the step and the time left** (2026-11-08). One widget (sftk-progress.js) for three shapes of work — a fixed order of steps (one segment each),
  N of M items (a filling bar), or one long call (a sweeping bar, with how long it took last time in this org) —
  on the Flows list, the Dependencies scan (with Stop, in the tab and in the strip above the Flows list), ⏻ Flow
  switches and ⚙ API versions (the three list reads, then one versions page per 100 flows), Lightning Pages, Flow
  Access (three steps) and Copy Permissions (five steps). Nothing is estimated before it can be: the line says
  "estimating…", then the seconds so far, then the time left.
- **Flows › Versions: a flow tree is a card too** (2026-11-08): the flows the dependency map knows to call each other sit in one bordered card — the root, its
  subflows nested with a twig per level, "tick the whole tree" in the header (half-ticked when only some are),
  "🌳 tree · N flows · M levels deep" — in the list's own alphabetical order.
- **Field Cleaner: one scan, one list** (2026-11-08). The 🔍 / 🔒 / 👀 scope switch is gone — every
  scan reads everything — and the two sections became one list with a filter row: All · 🔒 Must fix · 👀 Might
  break; each group carries its tag. The 👀 sentence in the gate says those kinds WERE read and what happens to
  them; the ⚡ row says why ⇄ counts more than ✂ (code, formulas, buttons and field updates can only swap the field, not lose it).
- **Full metadata text scan** (the whole-org sweep, renamed): the offer says it is expensive and slow and what the cost is made of; pressing it only
  counts, and the exact API calls and time are shown before anything is read. A hit the everyday scan already lists is not listed again; a fresh hit of a kind the list fixes — Apex, Visualforce, LWC, validation rules, buttons, field
  sets, formulas, workflow, approvals, sharing, matching and duplicate rules, Lead/Case rules, custom metadata,
  list views, compact layouts, quick actions — JOINS the list with the ✂ ⇄ ✎ 🗑 of its kind; the rest stay in the box, marked "by hand". ⬇ Export CSV writes every line that
  names the field. A retrieve that runs long says how long
  it has run (Salesforce reports nothing until a retrieve lands).
- **A flow tree is a card** (2026-11-08): in ⏻ Switches
  and ⚙ API versions a flow with subflows is drawn as a bordered card — a header with "tick the whole tree" (it
  follows the rows: half-ticked when only some are), "🌳 tree · N flows · M levels deep" (API versions: the oldest
  API in the tree), one line saying what switching the root does — and the subflows nested under the root with a
  twig per level; inside a card the chips name only flows outside it. The **Flows › Versions list scrolls again**:
  the view's wrapper did not carry the flex column, so the list grew past the tab and
  the flows below the fold could not be reached.
- **⏻ Flow switches and ⚙ API versions show the flows as a hierarchy** (2026-11-08). A flow that calls
  others has its callees nested under it with a connector, as soon as the dependency map knows the links; a subflow
  leaves its own kind-group for its caller's (so a record-triggered flow on an object shows its subflows under that
  object), each flow placed once — a shared subflow under its triggered caller before a plain autolaunched one. A
  subflow whose caller is not in the list carries an "↳ SUBFLOW" tag; the chips are grouped by direction.
- **⏻ Flow switches: the whole chain** (2026-11-08):
  next to "↳ calls N" a dashed "⇊ whole chain down N" when the chain goes deeper than one level, and "⇈ every
  caller up N" next to "↰ called by"; the tooltip names every flow in order, a click ticks them all; nothing is
  switched until the button is pressed.
- **🧭 Field Cleaner's whole-org text sweep** (2026-11-08). Under the scan's results, one button
  reads the org's own metadata as a whole — the Metadata API lists every kind, then retrieves them a few
  hundred components at a time — and finds every text file that names the field. Each hit is shown with its
  component, file and line, sorted into 🔒 must go or change before the delete (the kinds Salesforce refuses
  the delete for) and 👀 will break or lose the field (search layouts, related-list columns, record-type
  picklist values, Aura markup, LWC HTML, templates, reports, translations, permission sets, profiles…),
  marked "in the list above" when the scan already lists it. The cost is said before anything is read
  (components, retrieves, API calls, a time estimate), a progress bar with the time left runs on the page,
  and Stop keeps what was read. Nothing is written. Not read: static resources, documents, content and site
  assets, settings, certificates, installed packages.
- **⏻ Flow switches lists every flow, not only the triggered kinds** (2026-11-08). Scheduled, autolaunched and screen flows were missing from the list, which showed only
  record-triggered, scheduled and platform-event flows and read the org's flow list one page deep. The
  panel now reads every flow definition, every page of it: record-triggered flows stay grouped by object,
  every other flow sits under its kind (screen flows, autolaunched subflows, Process Builder, Omni-Channel
  routing, appointments, approvals…). A flow with no trigger can be switched too, and its line in the
  confirmation says what switching it off breaks. After the dependency scan each row shows "↳ calls N" and
  "↰ called by N"; a click ticks those flows as well, so a subflow goes off with its caller. A record-triggered
  flow on a packaged object whose label is missing groups under the object's API name.
- A long line in a confirmation's item list wraps instead of crushing the item's name to a sliver.
- **Field Cleaner's blocker list was put to the test — and fixed.** Every kind of reference a field can
  have was built in a test org and the field was deleted under it, to see what Salesforce really
  refuses. Two rows of the table were wrong: a Lightning page that holds the field *blocks* the delete
  (it was listed as a mention), an email template does *not* (it was listed as a blocker). And eleven
  kinds of blocker never show up in Salesforce's dependency index at all, so the scan now reads them
  itself: workflow rules (active or not), email alerts and outbound messages, approval processes
  (active or not), criteria-based sharing rules, duplicate rules with a filter on the field (active or
  not), Lightning web components that import the field, custom metadata records that point at it, the
  lead field mapping, and Lead/Case assignment, auto-response and escalation rules. A Process Builder
  process is listed under Flows and blocks like one, but is never rewritten here — its card points to
  Setup. Paths join the mentions: the delete goes through and the Path stays active on a field that no
  longer exists. When Salesforce still refuses, the error now names the kind it named. The note under
  the results says exactly what is read and what is not. Two mentions were being missed as well: a
  compact layout that no record type uses (Salesforce's describe lists only the assigned ones; every
  compact layout of the object is read now) and a custom quick action of the object (its name carries
  the object's prefix, which the scan took for a global action). A demo field carrying every reference
  type at once found four more: a matching rule on a custom field (Salesforce returns the field's Id,
  not its name), inactive validation rules (never returned by the index; they have a leg now, listed
  as a mention), lookup filters named "nf_Contact_00N…" (now named by their lookup field), and formula
  fields, custom buttons, lookup filters and field sets shown by their raw type name.
- **Every blocker can be deleted from Field Cleaner, in one click, with a way back.** Until now a
  blocker outside flows, layouts, Lightning pages and reports only had ↗ Setup. Each 🔒 item now
  carries 🗑 Delete: the component's full definition is read first and kept as a restore point, a
  destructive deploy removes it, a re-read proves it is gone, and ↩ Undo in History
  deploys it back as it was. Validation rules, workflow rules, field updates,
  email alerts, outbound messages, approval processes, sharing rules, matching rules, field sets,
  custom buttons, formula fields, scoping and restriction rules, Lightning pages, custom metadata
  records, Apex classes and triggers, Visualforce pages and components, Lightning web components and
  Aura components — each one deleted and put back live. The four that are not components of their own
  get the same button, their own way: a duplicate rule (nothing switches
  one off behind a run), the lead field mapping (only the line of this field goes, the
  settings and the other lines stay), a lookup filter (only the filter goes, the lookup field and its
  data stay) and a Process Builder process (every version goes, switched off first; Undo brings its
  latest version back, inactive). In a production org Salesforce may run the org's Apex tests before
  code goes; the tool asks for that only when Salesforce demands it. The status line counts "deletable
  here" apart from the true hand jobs.
- **✂ Remove and ⇄ Replace inside a blocker, with its XML on screen.** Deleting a whole validation rule
  to free one field is often too much. Every declarative blocker now also offers ✂ Remove and — once a
  replacement field is picked — ⇄ Replace, which change only the field's own places in the component:
  a criterion line, a recipient, a sent field, a field-set member, a filter condition, a mapping line,
  a custom metadata value, or the field's name inside a formula, a button URL or a record filter.
  Everything else is deployed back exactly as Salesforce returned it. The confirm shows the XML as it is
  and as it will be, line by line; 🔍 shows the whole XML with the field's lines marked and what each
  way would change. When what is left would not work — the field is a rule's only criterion, an alert's
  only recipient, or sits in a formula (✂ never cuts a formula; a validation rule is switched off
  instead, since an inactive rule does not block the delete) — the edit is refused before anything is
  written, with the reason and the way that does work. A restore point is kept and ↩ Undo in History
  deploys the original back. Assignment, auto-response and escalation rules are now read through their object's rules,
  which also makes their 🗑 restore point work.
- **✎ Edit the XML and deploy it back, from Field Cleaner's 🔍.** For every declarative blocker the XML the
  org holds opens in an editor box: change what you need and press Deploy. Nothing is sent until the
  text is well-formed (the box names the line that is not); the component's name cannot change; the
  confirm shows your change line by line; a restore point is kept; if Salesforce refuses the deploy its
  own words appear under the box and nothing changes; ↩ Undo in History deploys the previous XML.
- **Field Cleaner's "how much data is stored" line was audited**. Three ways it could be wrong are closed: a count that came back for an earlier pick
  could land under the next field; a formula field was counted as if it stored data (describe never
  says "formula"); a checkbox was "100% populated" on every org, since false is a value — a checkbox is
  now counted by how many records have it ticked, and says so.
- **Field Cleaner tells blockers from mentions, and scans either.** The results now come in two
  sections: 🔒 what must be cleared before Salesforce deletes the field, and 👀 the other mentions (the
  delete goes through, these break afterwards). A scan that read less says so, and a blocker is never
  hidden from the Delete button, only from the list.
- **A filter box on ⏻ Switches and ⚙ API versions.** Type or paste a flow name or API name and the
  list narrows as you type. A flow you ticked stays ticked when the filter hides it — the line under
  the box and the footer say how many ticked flows are hidden — and Enter with one flow left ticks it,
  so you can paste one name from a ticket, tick, paste the next, tick, and switch or change them all
  at once. The 🗂 Versions search matches the API name too.
- **Field Cleaner fixes custom report types.** Salesforce's dependency index does not list the report
  types whose columns carry a field, so the scan now reads every custom report type in the org and shows
  the ones with the field's column, with the same ✂ Remove and ⇄ Replace as a layout: the column is taken
  out (a section left with no columns goes with it) or pointed at the new field in place, a restore point
  is saved first, ↩ Undo puts the type back, and the change is verified by reading the type back. Reports
  built on the type lose the column, so the reports listed above come first.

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
