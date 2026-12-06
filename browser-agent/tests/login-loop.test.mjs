import test from 'node:test';
import assert from 'node:assert/strict';
import { loginUntilDone, watchVerification, registerAccount, SIGNUP_URL, acceptTerms, onLoginProgress } from '../dist/login.js';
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

test('sign-up: hands off while the CAPTCHA is up, stops on "already registered", done at the @handle', async () => {
  const state = { captcha: true, polls: 0, done: false, error: null, clicks: 0, emailVisible: false };
  const el = (visible = false) => ({
    isVisible: async () => visible, isEnabled: async () => true, inputValue: async () => '', innerText: async () => '',
    click: async () => { state.clicks++; }, pressSequentially: async () => { state.clicks++; }, press: async () => {}, scrollIntoViewIfNeeded: async () => {},
    getAttribute: async () => null,
  });
  const page = {
    url: () => 'https://www.tiktok.com/signup/phone-or-email/email?lang=en',
    goto: async () => {},
    getByRole: () => ({ all: async () => [] }),
    getByText: () => ({ all: async () => [] }),
    locator: s => {
      if (s.includes('profile-icon')) return { first: () => ({ getAttribute: async () => (state.done ? '/@fresh.one' : null) }) };
      if (s.includes('captcha')) return { first: () => ({ isVisible: async () => { state.polls++; if (state.polls > 3) state.captcha = false; if (state.polls > 4 && !state.error) state.done = true; return state.captcha; } }) };
      if (s === 'form') return { getByText: () => ({ first: () => ({ innerText: async () => { if (state.error) return state.error; throw new Error('none'); } }) }) };
      if (s.includes('name="email"')) return { all: async () => [el(state.emailVisible)], first: () => el(state.emailVisible) };
      return { all: async () => [], first: () => el(false) };
    },
  };
  const out = await registerAccount(page, 'me@hotmail.com', 'Secr3t!pass', () => {}, undefined, 10_000, 5);
  assert.deepEqual(out, { result: 'submitted', handle: 'fresh.one' });
  assert.equal(state.clicks, 0, 'nothing is clicked while the CAPTCHA is on screen');
  // TikTok says the email is taken: stop and say why.
  Object.assign(state, { captcha: false, polls: 10, done: false, error: 'This email address is already registered', emailVisible: true });
  const taken = await registerAccount(page, 'me@hotmail.com', 'x', () => {}, undefined, 5_000, 5);
  assert.equal(taken.result, 'rejected'); assert.match(taken.error, /already registered/);
  // A closed window stops it.
  await assert.rejects(registerAccount(page, 'me@hotmail.com', 'x', () => { throw new Error('INTERRUPTED'); }, undefined, 1000, 5), /INTERRUPTED/);
  assert.ok(SIGNUP_URL.includes('/signup/') && SIGNUP_URL.includes('lang=en'));
});
test('"Terms and Conditions": ticks "Agree to all", then Continue — and reports the step', async () => {
  const st = { agreed: false, continued: false, steps: [] };
  const page = {
    getByText: re => ({ all: async () => (re.test('Agree to all') ? [{ isVisible: async () => true, click: async () => { st.agreed = true; } }] : []) }),
    getByRole: () => ({ first: () => ({ isEnabled: async () => st.agreed, click: async () => { st.continued = true; } }) }),
  };
  onLoginProgress(page, (name) => st.steps.push(name));
  assert.equal(await acceptTerms(page), true);
  assert.ok(st.agreed && st.continued); assert.deepEqual(st.steps, ['terms']);
  const none = { getByText: () => ({ all: async () => [] }), getByRole: () => ({ first: () => ({}) }) };
  assert.equal(await acceptTerms(none), false);
});