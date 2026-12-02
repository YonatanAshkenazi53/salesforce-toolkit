// 2026-12-02 — the owner's screenshot of Field Cleaner's "All at once": one flow "not done" because the read of
// its v50 got no answer in 30 s; the text carried the request's address and nothing to do about it.
import { describe, it, expect } from 'vitest';
import { extractFunctions } from './extract.mjs';
import { readFileSync } from 'node:fs';
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const { sftkFriendlyError } = extractFunctions('sftk-friendly-error.js', ['sftkDecodeEntities', 'sftkFriendlyError']);

describe('a request Salesforce did not answer', () => {
  const RAW = 'Request timed out after 30 s — URL: https://x.my.salesforce.com/services/data/v62.0/tooling/sobjects/Flow/301dL00002ekMS6QAM';
  it('is said in plain words, without the address of the request, and with what to do', () => {
    const fe = sftkFriendlyError(RAW);
    expect(fe.type).toBe('timeout');
    expect(fe.message).toBe('Salesforce did not answer within 30 seconds');
    expect(fe.message + fe.hint).not.toMatch(/https?:|services\/data/);
    expect(fe.hint).toMatch(/A read can simply be run again; after a write, check what was written/);
    expect(fe.raw).toBe(RAW);                       // the full text stays for copy and paste
  });
  it('a phase prefix does not hide it', () => { expect(sftkFriendlyError('update: ' + RAW).type).toBe('timeout'); });
});

describe('Field Cleaner reads every version of a flow before planning', () => {
  const src = read('field-cleaner.js');
  const at = src.indexOf('async function fixFlowPlan(');
  const body = src.slice(at, src.indexOf('const plan = sftkFlowSurgeryPlan(', at));
  it('a read that got no answer is asked again, up to three times — a read changes nothing', () => {
    expect(body).toContain('for (; tries < 3; ) {');
    expect(body).toContain("if (!(read?.error && /timed out|Failed to fetch|NetworkError/i.test(String(read.error)))) break;");
  });
  it('a version still unread stops the plan, and the text says the flow was left as it is and what to do', () => {
    expect(body).toContain('refusing to plan deletions from a partial picture of the flow. The flow was left as it is; run this row again.');
    expect(body).toContain('in ${tries} tries');
  });
});
