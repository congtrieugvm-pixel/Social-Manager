// Real Camoufox, a temporary profile and a stand-in for www.tiktok.com (every request is answered
// locally): clearDraft removes TikTok Studio's draft database — and its video on disk — and nothing else.
import { Camoufox } from 'camoufox';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';
import { BROWSER_BUILD } from '../dist/browser.js';
import { clearDraft, DRAFT_DB } from '../dist/posting.js';
const MB = 1024 * 1024, VIDEO = 30 * MB;
const temp = await mkdtemp(join(tmpdir(), 'sm-draft-smoke-'));
const size = async dir => {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) if (e.isFile()) n += await stat(join(e.parentPath, e.name)).then(s => s.size, () => 0);
  return n;
};
const storage = join(temp, 'storage', 'default');
// A database holding one video-sized blob; its connection stays open, as TikTok's does.
const fill = (page, name, bytes, polite) => page.evaluate(({ name, bytes, polite }) => new Promise((done, fail) => {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('resource');
  open.onerror = () => fail(open.error);
  open.onsuccess = () => {
    const db = open.result;
    if (polite) db.onversionchange = () => db.close(); // what localForage (TikTok's library) does
    const tx = db.transaction('resource', 'readwrite');
    const data = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(i + 65536, bytes)));
    tx.objectStore('resource').put(new Blob([data]), 'video');
    tx.oncomplete = () => done(null); tx.onerror = () => fail(tx.error);
  };
}), { name, bytes, polite });
const names = page => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
let context;
try {
  context = await Camoufox({ headless: true, browser: BROWSER_BUILD, persistent_context: true, user_data_dir: temp });
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Fixture</title>' }));
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto('https://www.tiktok.com/tiktokstudio/upload');
  await context.addCookies([{ name: 'sessionid', value: 'fixture', url: 'https://www.tiktok.com', expires: Math.floor(Date.now() / 1000) + 3600 }]);
  await page.evaluate(() => localStorage.setItem('fixture', 'kept'));
  await fill(page, 'other-db', MB, true);
  await fill(page, DRAFT_DB, VIDEO, true);
  assert.ok(await size(storage) > VIDEO, 'the draft is on disk');

  // The page keeps its connection but gives it up when asked: removed at once.
  assert.equal(await clearDraft(page, 200), true);
  assert.deepEqual(await names(page), ['other-db']);
  for (let i = 0; i < 40 && await size(storage) > VIDEO / 2; i++) await new Promise(r => setTimeout(r, 250));
  assert.ok(await size(storage) < VIDEO / 2, 'the video left the disk');
  assert.equal(await page.evaluate(() => localStorage.getItem('fixture')), 'kept');
  assert.equal((await context.cookies('https://www.tiktok.com')).find(c => c.name === 'sessionid')?.value, 'fixture');

  // No draft at all: still fine.
  assert.equal(await clearDraft(page, 200), true);

  // A page that refuses to let go: reported as not removed, in time; the next post removes it.
  await fill(page, DRAFT_DB, MB, false);
  const started = Date.now();
  assert.equal(await clearDraft(page, 200, 1500), false);
  assert.ok(Date.now() - started < 6000, 'does not hold up the next video');
  await page.goto('https://www.tiktok.com/tiktokstudio/content');
  assert.equal(await clearDraft(page, 200), true);
  assert.deepEqual(await names(page), ['other-db']);
  console.log('PASS real Camoufox: draft database and its video removed; sign-in, localStorage and other databases kept; a held draft never blocks.');
} finally {
  if (context) await context.close();
  const resolved = resolve(temp);
  if (!resolved.startsWith(resolve(tmpdir()) + sep) || !resolved.includes('sm-draft-smoke-')) throw new Error('Unsafe cleanup path');
  await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
