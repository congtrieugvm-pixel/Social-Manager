import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listVideos, fileChunks, reserveVideo, postVideo, waitForUpload, uploadSlot, UPLOADS_PER_PROXY, clearDraft, DRAFT_DB } from '../dist/posting.js';
import { personaFor } from '../dist/human.js';
import { Operation } from '../dist/operation.js';
import { navigateAccount } from '../dist/login.js';

// The nav shows the signed-in user when `signedIn`, nothing otherwise.
const navPage = (signedIn, urls) => ({
  url: () => 'https://www.tiktok.com/',
  goto: async url => { urls.push(url); throw new Error('Navigation interrupted by redirect'); },
  locator: () => ({ first: () => ({ isVisible: async () => false, getAttribute: async () => { if (signedIn) return '/@fixture'; throw new Error('absent'); } }) }),
});
test('a session that the page confirms survives TikTok redirect without filling login', async () => {
  const urls = [];
  assert.deepEqual(await navigateAccount(navPage(true, urls), true, 'fixture', 'password', true), { result: 'logged_in' });
  assert.deepEqual(urls, ['https://www.tiktok.com/?lang=en']);
});
test('an expired session cookie no longer skips the saved-credentials login', async () => {
  const urls = [];
  await navigateAccount(navPage(false, urls), true, 'fixture', 'password', true);
  // Opens home to check the session, then the login form — retried while a redirect keeps the page elsewhere.
  const login = 'https://www.tiktok.com/login/phone-or-email/email?lang=en';
  assert.deepEqual(urls, ['https://www.tiktok.com/?lang=en', login, login, login]);
});
test('without a saved session the login form is opened directly (no home-page redirect in between)', async () => {
  const urls = [];
  await navigateAccount(navPage(false, urls), false, 'fixture', 'password', true);
  assert.equal(urls[0], 'https://www.tiktok.com/login/phone-or-email/email?lang=en');
  assert.ok(urls.every(u => u.includes('/login/')), 'never visits the home page first');
});
test('chosen files: listed without reserving, taken exactly, never replaced by another video', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sm-pick-fixture-'));
  for (const n of ['01.mp4', '02.MOV', 'Tập 3.mp4', 'note.txt']) await writeFile(join(folder, n), 'fixture');
  const origin = 'https://fixture.invalid', base = { kind: 'post', ownerId: Date.now(), folder, shared: true };
  const names = async () => (await listVideos(origin, base)).files.map(f => f.name);
  assert.deepEqual(await names(), ['01.mp4', '02.MOV', 'Tập 3.mp4']);
  const third = await reserveVideo(origin, { ...base, id: 'a', accountId: 1, file: 'Tập 3.mp4' });
  assert.equal(third.video, join(folder, 'Tập 3.mp4'));
  await assert.rejects(reserveVideo(origin, { ...base, id: 'b', accountId: 2, file: 'Tập 3.mp4' }), /FILE_USED/);
  for (const file of ['gone.mp4', 'note.txt', '', '..\\01.mp4']) await assert.rejects(reserveVideo(origin, { ...base, id: 'c', accountId: 2, file }), /FILE_MISSING/);
  assert.deepEqual(await names(), ['01.mp4', '02.MOV']);
  assert.equal((await listVideos(origin, base)).used, 1);
  // A video TikTok never received may be chosen again.
  await writeFile(third.receipt, JSON.stringify({ state: 'retry', attempts: 1 }));
  assert.equal((await names()).length, 3);
  // The automatic split skips what was chosen.
  await reserveVideo(origin, { ...base, id: 'd', accountId: 1, file: '01.mp4' });
  assert.equal((await reserveVideo(origin, { ...base, id: 'e', accountId: 2 })).video, join(folder, '02.MOV'));
  await assert.rejects(listVideos(origin, { ...base, folder: join(folder, 'none') }), /FOLDER_INVALID/);
  const many = Array.from({ length: 300 }, (_, i) => ({ name: `Tập phim số ${i} – đặc biệt.mp4`, size: 1e8 + i }));
  const chunks = fileChunks(many);
  assert.deepEqual(chunks.flat(), many);
  assert.ok(chunks.every(c => JSON.stringify(c).replace(/[\u007f-\uffff]/g, '......').length < 6100));
  assert.deepEqual(fileChunks([]), [[]]);
});
test('a shared scenario folder gives each video to exactly one account, even in parallel', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sm-shared-fixture-'));
  for (const n of ['01', '02', '03']) await writeFile(join(folder, `${n}.mp4`), 'fixture');
  const base = { kind: 'post', ownerId: Date.now(), folder, shared: true };
  // Three accounts reserve at the same moment: three different files, then the pool is empty.
  const picks = await Promise.all([1, 2, 3].map(accountId => reserveVideo('https://fixture.invalid', { ...base, id: `j${accountId}`, accountId })));
  assert.deepEqual(picks.map(p => p.video).sort(), ['01', '02', '03'].map(n => join(folder, `${n}.mp4`)));
  await assert.rejects(reserveVideo('https://fixture.invalid', { ...base, id: 'j4', accountId: 4 }), /FOLDER_EMPTY/);
  // Without `shared`, each account still has its own ledger for the same folder.
  const own = await reserveVideo('https://fixture.invalid', { ...base, shared: false, id: 'j5', accountId: 5 });
  assert.equal(own.video, join(folder, '01.mp4'));
});
test('a video that failed before TikTok got it returns to the pool (3 tries), one window at a time', async () => {
  const { writeFile: wf } = await import('node:fs/promises');
  const folder = await mkdtemp(join(tmpdir(), 'sm-retry-fixture-'));
  await writeFile(join(folder, '01.mp4'), 'fixture');
  const base = { kind: 'post', ownerId: Date.now(), folder, shared: true };
  const first = await reserveVideo('https://fixture.invalid', { ...base, id: 'a', accountId: 1 });
  assert.equal(first.attempts, 0);
  // Upload failed before the Post click: marked 'retry' → two windows race for it, exactly one wins.
  await wf(first.receipt, JSON.stringify({ state: 'retry', attempts: 1, file: '01.mp4' }));
  const race = await Promise.allSettled([1, 2].map(n => reserveVideo('https://fixture.invalid', { ...base, id: `r${n}`, accountId: 1 + n })));
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(race.find(r => r.status === 'fulfilled').value.attempts, 1);
  assert.match(String(race.find(r => r.status === 'rejected').reason), /FOLDER_EMPTY/);
  // Tried 3 times: kept out of the pool. Posted / unknown: never reused.
  for (const state of [{ state: 'retry', attempts: 3 }, { state: 'unknown' }, { state: 'posted' }]) {
    await wf(first.receipt, JSON.stringify({ ...state, file: '01.mp4' }));
    await assert.rejects(reserveVideo('https://fixture.invalid', { ...base, id: 'x', accountId: 9 }), /FOLDER_EMPTY/, JSON.stringify(state));
  }
});
test('waiting for the upload presses Retry when TikTok says it failed, and gives up after 3', async () => {
  const fakePage = (failures, enableAfterPolls) => {
    let polls = 0, retries = 0;
    const failedNow = () => retries < failures;
    const retryBtn = { first: () => ({ click: async () => { retries++; } }) };
    const page = {
      getByText: () => ({ first: () => ({ isVisible: async () => failedNow() }) }),
      locator: () => ({ filter: () => ({ first: () => ({ isVisible: async () => true, getByRole: () => retryBtn }) }) }),
      getByRole: () => retryBtn,
      evaluate: async () => String(polls),
    };
    const button = { isEnabled: async () => !failedNow() && ++polls > enableAfterPolls };
    return { page, button, retries: () => retries };
  };
  const ok = fakePage(2, 1);
  await waitForUpload(ok.page, ok.button, new Operation(() => true), undefined, [0, 0, 0]);
  assert.equal(ok.retries(), 2, 'two failed uploads were retried, then it finished');
  const bad = fakePage(9, 0);
  await assert.rejects(waitForUpload(bad.page, bad.button, new Operation(() => true), undefined, [0, 0, 0]), /UPLOAD_FAILED/);
  assert.equal(bad.retries(), 3);
});
test('posting takes one file, skips reserved files per account and records confirmation', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sm-post-fixture-'));
  await writeFile(join(folder, '01.mp4'), 'fixture');
  await writeFile(join(folder, '02.mp4'), 'fixture');
  const job = { id: 'fixture', kind: 'post', ownerId: Date.now(), accountId: 1, folder, caption: 'Fixture caption', username: 'fixture' };
  let clicks = 0, moved = 0, drafts = 0, chosen, caption;
  const page = {
    url: () => 'https://www.tiktok.com/tiktokstudio/upload',
    goto: async () => {},
    waitForURL: async pred => { if (typeof pred === 'function' && !pred(page.url())) throw new Error('not navigated'); },
    locator: selector => ({ first: () => ({ isVisible: async () => false, getAttribute: async () => '/@fixture', waitFor: async () => {}, isEnabled: async () => true, boundingBox: async () => ({ x: 10, y: 10, width: 90, height: 36 }), click: async () => { if (selector.includes('post_video_button')) clicks++; }, setInputFiles: async path => { chosen = path; }, fill: async value => { caption = value; } }) }),
    // The account's hand moves the mouse (src/human.ts).
    isClosed: () => false, viewportSize: () => ({ width: 1280, height: 800 }), evaluate: async (_fn, arg) => { if (arg?.name === DRAFT_DB) { drafts++; return true; } }, mouse: { move: async () => { moved++; } },
    getByRole: () => ({ first: () => ({ waitFor: async () => {}, isVisible: async () => false, isEnabled: async () => true, click: async () => { clicks++; } }) }),
    getByText: () => ({ first: () => ({ waitFor: async () => {} }) }),
  };
  // The account's one window is reused for every video; opening another window is a failure.
  const session = { inspect: async () => 'logged_in', persona: { ...personaFor('fixture'), idleMin: 50, idleMax: 100, hoverMin: 1, hoverMax: 2 }, context: { pages: () => [page], newPage: async () => { throw new Error('must not open a new window'); } } };
  await postVideo('https://fixture.invalid', session, job, new Operation(() => true));
  assert.equal(drafts, 1, 'the draft of a confirmed post is removed');
  assert.equal(clicks, 1); assert.ok(moved >= 2, 'the mouse reaches for the caption and the Post button'); assert.equal(caption, 'Fixture caption'); assert.equal(chosen, join(folder, '01.mp4'));
  const next = await reserveVideo('https://fixture.invalid', { ...job, id: 'second' });
  assert.equal(next.video, join(folder, '02.mp4'));
  await assert.rejects(reserveVideo('https://fixture.invalid', job), /FOLDER_EMPTY/);
  const differentAccount = await reserveVideo('https://fixture.invalid', { ...job, accountId: 2 });
  assert.equal(differentAccount.video, join(folder, '01.mp4'));
  const unknownJob = { ...job, accountId: 3 };
  page.getByText = () => ({ first: () => ({ waitFor: async () => { throw new Error('no confirmation'); } }) });
  await assert.rejects(postVideo('https://fixture.invalid', session, unknownJob, new Operation(() => true)), /POST_UNKNOWN/);
  assert.equal(drafts, 1, 'a post with an unknown result keeps its draft');
  const afterUnknown = await reserveVideo('https://fixture.invalid', unknownJob);
  assert.equal(afterUnknown.video, join(folder, '02.mp4'));
  const previousClicks = clicks;
  page.locator = () => ({ first: () => ({ isVisible: async () => false, getAttribute: async () => '/@other-account' }) });
  await assert.rejects(postVideo('https://fixture.invalid', session, { ...job, accountId: 4 }, new Operation(() => true)), /POST_MANUAL/);
  assert.equal(clicks, previousClicks, 'stale identity in original tab cannot authorize another upload account');
});
test('at most 2 uploads at once per proxy; the third waits (and says so) until one ends', async () => {
  const op = new Operation(() => true);
  assert.equal(UPLOADS_PER_PROXY, 2);
  let waited = 0;
  const a = await uploadSlot('http://proxy-a:1', op, () => waited++);
  const b = await uploadSlot('http://proxy-a:1', op, () => waited++);
  const other = await uploadSlot('http://proxy-b:1', op, () => waited++); // another proxy is not held up
  assert.equal(waited, 0);
  let third = null;
  const pending = uploadSlot('http://proxy-a:1', op, () => waited++).then(r => { third = r; });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(third, null, 'third upload on the same proxy waits'); assert.equal(waited, 1);
  a(); a(); // releasing twice frees only one slot
  await pending;
  assert.equal(typeof third, 'function');
  b(); third(); other();
});
test('clearing the draft never fails a post and only runs on TikTok itself', async () => {
  let ran = 0;
  const page = (url, evaluate) => ({ url: () => url, waitForURL: async () => { throw new Error('still on the form'); }, evaluate: async () => { ran++; return evaluate(); } });
  const studio = 'https://www.tiktok.com/tiktokstudio/content';
  assert.equal(await clearDraft(page(studio, () => true)), true);
  assert.equal(await clearDraft(page(studio, () => { throw new Error('page closed'); })), false);
  assert.equal(ran, 2);
  assert.equal(await clearDraft(page('https://www.tiktok.com.fixture.invalid/tiktokstudio/content', () => true)), false);
  assert.equal(await clearDraft(page('about:blank', () => true)), false);
  assert.equal(ran, 2, 'nothing is run on another site');
});
