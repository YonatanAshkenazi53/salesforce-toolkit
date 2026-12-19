// Org health: what a visitor who is not logged in can reach (owner 2026-12-04: "we need to check the community user
// permissions things and how communities were hacked" / "for the health check" / "i remember some permissions allowed
// hackers to exploite community users"). The 2026 data thefts from Experience Cloud sites read through the guest user
// profile; the card checks what Salesforce's advisory of 2026-03-07 says to close, each line with where to change it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractFunctions } from './extract.mjs';

const F = extractFunctions('studio-orghealth.js', ['sftkOhGuestVerdict']);
const OH = readFileSync(new URL('../studio-orghealth.js', import.meta.url), 'utf8');
const site = { name: 'Help Center', status: 'Live', selfReg: false, guestMembers: false, guestApi: false };
const closed = { secureGuest: true, siteUserVis: false, portalUserVis: false };
const P = 'the profile Help Center Profile';
const o = (obj, x) => ({ obj, read: false, create: false, edit: false, del: false, viewAll: false, modifyAll: false, ext: 'Private', ...x });

describe('sftkOhGuestVerdict', () => {
  it('an org with no site, and a site with no active guest user: nothing to read through', () => {
    expect(F.sftkOhGuestVerdict({ sites: [] })).toEqual({ tone: 'good', headline: 'No public site in this org: there is no active guest user to read data', lines: [] });
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: [] });
    expect(v.tone).toBe('good');
    expect(v.headline).toBe('1 site, no active guest user: nobody reaches data without logging in');
  });
  it('a closed guest user is an all-clear that says what it did not see', () => {
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: ['Help Center Profile'], sys: [{ name: P }], objs: [], sharing: closed });
    expect(v.tone).toBe('good');
    expect(v.lines[0]).toContain('Apex that runs without sharing is not seen by this check');
  });
  it('API Enabled on the guest profile is the first thing to close, with where', () => {
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: ['Help Center Profile'], sys: [{ name: P, api: true }], objs: [], sharing: closed });
    expect(v.tone).toBe('bad');
    expect(v.headline).toBe('1 site: 1 to close now for visitors who are not logged in');
    expect(v.lines[0]).toContain('API Enabled is on for the profile Help Center Profile');
    expect(v.lines[0]).toContain('Switch it off in the System Permissions of each one named. The guest profile is at Setup > Digital Experiences > All Sites');
  });
  it('View All, Edit and Delete on an object, and the secure guest switch off', () => {
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: ['x'], sys: [{ name: P }],
      objs: [o('Case', { read: true, viewAll: true }), o('Lead', { read: true, edit: true })], sharing: { ...closed, secureGuest: false } });
    expect(v.tone).toBe('bad');
    expect(v.lines.some(l => l.startsWith('The guest user has View All or Modify All on Case'))).toBe(true);
    expect(v.lines.some(l => l.startsWith('The guest user can edit or delete Lead'))).toBe(true);
    expect(v.lines.some(l => l.startsWith('"Secure guest user record access" is off'))).toBe(true);
  });
  it('a readable object whose external default is not Private is named with its default', () => {
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: ['x'], sys: [{ name: P }],
      objs: [o('Account', { read: true, ext: 'Read' }), o('Knowledge__kav', { read: true }), o('Order', { read: true, ext: 'ControlledByParent' })], sharing: closed });
    expect(v.tone).toBe('warn');
    expect(v.lines[0]).toContain('Guests can read 1 object whose Default External Access is not Private: Account (Read)');
    expect(v.lines[1]).toContain('The guest profile can read 2 objects: Knowledge__kav, Order');
    expect(v.headline).toBe('1 site: 2 to review for visitors who are not logged in');
  });
  it('the softer switches: create, View All Users, user visibility, members, self-registration', () => {
    const v = F.sftkOhGuestVerdict({ sites: [{ ...site, selfReg: true, guestMembers: true, guestApi: true }], profiles: ['x'],
      sys: [{ name: P, viewAllUsers: true }], objs: [o('Case', { create: true })], sharing: { secureGuest: true, siteUserVis: true, portalUserVis: true } });
    expect(v.tone).toBe('warn');
    const all = v.lines.join('\n');
    expect(all).toContain('Guests can create Case');
    expect(all).toContain('View All Users is on for the profile Help Center Profile');
    expect(all).toContain('Site User Visibility and Portal User Visibility are on');
    expect(all).toContain('"Let guest users see other members of this site" is on for Help Center');
    expect(all).toContain('Self-registration is on for Help Center');
  });
  it('Sharing Settings that could not be read are said, never taken as closed', () => {
    const v = F.sftkOhGuestVerdict({ sites: [site], profiles: ['x'], sys: [{ name: P }], objs: [], sharing: null });
    expect(v.tone).toBe('warn');
    expect(v.lines[0]).toContain('Sharing Settings could not be read');
  });
});

describe('the card', () => {
  it('reads, never writes, and treats an org without Digital Experiences as an answer', () => {
    const a = OH.indexOf("id: 'guest'"), z = OH.indexOf("].filter(c => !c.needs", a);
    const card = OH.slice(a, z);
    expect(a).toBeGreaterThan(0);
    expect(card).toContain('calls: () => 6');
    expect(card).toContain("if (!noNetwork && (!net || net.error)) throw");
    expect(card).not.toContain("return sftkOhGuestVerdict({ sites: [] })");   // the guest users are always read
    expect(card).toContain("FROM User WHERE UserType = 'Guest' AND IsActive = true");
    expect(card).toContain("'SELECT Metadata FROM SharingSettings', true");
    expect(card).not.toMatch(/SF_UPDATE|SF_CREATE|SF_DELETE|sftkWriteVerified|PATCH|POST/);
  });
  it('its button opens the org\'s own Sharing Settings', () => {
    expect(OH).toContain("setup: '/lightning/setup/SecuritySharing/home'");
    expect(OH).toContain("if (fix.setup) chrome.tabs.create({ url: String(ctx.orgUrl || '')");
  });
});
