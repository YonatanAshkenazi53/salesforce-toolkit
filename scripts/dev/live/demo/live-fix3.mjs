// FLS for the demo: the admin's profile cannot see a field deployed through metadata, so a permission set grants it (live-clean2 removes it).
// Run from this folder, after live-fix.mjs and live-fix2.mjs: node live-fix3.mjs
// The source folder live5/ and live4-report.json are written here (both are git-ignored outputs, like the siblings' folders).
// live-fix4.mjs deploys the same permission set again with every demo field: after a re-run of this one, run live-fix4.mjs again.
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { NS, ORG, sf, soql, deploySrc } from './lib.mjs';
const X = '<?xml version="1.0" encoding="UTF-8"?>\n';
const F = 'SFTK_Live_Blk__c';
const D = 'live5/force-app/main/default/permissionsets';
rmSync('live5', { recursive: true, force: true }); // live-fix5.mjs builds its own source in the same folder
mkdirSync(D, { recursive: true });
writeFileSync(`${D}/SFTK_Live_Access.permissionset-meta.xml`, `${X}<PermissionSet ${NS}>
    <description>SFTK live demo fixture: read/edit on the demo field. Safe to delete.</description>
    <fieldPermissions><editable>true</editable><field>Account.${F}</field><readable>true</readable></fieldPermissions>
    <hasActivationRequired>false</hasActivationRequired>
    <label>SFTK Live Access</label>
</PermissionSet>\n`);
console.log('G5', (await deploySrc('deploy live5 (permset)', 'live5')).status);
const a = await sf(['org', 'assign', 'permset', '-o', ORG, '--name', 'SFTK_Live_Access']);
console.log('assigned:', JSON.stringify(a.result || a).slice(0, 200));
// the private report of live-fix2.mjs: the Reports API refuses the column until the permission set is assigned
writeFileSync('live4-report.json', JSON.stringify({ reportMetadata: { name: 'SFTK Live Report', reportFormat: 'TABULAR', reportType: { type: 'AccountList' }, detailColumns: ['ACCOUNT.NAME', `Account.${F}`], reportFilters: [{ column: `Account.${F}`, operator: 'equals', value: 'never@sftk.invalid' }] } }));
const existing = await soql("SELECT Id FROM Report WHERE Name = 'SFTK Live Report'");
if (existing.length) console.log('report: already there', existing[0].Id);
else { const r = await sf(['api', 'request', 'rest', '/services/data/v62.0/analytics/reports', '--method', 'POST', '--body', '@live4-report.json', '-o', ORG]); console.log('report:', r.reportMetadata ? r.reportMetadata.id : JSON.stringify(r).slice(0, 300)); }
