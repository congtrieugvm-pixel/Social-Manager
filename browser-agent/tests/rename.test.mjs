import test from 'node:test';
import assert from 'node:assert/strict';
import { renameAccount, candidates, validUsername } from '../dist/rename.js';
import { Operation } from '../dist/operation.js';

test('username rules and the names tried', () => {
  assert.ok(validUsername('shop.hana_01')); assert.ok(!validUsername('a')); assert.ok(!validUsername('bad name')); assert.ok(!validUsername('.dot')); assert.ok(!validUsername('x'.repeat(25)));
  const c = candidates('shop.hana');
  assert.equal(c[0], 'shop.hana'); assert.ok(c.length >= 3 && c.every(validUsername) && c.slice(1).every(n => /^shop\.hana\d{2,4}$/.test(n)));
  assert.ok(candidates('a'.repeat(24)).every(n => n.length <= 24));
});

// The Edit profile dialog as calibrated: availability shown as you type; Save on when free.
function profilePage({ taken = [], limited = false } = {}) {
  const s = { typed: '', open: false, saved: null, url: '', clicks: [] };
  const free = () => s.typed && !taken.includes(s.typed);
  const el = (name, extra = {}) => ({
    waitFor: async () => {}, isVisible: async () => (name === 'box' ? s.open : true), isEnabled: async () => (name === 'save' ? !!free() : true),
    click: async () => { s.clicks.push(name); if (name === 'entrance') s.open = true; if (name === 'save') { s.saved = s.typed; s.open = false; } if (name === 'cancel') s.open = false; },
    press: async k => { if (k === 'Delete') s.typed = ''; }, pressSequentially: async v => { s.typed = v; },
    getAttribute: async () => (s.saved ? `/@${s.saved}?lang=en` : '/@old.name?lang=en'),
    innerText: async () => (limited ? 'You can change your username once every 30 days.' : s.typed && taken.includes(s.typed) ? 'This username isn’t available. Please enter a new one.' : ''),
    locator: () => ({ first: () => el('text') }),
    filter: () => ({ first: () => ({ innerText: async () => '', getByRole: () => ({ first: () => ({ isVisible: async () => false }) }) }) }),
    ...extra,
  });
  const page = {
    url: () => s.url, goto: async u => { s.url = u; },
    locator: sel => ({ first: () => sel.includes('entrance') ? el('entrance') : sel.includes('Username') ? el('box') : sel.includes('save') ? el('save') : sel.includes('cancel') ? el('cancel') : sel.includes('nav-profile') ? el('nav') : el('other'),
      locator: () => ({ first: () => el('text') }),
      filter: () => ({ first: () => ({ innerText: async () => '', getByRole: () => ({ first: () => ({ isVisible: async () => false }) }) }) }) }),
  };
  return { s, page };
}

test('rename: a taken name gets digits, Save, then the new @handle is returned', async () => {
  const { s, page } = profilePage({ taken: ['shop.hana'] });
  const steps = [];
  const handle = await renameAccount(page, 'old.name', 'shop.hana', new Operation(() => true), t => steps.push(t));
  assert.match(handle, /^shop\.hana\d{2,4}$/); assert.equal(s.saved, handle);
  assert.ok(steps.some(t => t.includes('Thử username @shop.hana')) && steps.some(t => t.startsWith('Lưu username')));
});

test('rename: TikTok\'s 30-day limit and an all-taken list are reported', async () => {
  await assert.rejects(renameAccount(profilePage({ limited: true }).page, 'old.name', 'new.name', new Operation(() => true)), /RENAME_LIMIT/);
  const all = candidates('x.y'); // every candidate taken (random digits: mark any x.y* as taken)
  const { page } = profilePage({ taken: [] });
  const taken = profilePage({});
  taken.page.locator = page.locator; // same page, but everything typed is taken:
  const p2 = profilePage({ taken: { includes: () => true } });
  await assert.rejects(renameAccount(p2.page, 'old.name', 'x.y', new Operation(() => true)), /RENAME_TAKEN/);
  assert.ok(all.length);
  await assert.rejects(renameAccount(p2.page, 'old.name', 'bad name', new Operation(() => true)), /RENAME_FAILED/);
});