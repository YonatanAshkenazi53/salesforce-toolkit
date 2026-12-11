// 2026-12-11 — the backlog row "custom settings - part 2, still owed", part (c): "a custom-setting record row offers
// only ↗ Setup — give it ⇄ Replace / ✂ Remove of the name inside the value, with the before/after and a restore
// point". The code already held it (commits 7a37f4a ✂ and 00af5c7 ⇄): this file pins what the row asks for, end to
// end, so the row can be closed on it. The only change of 2026-12-11 is the group's note, which named ✂ alone.
// A custom setting record is DATA: the way back is the value that was read first, written back by ↩ Undo.
// NOT proven here: the write and its undo against a live org.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const { fcSettingValueWithout } = extractFunctions('field-cleaner.js', ['fcSettingValueWithout']);
const FC = readFileSync(new URL('../field-cleaner.js', import.meta.url), 'utf8');
const O = 'Account', F = 'SFTK_Gap__c', NF = 'SFTK_Gap2__c';

describe('the value after ✂ Remove and after ⇄ Replace', () => {
  it('✂ takes the name out of a list and tidies the separator it leaves', () => {
    expect(fcSettingValueWithout(`Name, ${F}, Phone`, O, F, null)).toBe('Name, Phone');
    expect(fcSettingValueWithout(`${O}.${F};Account.Phone`, O, F, null)).toBe('Account.Phone');
    expect(fcSettingValueWithout(F, O, F, null)).toBe('');
  });
  it('⇄ writes the replacement where the name was, with the object prefix kept', () => {
    expect(fcSettingValueWithout(`Name, ${F}, Phone`, O, F, NF)).toBe(`Name, ${NF}, Phone`);
    expect(fcSettingValueWithout(`${O}.${F}`, O, F, NF)).toBe(`${O}.${NF}`);
  });
  it('a longer name that only contains the field’s name, and another object’s field of this name, are left alone', () => {
    expect(fcSettingValueWithout(`My_${F}, ${F}_Old__c`, O, F, null)).toBe(`My_${F}, ${F}_Old__c`);
    expect(fcSettingValueWithout(`Contact.${F}`, O, F, NF)).toBe(`Contact.${F}`);
  });
});

describe('the row and its confirmation', () => {
  it('a record the scan read gets ✂ Remove, and ⇄ Replace when a replacement field is picked', () => {
    expect(FC).toContain("if (type === 'CustomSettingRecord' && _csRows.has(String(id || '').slice(0, 15))) return { type, mdType: 'CustomSettingRecord', what: 'custom setting value', special: 'settingValue', edit: 'settingValue' };");
    const line = FC.split('\n').find(l => l.includes("if (spec && spec.special === 'settingValue') return"));
    expect(line).toContain('data-swap="1" data-way="delete"');
    expect(line).toContain('⇄ Replace</button>');
    expect(line).toContain('data-swap="0" data-way="delete"');
    expect(line).toContain('✂ Remove</button>');
    expect(line).toContain('the value as it is now is shown first and kept; ↩ Undo writes it back');
  });
  it('the confirmation shows each column as it is and as it will be', () => {
    expect(FC).toContain('prePlan.shown.map(x => `<li><b>${esc(x.col)}</b><span><code>${esc(x.before)}</code> → ${x.after ? `<code>${esc(x.after)}</code>` : \'<i>empty</i>\'}</span></li>`)');
    expect(FC).toContain('the value as it is now is kept, and ↩ Undo in History writes it back.');
  });
  it('the value read first is the way back, and the write is verified by reading the record again', () => {
    expect(FC).toContain('return { files: null, patch: { path, body: after }, undoPatch: { path, body: before }, shown,');
    expect(FC).toContain("if (rec === null) throw new Error('the custom setting record could not be read — nothing is changed without the value to put back');");
    expect(FC).toContain("gone: async () => { const a = await read(); return !!a && shown.every(x => (a[x.col] == null ? '' : String(a[x.col])) === x.after); } };");
  });
  it('the group’s note names both ways and where to change the value by hand', () => {
    const note = /CustomSettingRecord: \{[^\n]*\n\s*note: '([^']*)'/.exec(FC)[1];
    expect(note).toContain('✂ takes the field’s name out of the value, ⇄ writes the replacement field’s name there');
    expect(note).toContain('↩ Undo writes it back');
    expect(note).toContain('Setup → Custom Settings → Manage');
  });
});
