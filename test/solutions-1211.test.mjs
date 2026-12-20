// The rule "an issue shown to the user also says what to do about it", held as a list for the Deploy page of
// Data Studio: the notes, warnings and refusals drawn by studio-deploy.js, studio-scan.js, studio-reconcile.js
// and the lines background.js returns to them (the run log's diagnostics, the parents brought along).
//
// Each entry: [file, a piece of the warning as the source spells it, its what-to-do sentence].
// A what-to-do of null is a line that names no problem to solve (a count, a note of what was done, or a line
// that only carries the org's own error text) — the fourth item says which.
//
// Two checks:
//   1. every line of the source that holds the warning also holds its what-to-do sentence;
//   2. every statement that pushes a line into one of the lists below is in this list — a new warning has to be
//      entered here, with what to do or with the reason it needs none.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BG = 'background.js', RC = 'studio-reconcile.js', SC = 'studio-scan.js', DP = 'studio-deploy.js';
const SRC = {};
for (const f of [BG, RC, SC, DP]) SRC[f] = readFileSync(join(ROOT, f), 'utf8').split(/\r?\n/);

const LIST = [
  // ── search of untested situations 2026-12-20 ──
  [BG, 'file(s) have earlier versions in the source', 'delete the older one in the target if it is not wanted'],
  [RC, "if (res?.busy) { showToast(`📎 ${res.error}`", null, 'res.error is SFTK_RUN_BUSY: "Wait for it to finish, or stop it there, then start this one again"'],
  // ── hunt 2026-12-19 ──
  [RC, "dw.detail === 'unread') out.errors.push", null, 'dw.text carries it: "read the table again to confirm it"'],
  [RC, 'a search for the owners of these records failed', 'Run the update again'],
  // ── background.js — the parents brought along (say) ──
  [BG, 'whose parents outside the deployment are looked up before a run', 'Deploy those parents first from "Start with parents first", or run the records in smaller selections.'],
  [BG, 'the parents outside the deployment could not be looked up (${readErr})', 'Press the run again; if it stays, deploy those parents first'],
  [BG, 'so they cannot be told apart in the target and are not brought along', 'Fill ${mLabel} on them in the source, or choose another field'],
  [BG, 'and the blended value could not be compared here', 'Deploy ${refObj} first from "Start with parents first".'],
  [BG, 'they are not brought along and the lookup stays empty. ${td', 'Ask for the permission to create ${refObj} in the target, or create them there by hand.'],
  [BG, 'with them this run would bring along more than', 'Deploy ${refObj} first from "Start with parents first", then run this again.'],
  // ── background.js — the run log (diagnostics) ──
  [BG, 'Duplicate rules set to Alert were bypassed for this run', 'relax that rule in the target for the migration'],
  [BG, 'which the payload never sends (not createable in the source)', 'make sure the writable field(s) carrying that data have their own rules'],
  [BG, 'hand-picked record(s) are NOT in this run', 'Include their parents in the ${parentObj} selection, or clear the child\'s 🎯 picks'],
  [BG, '`${objType}: the Bulk API read returned ${bulkRead.truncated.got} of ` +', null, 'handled: the read is done again through the REST pager'],
  [BG, 'read with one Bulk API 2.0 query job instead of', null, 'how the records were read'],
  [BG, 'Bulk API read failed (${e.message}) — falling back to the REST pager', null, 'handled: the REST pager reads instead'],
  [BG, 'Person Account contact(s) left out', null, 'by design: their details travel on the Account'],
  [BG, 'the target org returned exactly 4000 active users', 'Set a fallback user in the deployment\'s owner settings'],
  [BG, 'the queues could not be read (${(e && e.message) || e}) — queue-owned records go to the fallback', 'Run again; if it stays, check that this user may read queues (Group and QueueSobject) in both orgs.'],
  [BG, 'these lookups are filled by finding the record with the same Name in the target', 'To leave one empty, choose 🚫 Set null for it in Lookup Resolution.'],
  [BG, 'those lookups are left empty${res.defaulted', 'Run again; if it stays, choose a match field for it in Lookup Resolution'],
  [BG, 'those lookups are left empty${res.defaulted', 'Pick another match field in Lookup Resolution'],
  [BG, 'a key of several fields cannot be compared blended', 'In Lookup Resolution, match ${res.matchObject} by a field the PII policy leaves alone, then run again.'],
  [BG, 'which the PII policy covers — ${bridged.degraded}', 'In Lookup Resolution, match ${res.matchObject} by a field the PII policy leaves alone, then run again.'],
  [BG, 'value(s) match MORE THAN ONE target record (${ex}${ambiguousAnchors.size', 'Deduplicate the target (or match on an External ID) and re-run to wire them.'],
  [BG, 'diagnostics.push(`${objType}: 🎭 ${ln}`)', null, 'the data blending report: counts per field'],
  [BG, '🎭 data blending: ${[pc.hashed', null, 'counts of what was written blended'],
  [BG, 'embed org-local rich-text images (rtaImage)', 'until re-uploaded there'],
  [BG, 'and Bulk API 2.0 cannot bypass them', null, 'handled: the records go through synchronous calls'],
  [BG, 'using Bulk API 2.0 (an async job for each 10 MB of records)', null, 'how the records are written'],
  [BG, 'kept on synchronous Collections by engine settings', null, 'how the records are written'],
  [BG, 'written ${BATCH_SIZE} at a time', null, 'how the records are written'],
  [BG, 'batches in parallel (engine settings)', 'lower Threads if you see UNABLE_TO_LOCK_ROW'],
  [BG, '`${objType} diag: payload sent ${sentKeys.length} field(s) → ` +', null, 'a diagnostic of what was sent'],
  [BG, '${objType} diag · ${missing}: ${reason}', null, 'a diagnostic of why a field was not sent'],
  [BG, 'lookup value(s) set from per-record hand-picks', null, 'what was done'],
  [BG, 'value(s) typed on the Deploy page were written in place of the source', null, 'what was done'],
  [BG, 'typed value(s) were NOT written — the PII policy covers those fields and wins.', 'To write a typed value there, take the field out of the PII policy first.'],
  [BG, 'Name is derived from FirstName/LastName on those', null, 'by design on a Person Account'],
  [BG, 'Salesforce takes UnitPrice or TotalPrice on a line item, never both', null, 'by design: the target computes the total'],
  [BG, 'PII audit after the write — ${got} record(s)${ofAll} read back', null, 'a clean audit'],
  [BG, 'the PII audit read none of the ${ids.length.toLocaleString(\'en-US\')} written record(s) back, so nothing was checked', 'To check by eye, open a few of the written records in the target.'],
  [BG, 'the PII audit could not read the written records back', 'To check by eye, open a few of the written records in the target.'],
  [BG, 'captured the pushed field values for the first', null, 'a limit of History; the error messages are all kept'],
  [BG, 'so field LABELS in the error text', null, 'the error text itself still names the field'],
  [BG, 'were left out of the files pass', 'Press 🔄 Rescan to see which of them the target holds now, fix what refused the rest (the errors of this run), and run again to bring their files.'],
  [BG, 'data blending is on, so matching them by their real key values is unsafe.', 'Upload their files in the target by hand if they are needed there.'],
  [BG, 'composite match keys aren\'t supported for the files pass yet', 'To bring their files, match this object by one field (✏ Edit → Records → Matching) and run again.'],
  [BG, 'already-in-target record(s) matched by ${keyField} for the files pass', null, 'counts of the files pass'],
  [BG, 'child-first records are linked to ${objType} after insert', 'The real run makes the link; check those records in the target after it.'],
  [BG, 'lookup(s) are connected after insert in a real run', 'The real run\'s log says how many were connected and how many could not be.'],
  [BG, 'record(s) connected after insert (${fl(fieldsHit)})', null, 'what was done, with the count that failed'],
  [BG, 'The duplicate rules of the target could not be listed', 'Press 🧪 Dry run again; if it stays, check that this user may read the duplicate rules of the target.'],
  [BG, 'this level sits too deep in the tree for one rolled-back transaction.', 'The real run reports each record Salesforce refuses as a duplicate.'],
  [BG, 'the look for duplicates inside this run stopped early', 'Fix that refusal and press 🧪 Dry run again to finish the look.'],
  [BG, 'record(s) that passed were sent again in calls that stand for the real run', null, 'the result of the look for duplicates inside the run'],
  [BG, 'a re-read shows none of them in the org — rolled back as intended', null, 'a confirmation'],
  [BG, 'record(s) in a transaction Salesforce rolled back —', null, 'the counts of the dry run'],
  [BG, 'they did not fit the ${probeResult.maxWindows || PL.maxWindows} rolled-back transactions a dry run sends.', 'To check them, dry-run fewer records or fewer objects at a time.'],
  [BG, '🧪 Dry run limits: every selected record up to', null, 'the standing limits of a dry run'],
  [BG, '🧪 dry run: nothing to send — no record reached a write.', 'Tick records under Insert or Changed, then press 🧪 Dry run again.'],
  [BG, 're-read after the run found ${found} of ${check.length} written record(s)', 'Press 🔄 Rescan: a record that is gone is listed under Insert again'],
  [BG, 'post-run re-read could not finish', 'Press 🔄 Rescan to see what the target holds now'],
  [BG, 'diagnostics.push(piiNamesNote)', null, 'drawn from the line below'],
  [BG, '🎭 the table of names given in earlier runs could not be read', 'Run again once the browser storage answers'],
  [BG, 'hold a blended name of their own in this target', null, 'a count'],
  [BG, 'share a blended name with another — the name lists ran out', 'Split the run by object, or use the treatment "pseudonym" for that field'],
  [BG, 'hold a blended value of their own in this target', null, 'a count'],
  [BG, 'share a blended value with another — the field is too short', 'lengthen the field or leave it out of blending'],
  [BG, 'the table of names could not be saved', 'Free browser storage and run again'],
  [BG, 'took the blended name of a record of another object that holds the same e-mail address', 'give each an address of their own in the source if they must get two names'],
  [BG, '📎 files NOT copied — data blending is on for this deployment', 'Upload them in the target by hand if they are needed there.'],
  [BG, 'file link(s) point at records outside this run', 'deploy those records to bring their files'],
  [BG, 'larger than the ~35MB REST ceiling', 'Upload those in the target by hand.'],
  [BG, '📎 files — ${stats.copied} copied', null, 'counts; each failure has its own error line'],

  // ── studio-scan.js — the scan's warnings (memWarnings) ──
  [SC, 'a field of the match key (${srcKeyFields.join(\' + \')}) empty', 'To match by the fields that are filled: ✏ Edit → Records → Matching, and answer Yes.'],
  [SC, 'doesn\'t exist on ${objType} in the source org', 'Set an explicit key in 🎯 Pick Records → Matching.'],
  [SC, 'doesn\'t exist on ${objType} in the target org', 'Set an explicit key in 🎯 Pick Records → Matching.'],
  [SC, 'Name field — matched by ${fb.fields.join(\' + \')} for this scan', 'Keep it, or pick another: ✏ Edit → Records → Matching → 💡 Suggestions'],
  [SC, 'record(s) have a BLANK ${scope.parentField}', 'Populate the link, or deploy them with a flat ${objType} profile.'],
  [SC, 'record(s) share a match key with another record', 'Add a second field to the match key (✏ Edit → Records → Matching), or rename one copy.'],
  [SC, 'is an AUTONUMBER field', 'Create the 🪪 identity field (Identity… on the Deploy page) and stamp after deploying, or match by a field you control'],
  [SC, 'the records this deployment remembers outside the tracked parents could not be read', 'Press 🔄 Rescan; if it stays, pair it by hand in Match Review.'],
  [SC, 'more remembered record(s) sit outside the tracked parents', 'Deploy the parents first and rescan, or narrow the record filter.'],
  [SC, 'match memory skipped (fell back to key matching)', 'Press 🔄 Rescan; until it reads, records are matched by the match key only'],
  [SC, '🎭 the blended values could not be worked out (${String((r && r.error)', 'Scan again; updating them meanwhile writes the same blended values again and harms nothing'],
  [SC, 'memory pair compare failed for ${sr.Id}', 'Press 🔄 Rescan to compare it again'],
  [SC, 'record(s) were deleted in one of the orgs while this scan was reading', 'Press 🔄 Rescan to read both orgs again'],
  [SC, 'memWarnings.push(sftkScanPiiBlindLine(objType, { keys: _piiBlind.keys', null, 'drawn from sftkScanPiiBlindLine below'],
  [SC, 'memWarnings.push(sftkScanPiiBlindLine(objType, { keys: [], filter', null, 'drawn from sftkScanPiiBlindLine below'],
  [SC, '🎭 data blending covers ${parts.join(\'; and \')}', 'or match by a field the policy leaves alone.'],
  [SC, '🎭 data blending covers ${parts.join(\'; and \')}', 'Filter by a field the policy leaves alone.'],
  // ── studio-scan.js — writing ticked fields onto one record ──
  [SC, 'out.errors.push(\'nothing selected', 'tick at least one field'],
  [SC, 'both orgs must be open (or stored) to push', 'open the source and the target in Chrome tabs and try again'],
  [SC, 'PII policy has no salt', 'open the deployment in the builder once'],
  [SC, 'source read failed: ${sq?.error', 'press 🔄 Rescan and try again'],
  [SC, 'is not complete for this record (one of the fields is empty)', 'Fill it on that record in the source, or pick another match field in Lookup Resolution'],
  [SC, 'cannot tell which object this lookup points at', 'set the object it is matched on in Lookup Resolution'],
  [SC, 'and resolving it would send the raw value to the target org', 'Match on a field that is not PII.'],
  [SC, 'target lookup failed — ${tq.error}', null, 'carries the org\'s own error'],
  [SC, 'exists in the target — deploy it first', 'deploy it first, or pick a different match field'],
  [SC, 'matches MORE THAN ONE ${parentObj} in the target', 'Deduplicate the target or match on an External ID.'],
  [SC, 'target write failed: ${w.raw?.error || w.text}', null, 'carries the org\'s own error'],
  [SC, 'out.errors.push(w.text)', null, 'carries the org\'s own error'],

  // ── studio-reconcile.js — the confirmation's notes about parents brought along ──
  [RC, 'The parents outside this deployment could not be looked up (', 'Cancel and press the run again; if it stays, deploy the parents first from "Start with parents first".'],
  [RC, 'bring.notes.push(n)', null, 'drawn from sftkBringPiiNotes below'],
  [RC, 'this deployment blends data, and none of its rules is for ${s.refObj}', 'To blend them, add ${s.refObj} to the deployment and set its rules there, then run again.'],
  // ── studio-reconcile.js — the identity field ──
  [RC, 'cancelled — nothing was deployed to any org', null, 'the user\'s own cancel'],
  [RC, '${label}: not open in a Chrome tab', 'open it in a tab and press again'],
  [RC, '${label}: deploy failed — ', null, 'carries the org\'s own error'],
  [RC, 'is still refused — field-level security can take a moment', 'read the table again, and check the SFTK Identity set in Setup if it stays.'],
  [RC, 'the permission set could not be assigned', 'assign "SFTK Identity" to yourself in Setup'],
  // ── studio-reconcile.js — the dry run of the updates ──
  [RC, 'the dry run CHANGED ${changed.length}', 'Check them: '],
  [RC, 'could not be re-read to confirm the dry run of the updates wrote nothing', 'open a few of them in the target and check Last Modified, or press 🧪 Dry run again'],
  [RC, 'updates was not answered: ${pr.error}', 'Press 🧪 Dry run again; if it stays, reload the target org\'s tab'],
  // ── studio-reconcile.js — the update of changed records (warnings, ovwErrors) ──
  [RC, 'that no longer exist on ${objType} in the source org', 'open ✏ Edit → Fields & mapping to clean them up'],
  [RC, 'lookup(s) included and resolved by matching', 'exclude one in Fields & mapping (✕) if it must not be touched.'],
  [RC, 'mapped field(s) the target org can\'t accept', 'open ✏ Edit → Fields & mapping to fix'],
  [RC, 'OwnerId is not updateable in the target', 'ask an admin of the target for the right to change owners (Transfer Record), then update again'],
  [RC, 'couldn\'t look up ${rp.parentObj} by ${rp.by} in the target', 'Run the update again; if it stays, pick another match field for it in Lookup Resolution'],
  [RC, 'value(s) match MORE THAN ONE target record (${ex}${rp.dupKeys.size', 'Deduplicate the target or match on an External ID.'],
  [RC, 'couldn\'t load target users', 'Reload the target org\'s tab and run the update again'],
  [RC, 'the target\'s queues could not be read (${tq.error})', 'Run the update again; if it stays, check that this user may read queues in the target'],
  [RC, 'ℹ 🎭 data blending: ${piiCounts.hashed}', null, 'counts of what was written blended'],
  [RC, 'warnings.push(...sftkRecOwnerWarnings(', null, 'drawn from sftkRecOwnerWarnings below'],
  [RC, 'reassigned to the fallback queue (owner had no match in the target)', "To keep the owner of the source, the target needs it: an active user with the same e-mail or name, or a queue with the same API name that takes these records. Then update again"],
  [RC, 'reassigned to the fallback user (the owner was not found in the target)', "To keep the owner of the source, the target needs it: an active user with the same e-mail or name, or a queue with the same API name that takes these records. Then update again"],
  [RC, '(the fallback queue could not be checked for ${obj}, so it was not used)', 'Run the update again once the queues of the target can be read'],
  [RC, 'the fallback queue does not take ${obj} records in the target', 'Add ${obj} to the objects that queue takes in the target, or choose another fallback in the deployment\'s owner settings'],
  [RC, '(not found in the target and no fallback user set)', 'Set a fallback user in the deployment\'s owner settings, or create the missing users in the target, then update again'],
  [RC, 'with no match in the target (by ${rp.by})', 'insert the parent first or pick a better match field'],
  [RC, 'lookup value(s) written from hand-picked targets', null, 'what was done'],
  [RC, 'value(s) typed on the Deploy page written in place of the source', null, 'what was done'],
  [RC, 'typed value(s) NOT written — the PII policy covers those fields and wins', 'to write a typed value there, take the field out of the PII policy first'],
  [RC, 'the record types could not be read (${rtErr})', 'Run the update again; if it stays, check that this user may read record types in both orgs'],
  [RC, 'not in target — left unchanged on those records', 'Create the record type in the target under the same API name, then update again'],
  [RC, 'the blended values could not be worked out the way a run does', 'To put that right, run this update again once the source org answers'],
  // ── studio-reconcile.js — the run log and the run's toasts ──
  [RC, 'Source or target org session not active', 'open both in Chrome tabs'],
  [RC, 'Pausing the automation failed — the run did not start', 'press the run again, or untick that item in the Automation panel'],
  [RC, 'selected row(s) skipped — their parent is missing in the target', 'rescan the level above, then re-run'],
  [RC, 'the insert bridge attaches by ${pMatch} with exact values', 'match ${pObj} by one field with exact values (✏ Edit → Records → Matching) and run again'],
  [RC, 'relink ${obj}: skipped — ${linkField} is a master-detail relationship','allow reparenting on that field in Setup of the target, or delete the record there and insert it again under the right parent'],
  [RC, 'which is under the PII policy — skipped so raw values never reach the target org', 'Match ${relParentObj} by a field the PII policy leaves alone (✏ Edit → Records → Matching), then run again'],
  [RC, 'parent matching is a composite key but only its first component', 'where one sits under the wrong parent, set its parent there by hand'],
  [BG, 'record(s) are reached through more than one place of this deployment', null, 'what the run did by itself: nothing to do'],
  [BG, 'was not reached before the run stopped. Deploy the rest', 'then fill them on the records this run wrote.'],
  [RC, 'lookup value(s) left empty (${u.field})', 'Deploy it first, or widen this deployment to include it.'],
  [RC, 'Child rescan: ${res2.error}', 'press 🔄 Rescan to read it again'],
  [RC, 'could not be saved in this browser (no storage left)', 'Free space: History → 🧹 Clear cached org data'],
  [RC, 'A run is already in progress on this page', 'Wait for the run to finish, or press ⏸ Pause and wait for it to stop, then try again.'],
  [RC, 'are locked — nothing was written.', 'Unlock it in Connected Orgs, or clear the selections that write into it.'],
  [RC, '← selections write into it, so nothing was written.', 'Unlock it in Connected Orgs, or clear the ← selections.'],
  [RC, 'Nothing was written — all ${totalFail} action(s) failed.', 'fix the cause and run again'],
  [RC, '📎 blocked: a PII policy is active on this deployment', 'Upload the files in the target by hand if they are needed there.'],
  [RC, '📎 blocked: this file list came from a different org pair', 'rescan first'],
  [RC, '${orgLabel(p.targetOrg)} is not reachable', 'open it in a Chrome tab and try again'],
  [RC, 'showToast(\'Source and target must be two different orgs.', 'Pick another org for one of them.'],
  [RC, 'the owner fallback user belonged to the old target and was cleared', 'Pick one again in the deployment\\\'s owner settings.'],
  [RC, 'showToast(\'Open both orgs in Chrome tabs to move files.', null, 'the line is the instruction'],
  [RC, '📎 A run is in progress.', 'Wait until it ends, then move the files.'],
  [RC, '📎 Writes to ${orgLabel(p.targetOrg)} are locked.', 'Unlock it in Connected Orgs, then move the files.'],
  [RC, "📎 ${res.errors.slice(0, 3).join(' · ')}", 'Move them again; if one is refused again, upload it in the target by hand.'],
  [RC, '📎 move failed: ${e?.message || String(e)}', 'Try again; if it stays, reload the tabs of both orgs.'],
  [RC, 'The Picklist Manager is not part of this build', 'add the value in Salesforce Setup (Object Manager → the field → Values)'],
  [RC, 'Couldn\'t open the Picklist Manager', 'Reload this page and try again, or add the value in Salesforce Setup'],
  [RC, 'showToast(`Child scan: ${res.error}', 'Scan it again; if it stays, reload the tabs of both orgs.'],
  [RC, 'Couldn\'t record the pair', 'Try again; if it stays, reload this page.'],
  [RC, 'Couldn\'t take the pair back', 'Try again; if it stays, reload this page.'],
  [RC, 'Couldn\'t clear match memory', 'Try again; if it stays, reload this page.'],
  [RC, 'showToast(busy, \'warning\'', null, 'drawn from sftkRecRunBusyLine: A run is already in progress, listed above'],
  [RC, 'showToast(`🧪 ${pv.incomplete ? pv.head', null, 'the verdict of the dry run; the run log holds each refusal'],
  [RC, 'showToast(endLine.text', null, 'the closing line of a stopped run, worded by its own function'],
  [RC, 'showToast(toastMsg', null, 'the counts of the run; each failure has its own line in the run log'],
  [RC, 'No matched pairs to stamp', 'run a scan first'],
  [RC, 'has no visible ${sftkIdFieldName()} field', '${sftkIdHowToCreate()} first.'],
  [RC, 'and without them the stamp could not be rolled back', 'Reload the org\'s tab and try again.'],
  [RC, 'is not in the deployment any more.', 'Use the record\'s link to open it in the org.'],
  [RC, 'so its record window cannot be opened.', 'Use the link to open the record in the org.'],
  [RC, 'showToast(`Scan failed: ${res.error}', 'Try again; if it stays, reload the tabs of both orgs.'],
  [RC, 'the two differ. This run did not do what the dry run of the same selection said.', 'The lines below show where; press 🔄 Rescan to see what the target holds now.'],

  // ── studio-deploy.js — the notes over the Deploy page ──
  [DP, 'No Salesforce org is open in Chrome.', 'Open the two orgs in tabs, then come back'],
  [DP, 'Only ${open[0].label} is open in Chrome.', 'Open the other org in a tab to deploy between them.'],
  [DP, 'Last used: ${label(p.sourceOrg', 'in Chrome, or pick other open orgs above.'],
  [DP, 'are locked — every ← control is off.', 'Unlock it in Connected Orgs to use them.'],
  [DP, '▶ Deploy will refuse anything that writes into it.', 'Unlock it in Connected Orgs first.'],
  [DP, 'String(scan.bucketCapNote)', 'Open that tab for what it means for ▶ Deploy.'],
  [DP, 'more than one record carries the same name, and the scan does not guess', '⚠ Open Needs a decision</button>'],
  [DP, 'notes.push(esc(sftkDepNearNote(', null, 'drawn from sftkDepNearNote below'],
  [DP, '\'To treat them as the same record, open this object’s matching and switch on Ignore case or Trim spaces, then rescan', 'then rescan'],
  [DP, 'sftkPaContactsLine(scan.personContacts', null, 'by design: Salesforce owns a Person Account\'s contact'],
  [DP, 'notes.push(`⚠ ${esc(sftkDepDupWarnText(w,', null, 'draws the scan\'s warnings, listed under studio-scan.js'],
  // ── studio-deploy.js — toasts ──
  [DP, 'is not in the Automation list of this run', 'Press Rescan to read the list again, or change the value in the record instead'],
  [DP, 'showToast(\'Source and target must be two different orgs.', 'Pick another org for one of them.'],
  [DP, 'the owner fallback user belonged to the old target and was cleared', 'Pick one again in the deployment\\\'s owner settings.'],
  [DP, '${step.refObj} could not be described in ${orgLabel(p.sourceOrg)}.', 'Reload that org\'s tab and try again.'],
  [DP, 'A composite key needs a second field', 'pick one, or choose Single field.'],
  [DP, 'the parent could not be found by it there.', 'Pick another field.'],
  [DP, 'No open session for ${orgLabel(orgUrl)}', 'open it in a Salesforce tab first.'],
  [DP, 'These records could not be merged: an id is not a Salesforce id.', 'Press 🔄 Rescan and try again.'],
  [DP, '${obj} could not be described in ${orgLabel(orgUrl)}.', 'Reload that org\'s tab and try again.'],
  [DP, 'The copies could not be read: ${read.error}', 'Reload that org\'s tab and try again.'],
  [DP, 'copies could be read — one is gone already?', 'Read both orgs again.'],
  [DP, 'so it has no memory to keep them in. Nothing changed.', 'Save the deployment, then decide again.'],
  [DP, 'were both said to be the same', 'Change one of them.'],
  [DP, 'showToast(`${orgLabel(p.targetOrg)} is not open in a Chrome tab', 'open it first'],
  [DP, 'throw new Error(`${orgLabel(p.targetOrg)} is not open in a Chrome tab', 'open it in a tab, then press 🔄 Rescan'],
  [DP, '` : `▶ ${r.done.length} flow(s) back on — verified', 'press the button again, or activate them in Setup of the target (Flows)'],
  [DP, '` : `▶ ${r.done.length} validation rule(s) back on — verified', 'press the button again, or activate them in Setup of the target (Object Manager → Validation Rules)'],
  [DP, 'could NOT be switched back on in ${orgLabel(p.targetOrg)}', 'the Deploy page lists them with a button to switch them on.'],
  [DP, 'showToast(`Child scan: ${res.error}', 'Scan it again; if it stays, reload the tabs of both orgs.'],
  [DP, 'showToast(`Child scan: ${failed.join(', 'Scan them again; if it stays, reload the tabs of both orgs.'],
  [DP, 'Could not count it: ${res.error}', 'Count it again; if it stays, reload the tabs of both orgs.'],
  [DP, 'The suggestions could not open', 'Press it again; if it stays, reload this page.'],
  [DP, 'The Matching window could not open', 'Press it again; if it stays, reload this page.'],
  [DP, 'showToast(`Merge all: ${done} merged', 'they stay listed: merge those one by one to see why'],
  [DP, 'Hard delete: deleted records cannot be brought back', 'Choose 🗑 Recycle Bin to keep them recoverable.'],
  [DP, 'in a Salesforce tab first — the fields of ${step.refObj} are read from there', null, 'the line is the instruction'],
  [DP, '${b.label}: needs ${b.error}', null, 'says what the typed value needs'],
  [DP, 'showToast(res.text, res.ok', null, 'the result of a merge, with the org\'s own error when it failed'],
  // ── entered at the merge of the 2026-12-11 wave: lines the other changes of that wave brought ──
  [BG, 'with their real values — they are marked as not blended on the Deploy page', 'To blend them, press 🎭 on their rows there (or 🎭 Blend all) and update them.'],
  [BG, 'written with their real values (marked as not blended) are not part of the PII audit below', 'To have them blended and audited, press 🎭 on their rows on the Deploy page and update them.'],
  [BG, 'with their parents they span more than ${PL.maxSubs} object levels', 'deploy the upper levels first (a parent already in the target is not a level), then run the dry run again.'],
  [BG, 'child-first record(s) were checked without their parent link', 'set ${o} to parent first in the deployment and run the dry run again.'],
  [SC, 'outside the record filter could not be read', 'Press 🔄 Rescan before deploying; if it stays, pair it by hand in Match Review.'],
  [SC, 'more remembered record(s) sit outside the record filter in the target than one scan reads', 'Narrow the record filter, or filter by a field the target holds unchanged.'],
  [SC, 'more source record(s) to ask about than one scan asks for', 'Narrow the record filter, or filter by a field the target holds unchanged.'],
  [RC, 'with their real values — they are marked as not blended. To blend them', 'press 🎭 on their rows on the Deploy page (or 🎭 Blend all) and update them again.'],
  [DP, 'so the 🎭 marks were not changed', 'Wait for it to finish, then press 🎭 again.'],
  [DP, 'The 🎭 marks could not be saved', 'Free browser storage and press 🎭 again to keep them.'],
  [DP, 'A run is in progress, so nothing was merged', 'Wait for the run to finish, then press Merge again.'],
  [DP, 'Nothing was merged: these records are in an org that is not the source or the target', 'Open the deployment the run belongs to and run it again, or merge the records in Salesforce.'],
  [DP, 'cannot be asked for the parent by it', 'Pick a text field as the first field'],
  [RC, 'the objects left ticked held only the new parents of records of the unticked objects', 'Press Dry run again and leave the child object ticked.'],
  [RC, 'No object is ticked, so the dry run was not started', 'Press Dry run again and leave at least one object ticked.'],
  // 2026-12-14: the fix offers of a duplicate rule's refusal card
  [BG, 'Salesforce was asked which record each of', 'Fix the ones named, then press 🧪 Dry run again'],
  [DP, 'A run is in progress, so nothing was changed', 'Wait for the run to finish, then press the button again.'],
  [DP, 'Nothing was changed: the deployment of this run is not open on this page', 'Open it on the Deploy page and press 🧪 Dry run again.'],
  [DP, 'has no duplicate rule in the Automation list of this run, so nothing was ticked', 'Press Rescan to read the list again.'],
  [DP, 'The bypass could not be ticked', 'Tick “bypass duplicate rules” in the Automation panel yourself.'],
  [DP, 'Nothing was paired: this deployment is not a saved one', 'Save the deployment, press 🧪 Dry run again, and pair from its card.'],
  [DP, 'pairing(s) could not be taken back', 'Press the button again; if it stays, reload this page.'],
  [DP, "'Nothing was paired. ' + takenTxt", 'Press 🧪 Dry run again and pair from its card.'],
  [DP, 'showToast(_DEP_PAUSE_BUSY', null, 'A run into this org is in progress: the text itself says to wait and where a leftover is listed'],
  [DP, 'Nothing was changed: the flows of', 'Press the button again.'],
  [DP, 'The pairing could not be remembered, so nothing changed', 'Press the button again; if it stays, reload this page and press 🧪 Dry run again.'],
  [DP, 'paired with the record Salesforce names, and both orgs were read again', 'Tick what you deploy and press 🧪 Dry run again'],
  [DP, 'could not be read again, so the lists on this page are the old ones', 'Open both orgs in Chrome tabs and press Rescan'],
  [DP, 'still under Insert after both orgs were read again', 'in the Insert list so no second record is sent'],
];

// The statements that put a line in front of the user, per file.
const PUSHERS = {
  [BG]: /\bdiagnostics\.push\(|\bsay\(`/,
  [SC]: /\b(memWarnings|keyFallbackWarnings|out\.errors)\.push\(/,
  [RC]: /\b(ovwErrors|warnings|bring\.notes|out\.errors)\.push\(/,
  [DP]: /\bnotes\.push\(/,
};
// A statement written over several lines: up to its closing `);`.
function statementAt(lines, i) {
  let t = lines[i];
  for (let k = 1; k < 6 && !t.includes(');'); k++) t += '\n' + (lines[i + k] || '');
  return t;
}

describe('an issue shown on the Deploy page also says what to do', () => {
  for (const [file, piece, todo, why] of LIST) {
    it(`${file}: ${piece.slice(0, 70)}`, () => {
      const hits = SRC[file].filter(l => l.includes(piece));
      expect(hits.length, `not in ${file} any more: ${piece}`).toBeGreaterThan(0);
      if (todo === null) { expect(String(why || '').length, 'a line with nothing to do says why').toBeGreaterThan(3); return; }
      for (const l of hits) expect(l).toContain(todo);
    });
  }

  for (const file of Object.keys(PUSHERS)) {
    it(`${file}: every warning statement is in the list`, () => {
      const pieces = LIST.filter(e => e[0] === file).map(e => e[1]);
      const bare = [];
      SRC[file].forEach((l, i) => {
        if (!PUSHERS[file].test(l) || /^\s*\/\//.test(l)) return;
        const st = statementAt(SRC[file], i);
        if (!pieces.some(p => st.includes(p))) bare.push(`${file}:${i + 1}: ${l.trim().slice(0, 160)}`);
      });
      expect(bare, 'a new line for the user: enter it in LIST with its what-to-do sentence').toEqual([]);
    });
  }

  // The toasts of a warning or an error, in the two files that draw the page.
  for (const file of [DP, RC]) {
    it(`${file}: every warning or error toast is in the list`, () => {
      const pieces = LIST.filter(e => e[0] === file).map(e => e[1]);
      const bare = [];
      SRC[file].forEach((l, i) => {
        if (!/showToast\(.*'(error|warning)'/.test(l) || /^\s*\/\//.test(l)) return;
        if (!pieces.some(p => l.includes(p))) bare.push(`${file}:${i + 1}: ${l.trim().slice(0, 160)}`);
      });
      expect(bare, 'a new toast for the user: enter it in LIST with its what-to-do sentence').toEqual([]);
    });
  }

  it('a warning never ends where the problem ends: the what-to-do sentences are sentences', () => {
    for (const [, , todo] of LIST) if (todo !== null) expect(todo.trim().length).toBeGreaterThan(8);
  });
});

describe('data blending wording in the lines of the Deploy page', () => {
  it('the scan says "blended value"', () => {
    const scan = SRC[SC].join('\n');
    expect(scan).not.toContain('fabricated value');
    expect(scan.split('under their blended value').length - 1).toBe(2);
  });
  it('the audit line of the run log says what the policy blends', () => {
    const bg = SRC[BG].join('\n');
    expect(bg).toContain('Blended by the policy, as expected: ');
    expect(bg).toContain('outside the fields the policy blends.');
    expect(bg).not.toContain('Fabricated by the policy');
  });
  // review 2026-12-11: the count of records sent to the fallback holds owners that are users AND owners that are
  // queues, whatever kind the fallback is - the way out names both, never only "create the queue" or "that user"
  it('a record sent to the fallback: the way out names a user and a queue', () => {
    const hits = SRC[RC].filter(l => l.includes('record(s) reassigned to the fallback'));
    expect(hits.length).toBe(3);
    for (const l of hits) {
      expect(l).toContain('an active user with the same e-mail or name, or a queue with the same API name');
      expect(l).not.toMatch(/create the queue in the target|make sure that user exists/);
    }
  });
  it('an automation list that could not be read names a control that exists', () => {
    expect(SRC[DP].join(' ')).not.toContain('open it in a tab and press again');
  });
  it('records whose write was not confirmed are looked at before they are run again', () => {
    const l = SRC[BG].find(x => x.includes('were left out of the files pass'));
    expect(l).toContain('was not confirmed');
    expect(l).toContain('Press 🔄 Rescan to see which of them the target holds now');
  });
  it('no line of the list says a dry run switches nothing off', () => {
    for (const f of [BG, RC, SC, DP]) expect(SRC[f].join('\n')).not.toMatch(/dry run (switches|switched) nothing off/i);
  });
});
