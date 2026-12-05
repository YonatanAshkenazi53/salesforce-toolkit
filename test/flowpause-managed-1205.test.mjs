// A record-triggered flow of an installed managed package is listed and switched like the org's own (owner 2026-12-04:
// "i wanted to test data deploment on managed flows.." / "and validation rules, duplication rules"). Read live
// 2026-12-05 on Animal Shelter Starter (namespace animalshelters): FlowDefinition takes activeVersionNumber 0 for a
// package flow and takes its version back. Before, such a flow was only named as one that "cannot be switched".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('sftk-flowpause.js', ['sftkFlowPauseSelect']);
const SRC = readFileSync(new URL('../sftk-flowpause.js', import.meta.url), 'utf8');
const ids = new Map([['Account', 'Account'], ['01I1', 'animalshelters__Breed__c']]);
const d = x => ({ TriggerType: 'RecordAfterSave', TriggerObjectOrEventId: 'Account', ActiveVersionId: '301', ManageableState: 'unmanaged', ...x });

describe('sftkFlowPauseSelect with package flows', () => {
  it('a package flow with a namespace is one of the flows, named ns__Name and marked with its package', () => {
    const r = F.sftkFlowPauseSelect([d({ DurableId: '300P', ApiName: 'Breed_Name_Update_Flow', NamespacePrefix: 'animalshelters', Label: 'Breed - Name Update Flow', TriggerType: 'RecordBeforeSave', TriggerObjectOrEventId: '01I1', ManageableState: 'installed' })], ids);
    expect(r.managed).toEqual([]);
    expect(r.own).toEqual([{ apiName: 'animalshelters__Breed_Name_Update_Flow', label: 'Breed - Name Update Flow', defId: '300P', verId: '301', object: 'animalshelters__Breed__c', scheduled: false, pkg: 'animalshelters' }]);
  });
  it('a flow of the org itself with the same name stays a separate row', () => {
    const r = F.sftkFlowPauseSelect([d({ DurableId: '300A', ApiName: 'Same', Label: 'Mine' }), d({ DurableId: '300B', ApiName: 'Same', NamespacePrefix: 'pk', Label: 'Theirs', ManageableState: 'installed' })], ids);
    expect(r.own.map(f => f.apiName).sort()).toEqual(['Same', 'pk__Same']);
    expect(r.own.find(f => f.apiName === 'Same').pkg).toBeUndefined();
  });
  it('installed with no namespace to name it by: named, left on', () => {
    const r = F.sftkFlowPauseSelect([d({ DurableId: '300Z', ApiName: 'Z', Label: 'Zed', ManageableState: 'installed' })], ids);
    expect(r.own).toEqual([]);
    expect(r.managed).toEqual(['Zed (Account)']);
  });
});

describe('the switch reads back by the definition, not by a name two flows may share', () => {
  it('lists the namespace, verifies and undoes by DurableId, looks a package flow up by its bare name', () => {
    expect(SRC).toContain('SELECT DurableId, ApiName, NamespacePrefix, Label, TriggerType');
    expect(SRC).toContain('SELECT DurableId, ActiveVersionId FROM FlowDefinitionView WHERE DurableId IN (');
    expect(SRC).toContain('FROM FlowDefinitionView WHERE DurableId = ${_sftkFpLit(f.defId)}');
    expect(SRC).not.toContain('FROM FlowDefinitionView WHERE ApiName');
    expect(SRC).toContain('SELECT Id, DeveloperName, NamespacePrefix FROM FlowDefinition WHERE DeveloperName IN (');
  });
});
