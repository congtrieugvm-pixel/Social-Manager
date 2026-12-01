import test from 'node:test';
import assert from 'node:assert/strict';
import { loginUntilDone, watchVerification, registerAccount, SIGNUP_URL } from '../dist/login.js';
import { base32, totp } from '../dist/totp.js';

const LOGIN = 'https://www.tiktok.com/login/phone-or-email/email';
// A login page whose n-th press of Log in gives outcomes[n] (an error text, or null = TikTok lets us in).
function loopPage(outcomes) {
  const state = { url: LOGIN, clicks: 0, names: [], gotos: 0, err: null };
  const field = selector => ({
    waitFor: async () => {}, count: async () => 1, isVisible: async () => false, isEnabled: async () => true,
    fill: async v => { if (selector.includes('username')) state.names.push(v); },
    press: async () => {}, inputValue: async () => '', pressSequentially: async () => {}, all: async () => [],
    click: async () => {
      if (!selector.includes('login-button')) return;
      const o = outcomes[Math.min(state.clicks, outcomes.length - 1)]; state.clicks++;
      if (o === null) state.url = 'https://www.tiktok.com/foryou'; else state.err = o;
    },
    getByText: () => ({ first: () => ({ innerText: async () => { if (state.err && state.url === LOGIN) return state.err; throw new Error('none'); } }) }),
    first: () => ({ isVisible: async () => false, isEnabled: async () => false }),
  });
  // username / password / button "visible" for the form checks
  const page = {
    url: () => state.url,
    locator: s => { const f = field(s); if (/username|password|login-button/.test(s)) f.isVisible = async () => true; return f; },
    getByText: () => ({ first: () => ({ isVisible: async () => false }), all: async () => [] }),
    getByRole: () => ({ first: () => ({ isVisible: async () => false, isEnabled: async () => false }) }),
    goto: async () => { state.url = LOGIN; state.err = null; state.gotos++; },
  };
  return { state, page };
}
const fast = { pause: () => 0 };

test('other errors: keeps pressing Log in, alternating username and email, until TikTok lets it in', async () => {
  const p = loopPage(['Something went wrong. Try again', "Account doesn't exist", null]);
  const out = await loginUntilDone(p.page, 'alice', 'a@x.com', 'secret', () => {}, null, undefined, fast);
  assert.equal(out.result, 'submitted'); assert.equal(out.tries, 3);
  assert.deepEqual(p.state.names, ['alice', 'a@x.com', 'alice']);
  assert.equal(p.state.gotos, 2, 'a fresh login form for every new try');
  const viaEmail = loopPage(['Something went wrong. Try again', null]);
  assert.equal((await loginUntilDone(viaEmail.page, 'alice', 'a@x.com', 'secret', () => {}, null, undefined, fast)).via, 'email');
});

test('a wrong password stops it (after trying the username AND the email): the window is closed', async () => {
  const both = loopPage(['Incorrect account or password']);
  const out = await loginUntilDone(both.page, 'alice', 'a@x.com', 'secret', () => {}, null, undefined, fast);
  assert.equal(out.result, 'wrong_password'); assert.deepEqual(both.state.names, ['alice', 'a@x.com']);
  const noEmail = loopPage(['Incorrect account or password']);
  assert.equal((await loginUntilDone(noEmail.page, 'alice', null, 'secret', () => {}, null, undefined, fast)).result, 'wrong_password');
  assert.equal(noEmail.state.clicks, 1);
  // Wrong for the old @handle but right for the email: signed in with the email.
  const handle = loopPage(['Incorrect account or password', null]);
  const ok = await loginUntilDone(handle.page, 'oldhandle', 'a@x.com', 'secret', () => {}, null, undefined, fast);
  assert.equal(ok.result, 'submitted'); assert.equal(ok.via, 'email');
});

test('paced and bounded: slows down when TikTok says too many attempts, stops at the limit', async () => {
  const p = loopPage(['Maximum number of attempts reached. Try again later.']);
  const pauses = [];
  const out = await loginUntilDone(p.page, 'alice', 'a@x.com', 'secret', () => {}, null, undefined, { maxTries: 4, pause: (n, limited) => { pauses.push(limited); return 0; } });
  assert.equal(out.result, 'rejected'); assert.equal(p.state.clicks, 4);
  assert.deepEqual(pauses, [true, true, true]);
  assert.equal((await loginUntilDone(p.page, 'alice', 'a@x.com', null)).result, 'no_password');
  // A stop (window closed / job cancelled) ends it at once.
  let n = 0;
  await assert.rejects(loginUntilDone(loopPage(['Try again']).page, 'alice', null, 'secret', () => { if (++n > 3) throw new Error('INTERRUPTED'); }, null, undefined, fast), /INTERRUPTED/);
});

test('the 2-step code is typed by itself whenever its box shows up — once per code, never elsewhere', async () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const typed = [], enters = [];
  let shown = true, otp = true;
  const box = {
    isVisible: async () => shown, getAttribute: async () => (otp ? 'one-time-code' : null), inputValue: async () => '',
    focus: async () => {}, press: async k => { if (k === 'Enter') enters.push(k); }, pressSequentially: async v => { typed.push(v); },
  };
  const page = {
    isClosed: () => false,
    locator: () => ({ all: async () => (shown ? [box] : []) }),
    getByText: () => ({ all: async () => [] }),
    getByRole: () => ({ first: () => ({ isVisible: async () => false, isEnabled: async () => false }) }),
  };
  const stop = watchVerification({ pages: () => [page] }, secret, undefined, () => false, 20);
  for (let i = 0; i < 300 && !typed.length; i++) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 1300)); // it waits a moment after typing, then submits
  stop();
  assert.equal(typed.length, 1, 'typed once (same code is not typed again)');
  assert.ok([totp(base32(secret)), totp(base32(secret), Date.now() - 30_000)].includes(typed[0]));
  assert.equal(enters.length, 1, 'submitted');
  // A numeric box with no verification text around it (e.g. somewhere in Studio) is left alone.
  typed.length = 0; otp = false;
  const stop2 = watchVerification({ pages: () => [page] }, secret, undefined, () => false, 20);
  await new Promise(r => setTimeout(r, 300)); stop2();
  assert.equal(typed.length, 0);
  // No 2FA key and no mailbox: nothing to type.
  assert.equal(typeof watchVerification({ pages: () => [page] }, null), 'function');
});

test('sign-up: fills the email and the new password, finishes when TikTok shows the new @handle', async () => {
  const state = { url: '', email: '', password: '', polls: 0 };
  const input = kind => ({
    isVisible: async () => true,
    inputValue: async () => state[kind],
    fill: async v => { state[kind] = v; },
  });
  const page = {
    url: () => state.url,
    goto: async u => { state.url = u; },
    context: () => ({ pages: () => [] }),
    locator: s => {
      if (s.includes('profile-icon')) return { first: () => ({ getAttribute: async () => (++state.polls > 3 ? '/@new.creator_1' : null) }) };
      const kind = s.includes('password') ? 'password' : 'email';
      return { all: async () => [input(kind)], first: () => ({ inputValue: async () => state[kind] }) };
    },
  };
  const out = await registerAccount(page, 'me@hotmail.com', 'Secr3t!pass', () => {}, undefined, 10_000, 5);
  assert.equal(state.url, SIGNUP_URL); assert.ok(SIGNUP_URL.includes('/signup/') && SIGNUP_URL.includes('lang=en'));
  assert.equal(state.email, 'me@hotmail.com'); assert.equal(state.password, 'Secr3t!pass');
  assert.deepEqual(out, { result: 'submitted', handle: 'new.creator_1' });
  // Not finished in time: pending (window left open). A closed window stops it.
  state.polls = -1e9;
  assert.equal((await registerAccount(page, 'me@hotmail.com', 'x', () => {}, undefined, 30, 5)).result, 'pending');
  await assert.rejects(registerAccount(page, 'me@hotmail.com', 'x', () => { throw new Error('INTERRUPTED'); }, undefined, 1000, 5), /INTERRUPTED/);
});