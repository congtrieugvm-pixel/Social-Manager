const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const SQLite = require('better-sqlite3');
const { drizzle } = require('drizzle-orm/better-sqlite3');
const root = path.resolve(__dirname, '..');
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
class AuthError extends Error { constructor(message, status) { super(message); this.status = status; } }
let db;
const cache = new Map();
function load(relative) {
  const filename = path.resolve(root, relative);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} }; cache.set(filename, module);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const req = name => {
    if (name === './db' || name === '@/lib/db') return { db };
    if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`);
    if (name === './auth') return load('src/lib/auth.ts');
    if (name.startsWith('.')) return load(path.relative(root, path.resolve(path.dirname(filename), /\.js$/.test(name) ? name : name + '.ts')));
    return require(name);
  };
  new Function('require', 'module', 'exports', compiled)(req, module, module.exports);
  return module.exports;
}
let sqlLog = null; // set to [] to record the SQL a step runs
const sqlite = new SQLite(':memory:', { verbose: (q) => { if (sqlLog) sqlLog.push(q); } });
const migrationDir = path.join(root, 'drizzle/migrations');
for (const f of fs.readdirSync(migrationDir).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(fs.readFileSync(path.join(migrationDir, f), 'utf8'));
const schema = load('src/lib/db/schema.ts'); db = drizzle(sqlite, { schema });
const s = load('src/lib/browser-service.ts');
const crypt = load('src/lib/crypto.ts');
let passed = 0;
async function test(name, fn) { await fn(); console.log('PASS', name); passed++; }
const row = table => sqlite.prepare(`SELECT * FROM ${table}`).all();
const req = token => new Request('https://test.invalid', { headers: { Authorization: `Bearer ${token}` } });
(async () => {
  sqlite.exec("INSERT INTO app_users(id,username,password_hash) VALUES (1,'one','x'),(2,'two','x'); INSERT INTO groups(id,owner_user_id,name) VALUES(1,1,'g1'),(2,2,'g2'); INSERT INTO accounts(id,owner_user_id,username,group_id) VALUES(1,1,'alice',1),(2,2,'bob',2),(3,1,'charlie',1)");
  await test('pairing is one-use; device authentication scoped', async () => {
    const pair = await s.createPairing(1);
    global.device = await s.enroll({ code: pair.code, name: 'test', version: '1.0.0' });
    await assert.rejects(s.enroll({ code: pair.code, name: 'again', version: '1' }));
    global.auth = await s.authenticateDevice(req(device.token));
    assert.equal(auth.ownerUserId, 1);
    assert.equal(row('browser_devices')[0].token_hash.includes(device.token), false);
    const expired = await s.createPairing(1); sqlite.exec('UPDATE browser_pairings SET expires_at=0');
    await assert.rejects(s.enroll({ code: expired.code, name: 'expired', version: '1' }));
  });
  await test('proxy precedence, masking, password retention, owner isolation', async () => {
    await s.saveProxy(1, { name: 'test proxy', server: 'http://127.0.0.1:9000', password: 'test-secret' });
    const id = row('browser_proxies')[0].id;
    await s.assign(1, { groupId: 1, proxyId: id });
    assert.equal((await s.effective(1, 1)).source, 'Nhóm');
    await s.assign(1, { ids: [1], mode: 'direct' });
    assert.equal((await s.effective(1, 1)).proxy, null);
    await s.assign(1, { ids: [1], mode: 'custom', proxyId: id });
    assert.equal((await s.effective(1, 1)).source, 'Riêng');
    const before = row('browser_proxies')[0].enc_password;
    await s.saveProxy(1, { id, name: 'renamed', server: 'http://127.0.0.1:9000', password: '' });
    assert.equal(row('browser_proxies')[0].enc_password, before);
    assert.equal(await crypt.decrypt(before), 'test-secret');
    const snapshot = await s.dashboard(1, '', []);
    assert.equal(JSON.stringify(snapshot).includes('test-secret'), false);
    assert.equal(snapshot.proxies[0].encPassword, undefined);
    await assert.rejects(s.assign(2, { ids: [2], mode: 'custom', proxyId: id }));
    await assert.rejects(s.assign(1, { ids: [2], mode: 'direct' }));
    await assert.rejects(s.deleteProxy(1, id));
    await assert.rejects(s.saveProxy(1, { name: 'bad', server: 'socks5://localhost:9000', username: 'u' }));
  });
  await test('offline rejection; duplicate open creates one job; secrets only at claim', async () => {
    await assert.rejects(s.queue(1, { deviceId: 'missing', kind: 'open', ids: [1] }));
    assert.equal((await s.queue(1, { deviceId: device.deviceId, kind: 'open', ids: [1] })).results[0].ok, true);
    await s.queue(1, { deviceId: device.deviceId, kind: 'open', ids: [1] });
    assert.equal(row('browser_jobs').length, 1);
    assert.equal(JSON.stringify(row('browser_jobs')).includes('test-secret'), false);
    const next = await s.sync(auth, { runId: 'run1', capacity: 3 });
    global.job = await s.claim(auth, next.job.id);
    assert.equal(job.proxy.password, 'test-secret');
    assert.ok(job.profileId);
    const retry = await s.sync(auth, { runId: 'run1', capacity: 3 });
    assert.equal(retry.job.id, job.id, 'lost claim response is redelivered');
    assert.equal((await s.claim(auth, retry.job.id)).profileId, job.profileId);
    const acknowledged = await s.sync(auth, { runId: 'run1', capacity: 2, knownJobs: [job.id] });
    assert.equal(acknowledged.job, null); assert.deepEqual(acknowledged.allowed, [job.profileId]);
  });
  await test('changed proxy blocks queued credentials; close and status roundtrip', async () => {
    const p = row('browser_proxies')[0];
    await s.queue(1, { deviceId: device.deviceId, kind: 'open', ids: [3] });
    await s.saveProxy(1, { id: p.id, name: p.name, server: p.server });
    const next = await s.sync(auth, { runId: 'run1', capacity: 2, knownJobs: [job.id] });
    // A sync runs every few seconds per machine: it must never read a whole table (D1 read quota).
    sqlLog = []; await s.sync(auth, { runId: 'run1', capacity: 2, knownJobs: [job.id] }); const ran = sqlLog; sqlLog = null;
    assert.ok(ran.length > 3);
    for (const q of ran.filter((x) => /^(select|update|delete)/i.test(x)))
      for (const step of sqlite.prepare('EXPLAIN QUERY PLAN ' + q).all()) assert.doesNotMatch(step.detail, /^SCAN (browser_|accounts)/, q);
    await assert.rejects(s.claim(auth, next.job.id));
    await s.queue(1, { deviceId: device.deviceId, kind: 'close', ids: [1] });
    const close = await s.sync(auth, { runId: 'run1', capacity: 0, knownJobs: [job.id] });
    const cmd = await s.claim(auth, close.job.id); assert.equal(cmd.kind, 'close'); assert.equal(cmd.password, null);
    await s.sync(auth, { runId: 'run1', capacity: 0, reports: [{ jobId: job.id, profileId: job.profileId, status: 'closed' }, { jobId: cmd.id, done: true }] });
    assert.equal(row('browser_profiles')[0].status, 'closed');
  });
  await test('transfer revokes source profile and resets proxy; recipient cannot reuse generation', async () => {
    await s.queue(1, { deviceId: device.deviceId, kind: 'open', ids: [1] });
    const next = await s.sync(auth, { runId: 'run1', capacity: 3 });
    const open = await s.claim(auth, next.job.id);
    sqlite.exec('UPDATE accounts SET owner_user_id=2,group_id=2 WHERE id=1');
    assert.equal(row('accounts').find(a => a.id === 1).browser_proxy_id, null);
    assert.equal(row('browser_profiles')[0].status, 'revoked');
    const revoked = await s.sync(auth, { runId: 'run1', capacity: 0 }); assert.deepEqual(revoked.allowed, []);
    await assert.rejects(s.claim(auth, open.id));
  });
  await test('revoked device cannot authenticate', async () => {
    await s.revokeDevice(1, device.deviceId);
    await assert.rejects(s.authenticateDevice(req(device.token)));
  });
  await test('expired delivery releases queue and restart preserves relocation', async () => {
    const pair = await s.createPairing(1); const d = await s.enroll({ code: pair.code, name: 'recovery', version: '1' });
    let a = await s.authenticateDevice(req(d.token));
    await s.assign(1, { ids: [3], mode: 'direct' });
    await s.queue(1, { deviceId: d.deviceId, kind: 'open', ids: [3] });
    const next = await s.sync(a, { runId: 'old', capacity: 3 });
    const j = await s.claim(a, next.job.id);
    sqlite.prepare('UPDATE browser_jobs SET expires_at=0 WHERE id=?').run(j.id);
    await assert.rejects(s.claim(a, j.id));
    assert.equal(row('browser_jobs').find(r => r.id === j.id).state, 'error');
    sqlite.prepare("UPDATE browser_profiles SET status='closed' WHERE account_id=3").run();
    await s.relocate(1, { accountId: 3, confirmStopped: true });
    a = await s.authenticateDevice(req(d.token));
    await s.sync(a, { runId: 'new', capacity: 0 });
    assert.equal(row('browser_profiles').find(p => p.account_id === 3).status, 'revoked');
  });
  await test('proxy credential whitespace preserved', async () => {
    await s.saveProxy(1, { name: 'spaces', server: 'http://localhost:9999', password: ' secret ' });
    assert.equal(await crypt.decrypt(row('browser_proxies').find(p => p.name === 'spaces').enc_password), ' secret ');
  });
  await test('website password pairs devices under correct owner; failed login creates nothing', async () => {
    const auth = load('src/lib/auth.ts');
    const password = ' synthetic-password ';
    sqlite.prepare('UPDATE app_users SET password_hash=? WHERE id=1').run(await auth.hashPassword(password));
    const before = row('browser_devices').length;
    for (const body of [{ username: 'one', password: 'wrong' }, { username: 'missing', password }]) {
      await assert.rejects(s.loginDevice({ ...body, name: 'fixture', version: '1.0.1' }, 'test-ip'), e => e.status === 401);
    }
    assert.equal(row('browser_devices').length, before);
    const enrolled = await s.loginDevice({ username: 'one', password, name: 'password fixture', version: '1.0.1' }, 'test-ip');
    assert.equal(enrolled.ownerId, 1);
    const repeated = await s.loginDevice({ username: 'one', password, name: 'password fixture', version: '1.0.1', deviceToken: enrolled.token }, 'test-ip');
    assert.equal(repeated.deviceId, enrolled.deviceId);
    assert.equal(row('browser_devices').length, before + 1);
    assert.equal((await s.authenticateDevice(req(enrolled.token))).ownerUserId, 1);
    assert.equal(JSON.stringify(row('browser_devices')).includes(password), false);
    sqlite.exec('UPDATE app_users SET is_active=0 WHERE id=1');
    await assert.rejects(s.loginDevice({ username: 'one', password, name: 'disabled', version: '1' }, 'test-ip'), e => e.status === 401);
    sqlite.exec('UPDATE app_users SET is_active=1 WHERE id=1');
    sqlite.exec('UPDATE browser_login_attempts SET attempts=20');
    await assert.rejects(s.loginDevice({ username: 'one', password, name: 'limited', version: '1' }, 'test-ip'), e => e.status === 429);
  });
  await test('login captures mailbox OAuth token and enabled-2FA key -> stored encrypted on the account', async () => {
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'mail fixture', version: '1.0.9' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'mail-run', version: '1.0.9', capacity: 1 });
    device = await s.authenticateDevice(req(enrolled.token));
    await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [3] });
    let sync = await s.sync(device, { runId: 'mail-run', capacity: 1 });
    const job = await s.claim(device, sync.job.id);
    // Agent reports captured secrets while the job runs.
    await s.sync(device, { runId: 'mail-run', capacity: 1, knownJobs: [job.id], reports: [
      { jobId: job.id, mail: { refreshToken: 'REFRESH-XYZ', clientId: '9e5f94bc-e8a4-4e73-b8be-63364c29d753' } },
      { jobId: job.id, twofaSecret: 'JBSWY3DPEHPK3PXP JBSWY3DPEHPK3PXP' },
    ] });
    const acc = row('accounts').find(a => a.id === 3);
    assert.ok(acc.enc_mail_token && acc.enc_mail_token.includes(':'), 'mail token encrypted');
    assert.equal(acc.mail_client_id, '9e5f94bc-e8a4-4e73-b8be-63364c29d753');
    assert.ok(acc.enc_2fa && acc.enc_2fa.includes(':'), '2fa secret encrypted');
    assert.equal(JSON.stringify(row('browser_jobs')).includes('REFRESH-XYZ'), false, 'secret never stored in the job row');
    // A junk 2FA secret is rejected.
    await s.sync(device, { runId: 'mail-run', capacity: 1, knownJobs: [job.id], reports: [{ jobId: job.id, twofaSecret: 'not a key!!' }] });
    assert.equal(row('accounts').find(a => a.id === 3).enc_2fa, acc.enc_2fa, 'invalid 2fa key ignored');
  });
  await test('hide posts: opens the profile itself or reuses an open window; progress and outcome recorded', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (10,1,'dave',NULL),(11,1,'erin',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'hide fixture', version: '1.0.3' });
    let device = await s.authenticateDevice(req(enrolled.token));
    const old = await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [10] }).catch(e => e);
    assert.equal(old.status, 409, 'agents older than 1.0.4 cannot run hide');
    await s.sync(device, { runId: 'hide-run', version: '1.0.4', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    assert.equal(device.version, '1.0.4');

    // 1) No window yet: the hide job opens the profile (credentials only at claim) and owns it.
    assert.equal((await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [10] })).results[0].ok, true);
    assert.equal((await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [10] })).results[0].ok, false, 'one active hide per account');
    let sync = await s.sync(device, { runId: 'hide-run', capacity: 0 });
    assert.equal(sync.job, null, 'a hide that must open a window waits for a free window');
    sync = await s.sync(device, { runId: 'hide-run', capacity: 1 });
    assert.equal(sync.job.kind, 'hide');
    const first = await s.claim(device, sync.job.id);
    assert.equal(first.reuse, false); assert.ok(first.profileId);
    assert.equal(row('browser_profiles').find(p => p.account_id === 10).job_id, first.id);
    sync = await s.sync(device, { runId: 'hide-run', capacity: 0, knownJobs: [first.id], reports: [
      { jobId: first.id, profileId: first.profileId, status: 'logged_in' },
      { jobId: first.id, hide: { changed: 4, skipped: 1, scanned: 5, message: 'Đang xử lý', caption: 'not stored' } },
    ] });
    assert.deepEqual(sync.allowed, [first.profileId], 'the window stays allowed while hiding');
    const progress = JSON.parse(row('browser_jobs').find(j => j.id === first.id).result);
    assert.equal(progress.changed, 4); assert.equal('caption' in progress, false);
    sync = await s.sync(device, { runId: 'hide-run', capacity: 0, knownJobs: [first.id], reports: [{ jobId: first.id, done: true, hide: { changed: 9, skipped: 1, scanned: 10, message: 'Hoàn tất', status: 'completed' } }] });
    assert.equal(row('browser_jobs').find(j => j.id === first.id).state, 'done');
    assert.equal(row('browser_profiles').find(p => p.account_id === 10).status, 'closed', 'its own window is released when done');
    assert.deepEqual(sync.allowed, []);

    // 2) A window already open on this device: hide reuses it, gets no credentials, leaves it open.
    await s.queue(1, { deviceId: device.id, kind: 'open', ids: [11] });
    sync = await s.sync(device, { runId: 'hide-run', capacity: 3 });
    const opened = await s.claim(device, sync.job.id);
    await s.sync(device, { runId: 'hide-run', capacity: 3, knownJobs: [opened.id], reports: [{ jobId: opened.id, profileId: opened.profileId, status: 'logged_in' }] });
    await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [11] });
    sync = await s.sync(device, { runId: 'hide-run', capacity: 2, knownJobs: [opened.id] });
    const second = await s.claim(device, sync.job.id);
    assert.equal(second.reuse, true); assert.equal(second.password, null); assert.equal(second.proxy, null);
    assert.equal(row('browser_profiles').find(p => p.account_id === 11).job_id, opened.id, 'the open job keeps the window');
    sync = await s.sync(device, { runId: 'hide-run', capacity: 2, knownJobs: [opened.id, second.id], reports: [{ jobId: second.id, done: true, error: 'HIDE_FAILED', hide: { changed: 2, skipped: 0, scanned: 2, message: 'Còn bài', status: 'error' } }] });
    const failed = row('browser_jobs').find(j => j.id === second.id);
    assert.equal(failed.state, 'error'); assert.equal(failed.error, 'HIDE_FAILED');
    assert.equal(row('browser_profiles').find(p => p.account_id === 11).status, 'logged_in');
    assert.deepEqual(sync.allowed, [opened.profileId]);

    // 2b) The window's `open` fails on its proxy while a hide waits for it: the hide shows that reason.
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username) VALUES (12,1,'fay')");
    await s.queue(1, { deviceId: device.id, kind: 'open', ids: [12] });
    sync = await s.sync(device, { runId: 'hide-run', capacity: 2, knownJobs: [opened.id] });
    const broken = await s.claim(device, sync.job.id);
    await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [12] });
    sync = await s.sync(device, { runId: 'hide-run', capacity: 2, knownJobs: [opened.id, broken.id] });
    const waiting = await s.claim(device, sync.job.id);
    assert.equal(waiting.reuse, true);
    await s.sync(device, { runId: 'hide-run', capacity: 2, knownJobs: [opened.id, broken.id, waiting.id], reports: [
      { jobId: broken.id, profileId: broken.profileId, status: 'error', done: true, error: 'PROXY_AUTH' },
      { jobId: waiting.id, profileId: waiting.profileId, status: 'error', done: true, error: 'HIDE_MANUAL' },
    ] });
    assert.equal(row('browser_jobs').find(j => j.id === broken.id).error, 'PROXY_AUTH');
    assert.equal(row('browser_jobs').find(j => j.id === waiting.id).error, 'PROXY_AUTH');

    // 3) Another user can never queue hide on this account.
    const foreign = await s.queue(2, { deviceId: device.id, kind: 'hide', ids: [10] }).catch(e => e);
    assert.ok(foreign.status === 409 || foreign.results?.[0]?.ok === false);
  });
  await test('parallel: one sync hands out several jobs, bounded by the window limit set on the website', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (20,1,'p1',NULL),(21,1,'p2',NULL),(22,1,'p3',NULL),(23,1,'p4',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'parallel fixture', version: '1.0.6' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'par', version: '1.0.6', capacity: 0, slots: 0 });
    await assert.rejects(s.deviceSettings(2, { id: device.id, maxWindows: 5 }), e => e.status === 404, 'only the owner sets the limit');
    await assert.rejects(s.deviceSettings(1, { id: device.id, maxWindows: 11 }), e => e.status === 400);
    await s.deviceSettings(1, { id: device.id, maxWindows: 2 });
    device = await s.authenticateDevice(req(enrolled.token));
    assert.equal((await s.queue(1, { deviceId: device.id, kind: 'open', ids: [20, 21, 22, 23] })).results.every(r => r.ok), true);
    // The agent asks for more than allowed: the server caps at the device's limit (2).
    let sync = await s.sync(device, { runId: 'par', capacity: 9, slots: 9 });
    assert.equal(sync.maxWindows, 2); assert.equal(sync.jobs.length, 2); assert.equal(sync.job.id, sync.jobs[0].id);
    const known = sync.jobs.map(j => j.id);
    sync = await s.sync(device, { runId: 'par', capacity: 0, slots: 2, knownJobs: known });
    assert.equal(sync.jobs.length, 0, 'no free window: the rest wait in the queue');
    // Close jobs never wait for a slot.
    for (const j of known) await s.claim(device, j);
    await s.queue(1, { deviceId: device.id, kind: 'close', ids: [20] });
    sync = await s.sync(device, { runId: 'par', capacity: 0, slots: 0, knownJobs: known });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['close']);
    // Old agents (no `slots`) still get one job per sync.
    await s.deviceSettings(1, { id: device.id, maxWindows: 5 });
    device = await s.authenticateDevice(req(enrolled.token));
    sync = await s.sync(device, { runId: 'par', capacity: 3, knownJobs: [...known, sync.jobs[0].id] });
    assert.equal(sync.jobs.length, 1);
  });
  await test('chọn file: list from the machine in parts, exact files per account, old agents refused', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username) VALUES (960,1,'f1'),(961,1,'f2'),(962,1,'f3')");
    const enrolled = await s.enroll({ code: (await s.createPairing(1)).code, name: 'files fixture', version: '1.0.36' });
    const upd = async v => { await s.sync(await s.authenticateDevice(req(enrolled.token)), { runId: 'f', version: v, capacity: 0, slots: 0 }); return s.authenticateDevice(req(enrolled.token)); };
    let device = await upd('1.0.36');
    const sc = (await s.saveScenario(1, { name: 'Chọn file', folder: 'D:\\Pick', timeMode: 'now', perAccount: 3 })).id;
    const send = (files, ids, extra = {}) => s.queue(1, { deviceId: device.id, kind: 'post', ids, scenarioId: sc, files, ...extra });
    await assert.rejects(s.requestFolderFiles(1, { deviceId: device.id, scenarioId: sc }), e => e.status === 409 && /1\.0\.37/.test(e.message));
    await assert.rejects(send({ 960: ['a.mp4'] }, [960]), e => e.status === 409 && /1\.0\.37/.test(e.message));
    device = await upd('1.0.37');
    const { jobId } = await s.requestFolderFiles(1, { deviceId: device.id, scenarioId: sc });
    await assert.rejects(s.requestFolderFiles(2, { deviceId: device.id, scenarioId: sc }));
    await assert.rejects(s.folderFiles(2, jobId), e => e.status === 404);
    const handed = await s.sync(device, { runId: 'f', capacity: 0, slots: 1 });
    assert.deepEqual(handed.jobs.map(j => j.kind), ['list_files'], 'needs no window');
    const claimed = await s.claim(device, jobId);
    assert.equal(claimed.folder, 'D:\\Pick'); assert.equal(claimed.shared, true); assert.equal(claimed.profileId, undefined);
    const report = r => s.sync(device, { runId: 'f', capacity: 0, slots: 0, knownJobs: [jobId], reports: [{ jobId, total: 3, used: 2, ...r }] });
    const first = { files: [{ name: 'a.mp4', size: 5 }, { name: '..\\x.mp4', size: 5 }, { name: 'Tập 2.mp4', size: 6 }], part: 0 };
    await report(first); await report(first); // sent again after a lost answer
    const partial = await s.folderFiles(1, jobId); // shown while the rest is on its way
    assert.equal(partial.state, 'running'); assert.deepEqual(partial.files.map(f => f.name), ['a.mp4', 'Tập 2.mp4']);
    await report({ files: [{ name: 'c.mov', size: 7 }], part: 1, done: true });
    const list = await s.folderFiles(1, jobId);
    assert.equal(list.state, 'done'); assert.deepEqual(list.files.map(f => f.name), ['a.mp4', 'Tập 2.mp4', 'c.mov']); assert.equal(list.used, 2);
    assert.equal((await s.dashboard(1, '', [])).jobs.some(j => j.kind === 'list_files'), false);

    for (const bad of [{ 960: [] }, { 960: ['..\\a.mp4'] }, { 960: ['a.txt'] }, { 960: ['a.mp4', 'A.mp4'] }, {}]) await assert.rejects(send(bad, [960]), e => e.status === 400);
    await assert.rejects(send({ 960: ['a.mp4'], 961: ['a.mp4'] }, [960, 961]), e => e.status === 400);
    assert.equal((await send({ 960: ['c.mov', 'a.mp4'], 961: ['Tập 2.mp4'] }, [960, 961])).results.every(r => r.ok), true);
    const again = await send({ 962: ['a.mp4'] }, [962]);
    assert.match(again.results[0].error, /đang chờ đăng/);
    const posts = Object.fromEntries(row('browser_jobs').filter(j => j.kind === 'post' && [960, 961, 962].includes(j.account_id)).map(j => [j.account_id, j]));
    assert.deepEqual(Object.keys(posts), ['960', '961']);
    assert.deepEqual(JSON.parse(posts[960].payload).files, ['c.mov', 'a.mp4']);
    assert.deepEqual(JSON.parse(posts[960].payload).scheduleAts, [null, null], 'one post per file, not perAccount');
    // The agent gets exactly the files of the account it posts for.
    sqlite.exec("UPDATE browser_jobs SET state='claimed' WHERE kind='post' AND account_id IN (960,961)");
    assert.deepEqual((await s.claim(device, posts[961].id)).files, ['Tập 2.mp4']);
    device = await upd('1.0.36');
    await assert.rejects(s.claim(device, posts[960].id), e => e.status === 409, 'an older agent never gets it');
    // Without files the scenario still splits its folder as before.
    await s.queue(1, { deviceId: device.id, kind: 'post', ids: [962], scenarioId: sc });
    const auto = JSON.parse(row('browser_jobs').find(j => j.kind === 'post' && j.account_id === 962).payload);
    assert.equal(auto.files, undefined); assert.equal(auto.scheduleAts.length, 3);
    // Picking helpers of the dialog.
    const h = load('src/lib/folder-files.ts');
    let picks = h.togglePick({}, 960, 'b'); assert.deepEqual(h.togglePick(picks, 961, 'b'), picks, 'taken by another account');
    picks = h.autoFill(picks, [960, 961], ['a', 'b', 'c', 'd'].map(name => ({ name, size: 1 })), 2);
    assert.deepEqual(picks, { 960: ['b', 'a'], 961: ['c', 'd'] });
    const many = Array.from({ length: 45 }, (_, i) => i + 1), long = Object.fromEntries(many.map(i => [i, ['ế'.repeat(200) + i + '.mp4']]));
    const chunks = h.chunkByFiles(many, long); assert.deepEqual(chunks.flat(), many); assert.ok(chunks.length > 3);
    assert.deepEqual(h.chunkByFiles(many, {}).map(c => c.length), [20, 20, 5]);
    sqlite.exec("DELETE FROM browser_jobs WHERE account_id IN (960,961,962) OR kind='list_files'; DELETE FROM post_scenarios");
  });
  await test('posting scenario: shared folder, window kept open and reused, queued posts, room made, saved login', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (30,1,'s1',NULL),(31,1,'s2',NULL),(32,1,'s3',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'posting fixture', version: '1.0.16' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'post-run', version: '1.0.16', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));

    // Scenarios: validated, and private to their owner.
    await assert.rejects(s.saveScenario(1, { name: 'x', folder: 'Videos', timeMode: 'now', perAccount: 1 }), e => e.status === 400, 'Windows path required');
    await assert.rejects(s.saveScenario(1, { name: 'x', folder: 'D:\\V', timeMode: 'window', perAccount: 1, startMin: 600, endMin: 600 }), e => e.status === 400);
    await assert.rejects(s.saveScenario(1, { name: 'x', folder: 'D:\\V', timeMode: 'now', perAccount: 11 }), e => e.status === 400);
    const now = (await s.saveScenario(1, { name: 'Đăng ngay', folder: 'D:\\Shared', caption: 'Hi', timeMode: 'now', perAccount: 2, deleteAfter: true })).id;
    const timed = (await s.saveScenario(1, { name: 'Tối', folder: 'D:\\Shared', timeMode: 'time', perAccount: 2, atMin: 20 * 60 })).id;
    assert.deepEqual((await s.listScenarios(1)).scenarios.map(x => x.name).sort(), ['Tối', 'Đăng ngay'].sort());
    assert.equal((await s.listScenarios(2)).scenarios.length, 0);
    await assert.rejects(s.saveScenario(2, { id: now, name: 'steal', folder: 'D:\\X', timeMode: 'now', perAccount: 1 }), e => e.status === 404);

    // An agent without self-opening posts is told to update.
    await assert.rejects(s.queue(1, { deviceId: device.id, kind: 'post', ids: [30], scenarioId: now }), e => e.status === 409 && /1\.0\.21/.test(e.message));
    await s.sync(device, { runId: 'post-run', version: '1.0.21', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    await assert.rejects(s.queue(2, { deviceId: device.id, kind: 'post', ids: [30], scenarioId: now }), e => e.status === 404 || e.status === 409);

    // No window open, no folder per account: just accounts + scenario. Each account gets an auto
    // `open` (it owns the window, which stays after posting) and then the post.
    const queued = await s.queue(1, { deviceId: device.id, kind: 'post', ids: [30, 31], scenarioId: now });
    assert.equal(queued.results.every(r => r.ok), true);
    const waitingKinds = id => row('browser_jobs').filter(j => j.account_id === id && ['queued', 'claimed', 'running'].includes(j.state)).map(j => j.kind).sort();
    assert.deepEqual(waitingKinds(30), ['open', 'post']);
    // Posting again while it is posting is not refused: it queues behind, in the same window.
    assert.equal((await s.queue(1, { deviceId: device.id, kind: 'post', ids: [30], scenarioId: now })).results[0].ok, true);
    assert.deepEqual(waitingKinds(30), ['open', 'post', 'post'], 'no second window for the same account');
    let sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6 });
    assert.equal(sync.jobs.length, 0, 'opening the windows waits for free slots');
    sync = await s.sync(device, { runId: 'post-run', capacity: 2, slots: 6 });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['open', 'open'], 'the windows open first');
    const opens = [];
    for (const j of sync.jobs) opens.push(await s.claim(device, j.id));
    const oa = opens.find(o => o.accountId === 30), ob = opens.find(o => o.accountId === 31);
    const known = [oa.id, ob.id];
    // Next round: each account's first post, inside the window its `open` owns (no credentials).
    // Signing in stamps the saved login; a failed login clears it.
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known, reports: [
      { jobId: oa.id, profileId: oa.profileId, status: 'logged_in' },
      { jobId: ob.id, profileId: ob.profileId, status: 'unverified' }, { jobId: ob.id, login: 'rejected' },
    ] });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['post', 'post']);
    const posts = [];
    for (const j of sync.jobs) posts.push(await s.claim(device, j.id));
    const a = posts.find(p => p.accountId === 30), b = posts.find(p => p.accountId === 31);
    known.push(a.id, b.id);
    assert.equal(a.reuse, true); assert.equal(a.password, null); assert.equal(a.proxy, null);
    assert.equal(a.folder, 'D:\\Shared'); assert.equal(a.shared, true); assert.equal(a.deleteAfter, true);
    assert.deepEqual(a.scheduleAts, [null, null], 'post now: two videos per account');
    const prof = id => row('browser_profiles').find(p => p.account_id === id);
    assert.ok(prof(30).logged_in_at > 0); assert.equal(prof(31).logged_in_at, null);
    const state = await s.browserState(1);
    assert.ok(state.profiles.find(p => p.accountId === 30).loggedInAt > 0, 'the accounts tab sees the saved login');
    // Account 30's second post waits while its first one runs.
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    assert.equal(sync.jobs.length, 0, 'one piece of work per account at a time');
    // Live progress is kept for the web; junk steps are ignored.
    await s.sync(device, { runId: 'post-run', capacity: 0, knownJobs: known, reports: [{ jobId: a.id, post: { posted: 0, total: 2, video: 1, step: 'upload', upload: 35.4, caption: 'x' } }] });
    assert.deepEqual(JSON.parse(row('browser_jobs').find(j => j.id === a.id).result), { posted: 0, total: 2, video: 1, step: 'upload', upload: 35 });
    await s.sync(device, { runId: 'post-run', capacity: 0, knownJobs: known, reports: [{ jobId: a.id, post: { posted: 0, total: 2, step: '<script>' } }] });
    assert.equal(JSON.parse(row('browser_jobs').find(j => j.id === a.id).result).step, 'upload');
    // Done: result kept, and the window STAYS open (its `open` owns it).
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known, reports: [{ jobId: a.id, done: true, post: { posted: 2, total: 2, caption: 'x' } }] });
    const doneJob = row('browser_jobs').find(j => j.id === a.id);
    assert.equal(doneJob.state, 'done'); assert.deepEqual(JSON.parse(doneJob.result), { posted: 2, total: 2 });
    assert.equal(prof(30).status, 'logged_in', 'posting does not close the window'); assert.ok(sync.allowed.includes(oa.profileId));
    // …and account 30's queued post continues in that same window.
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    const next = await s.claim(device, sync.jobs.find(j => j.kind === 'post').id);
    assert.equal(next.accountId, 30); assert.equal(next.reuse, true);
    known.push(next.id);
    await s.sync(device, { runId: 'post-run', capacity: 0, knownJobs: known, reports: [{ jobId: next.id, done: true, post: { posted: 2, total: 2 } }, { jobId: b.id, done: true, post: { posted: 2, total: 2 } }] });

    // All slots in use and another account waits: the longest-open IDLE auto window is closed for it
    // (exactly one window for the account's open + post). A fixed time of day: the next one.
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    await s.queue(1, { deviceId: device.id, kind: 'post', ids: [32], scenarioId: timed, dayEpoch: Math.floor(midnight.getTime() / 1000) });
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    const closes = row('browser_jobs').filter(j => j.device_id === device.id && j.kind === 'close' && ['queued', 'claimed'].includes(j.state));
    assert.equal(closes.length, 1, 'one window freed for the waiting account');
    assert.ok([30, 31].includes(closes[0].account_id));
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['close'], 'closing never waits for a slot');
    assert.equal((await s.claim(device, sync.jobs[0].id)).auto, true, 'the agent is told it is only to make room (refused if the window works)');
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: [...known, sync.jobs[0].id] });
    assert.equal(row('browser_jobs').filter(j => j.device_id === device.id && j.kind === 'close').length, 1, 'no second close while one is on its way');
    sync = await s.sync(device, { runId: 'post-run', capacity: 1, slots: 6, knownJobs: known });
    const o32 = await s.claim(device, sync.jobs.find(j => j.kind === 'open').id);
    known.push(o32.id);
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    const t = await s.claim(device, sync.jobs.find(j => j.kind === 'post').id);
    known.push(t.id);
    assert.equal(t.scheduleAts.length, 2); assert.equal(t.scheduleAts[1] - t.scheduleAts[0], 600);
    assert.ok(t.scheduleAts[0] > Date.now() / 1000 + 290);
    assert.equal(new Date(t.scheduleAts[0] * 1000).getHours(), 20);

    // A window the user opened is never closed to make room, and a post reuses it.
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (33,1,'s4',NULL),(34,1,'s5',NULL)");
    await s.queue(1, { deviceId: device.id, kind: 'open', ids: [33] });
    sync = await s.sync(device, { runId: 'post-run', capacity: 3, slots: 6, knownJobs: known });
    const manual = await s.claim(device, sync.jobs.find(j => j.kind === 'open').id);
    known.push(manual.id);
    await s.sync(device, { runId: 'post-run', capacity: 3, knownJobs: known, reports: [{ jobId: manual.id, profileId: manual.profileId, status: 'logged_in' }] });
    await s.queue(1, { deviceId: device.id, kind: 'post', ids: [33], scenarioId: now });
    const autoBefore = row('browser_jobs').filter(j => j.account_id === 33 && j.kind === 'open').length;
    assert.equal(autoBefore, 1, 'a window already open: no extra auto open');
    sync = await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    const reused = await s.claim(device, sync.jobs.find(j => j.kind === 'post').id);
    assert.equal(reused.reuse, true); assert.equal(reused.password, null); assert.equal(reused.proxy, null);
    known.push(reused.id);
    await s.sync(device, { runId: 'post-run', capacity: 0, knownJobs: known, reports: [{ jobId: reused.id, done: true, post: { posted: 2, total: 2 } }, { jobId: t.id, done: true, post: { posted: 2, total: 2 } }] });
    await s.queue(1, { deviceId: device.id, kind: 'open', ids: [34] });
    await s.sync(device, { runId: 'post-run', capacity: 0, slots: 6, knownJobs: known });
    const closedFor = row('browser_jobs').filter(j => j.device_id === device.id && j.kind === 'close').map(j => j.account_id);
    assert.equal(closedFor.includes(33), false, 'the user-opened window is not closed for room');
  });
  await test('"Đóng khi xong": a finished task closes its window unless the account has more work', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (40,1,'c1',NULL),(41,1,'c2',NULL),(42,1,'c3',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'close fixture', version: '1.0.23' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'cwd', version: '1.0.23', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    const sc = (await s.saveScenario(1, { name: 'Đóng', folder: 'D:\\C', timeMode: 'now', perAccount: 1 })).id;
    assert.equal((await s.queue(1, { deviceId: device.id, kind: 'post', ids: [40, 41], scenarioId: sc, closeWhenDone: true })).results.every(r => r.ok), true);
    await s.queue(1, { deviceId: device.id, kind: 'post', ids: [41], scenarioId: sc, closeWhenDone: true }); // 41 has a second post waiting
    await s.queue(1, { deviceId: device.id, kind: 'post', ids: [42], scenarioId: sc }); // option off
    let sync = await s.sync(device, { runId: 'cwd', capacity: 3, slots: 6 });
    const opens = []; for (const j of sync.jobs) opens.push(await s.claim(device, j.id));
    const known = opens.map(o => o.id);
    sync = await s.sync(device, { runId: 'cwd', capacity: 0, slots: 6, knownJobs: known, reports: opens.map(o => ({ jobId: o.id, profileId: o.profileId, status: 'logged_in' })) });
    const posts = []; for (const j of sync.jobs) posts.push(await s.claim(device, j.id));
    known.push(...posts.map(p => p.id));
    const by = id => posts.find(p => p.accountId === id);
    assert.equal(by(40).closeWhenDone, true); assert.equal(by(42).closeWhenDone, undefined);
    sync = await s.sync(device, { runId: 'cwd', capacity: 0, slots: 6, knownJobs: known, reports: [40, 41, 42].map(id => ({ jobId: by(id).id, done: true, post: { posted: 1, total: 1 } })) });
    const closeFor = id => sync.jobs.filter(j => j.kind === 'close' && row('browser_jobs').find(r => r.id === j.id).account_id === id).length;
    assert.equal(closeFor(40), 1, 'account 40 is done → its window closes, in the same sync');
    assert.equal(closeFor(41), 0, 'account 41 still has a post waiting → window kept');
    assert.equal(closeFor(42), 0, 'option off → window kept');
    const c40 = await s.claim(device, sync.jobs.find(j => j.kind === 'close').id);
    assert.equal(c40.auto, true, 'the agent refuses it if something works in the window');
    known.push(c40.id);
    // 41's second post runs in the same window, then that window closes too.
    const second = await s.claim(device, sync.jobs.find(j => j.kind === 'post').id);
    assert.equal(second.accountId, 41); known.push(second.id);
    sync = await s.sync(device, { runId: 'cwd', capacity: 0, slots: 6, knownJobs: known, reports: [{ jobId: second.id, done: true, post: { posted: 1, total: 1 } }] });
    assert.equal(sync.jobs.filter(j => j.kind === 'close').length, 1);
    assert.equal(row('browser_jobs').find(r => r.id === sync.jobs[0].id).account_id, 41);
    // Ẩn bài carries the option too (its payload was empty before).
    await s.queue(1, { deviceId: device.id, kind: 'hide', ids: [42], closeWhenDone: true });
    assert.deepEqual(JSON.parse(row('browser_jobs').find(j => j.kind === 'hide' && j.account_id === 42).payload), { closeWhenDone: true });
  });
  await test('proxy groups: paste many at once, split evenly across the selected accounts', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (50,1,'px1',NULL),(51,1,'px2',NULL),(52,1,'px3',NULL),(53,1,'px4',NULL),(54,1,'px5',NULL),(55,2,'pxother',NULL)");
    const added = await s.saveProxy(1, { name: 'MX', groupName: '  Mexico ', server: '1.1.1.1:8000@u@p\n2.2.2.2:8000\n\n3.3.3.3:8000@u@p' });
    assert.equal(added.added, 3);
    const mx = row('browser_proxies').filter(p => p.group_name === 'Mexico');
    assert.deepEqual(mx.map(p => p.name).sort(), ['MX 1', 'MX 2', 'MX 3']);
    assert.ok(mx.find(p => p.name === 'MX 1').enc_password && !mx.find(p => p.name === 'MX 2').enc_password, 'credentials per line');
    await assert.rejects(s.saveProxy(1, { name: 'X', groupName: 'Bad', server: '4.4.4.4:80\nnot a proxy' }), e => /Dòng 2/.test(e.message));
    assert.equal(row('browser_proxies').filter(p => p.group_name === 'Bad').length, 0, 'a bad line saves nothing');
    // 5 accounts over 3 proxies → 2 / 2 / 1, each account its own proxy.
    const accountsOn = () => { const m = {}; for (const a of row('accounts').filter(a => a.id >= 50 && a.id <= 54)) { assert.equal(a.browser_proxy_mode, 'custom'); m[a.browser_proxy_id] = (m[a.browser_proxy_id] ?? 0) + 1; } return Object.values(m).sort(); };
    const first = await s.distributeProxies(1, { groupName: 'Mexico', ids: [50, 51, 52, 53, 54, 55] });
    assert.equal(first.assigned, 5, "another owner's account is never touched");
    assert.deepEqual(accountsOn(), [1, 2, 2]);
    assert.equal(row('accounts').find(a => a.id === 55).browser_proxy_mode, 'inherit');
    // Re-dealing the same accounts stays balanced (their old proxies don't count against them).
    await s.distributeProxies(1, { groupName: 'Mexico', ids: [50, 51, 52, 53, 54] });
    assert.deepEqual(accountsOn(), [1, 2, 2]);
    // Accounts already on the group count: 1 more account goes to the proxy with only 1.
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (56,1,'px6',NULL)");
    const light = Object.entries(accountsOnById()).find(([, n]) => n === 1)[0];
    function accountsOnById() { const m = {}; for (const a of row('accounts').filter(a => a.id >= 50 && a.id <= 54)) m[a.browser_proxy_id] = (m[a.browser_proxy_id] ?? 0) + 1; return m; }
    await s.distributeProxies(1, { groupName: 'Mexico', ids: [56] });
    assert.equal(String(row('accounts').find(a => a.id === 56).browser_proxy_id), light);
    // Disabled proxies are skipped; an empty / foreign group is refused.
    sqlite.exec(`UPDATE browser_proxies SET enabled=0 WHERE name IN ('MX 1','MX 2')`);
    await s.distributeProxies(1, { groupName: 'Mexico', ids: [50, 51] });
    const mx3 = row('browser_proxies').find(p => p.name === 'MX 3').id;
    assert.deepEqual([50, 51].map(id => row('accounts').find(a => a.id === id).browser_proxy_id), [mx3, mx3]);
    await assert.rejects(s.distributeProxies(2, { groupName: 'Mexico', ids: [55] }), e => e.status === 409);
    await assert.rejects(s.distributeProxies(1, { groupName: '', ids: [50] }), e => e.status === 400);
    // The accounts tab sees the groups.
    assert.ok((await s.browserState(1)).proxies.some(p => p.groupName === 'Mexico'));
  });
  await test('"Đăng ký tài khoản": mailboxes become accounts, a registration window opens, the @handle finishes it', async () => {
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'register fixture', version: '1.0.29' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'reg', version: '1.0.29', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    assert.equal(s.parseMailLine('Me.One@Hotmail.com|pa:ss w').email, 'me.one@hotmail.com');
    assert.equal(s.parseMailLine('a@b.co----secret').mailPassword, 'secret');
    assert.equal(s.parseMailLine('solo@outlook.com').mailPassword, '');
    // OAuth mailboxes: token and client id recognised by shape, in either order.
    const token = 'M.C512_BAY.0.U.-Cg' + 'x'.repeat(120) + '*!abc$';
    for (const line of [`o1@hotmail.com|pw1|${token}|9E5F94BC-E8A4-4E73-B8BE-63364C29D753`, `o1@hotmail.com|pw1|9e5f94bc-e8a4-4e73-b8be-63364c29d753|${token}`]) {
      const p = s.parseMailLine(line);
      assert.deepEqual(p, { email: 'o1@hotmail.com', mailPassword: 'pw1', refreshToken: token, clientId: '9e5f94bc-e8a4-4e73-b8be-63364c29d753' });
    }
    await assert.rejects(s.createRegistrations(1, { lines: 'not-an-email' }), e => /Dòng 1/.test(e.message));
    // An old agent can't register: the accounts are still saved, the reason is returned.
    const early = await s.createRegistrations(1, { lines: 'reg1@hotmail.com|mp1\nreg2@outlook.com:mp2', deviceId: device.id });
    assert.equal(early.created, 2); assert.equal(early.opened, 0); assert.match(early.openError, /1\.0\.30/);
    const acc = row('accounts').find(a => a.username === 'reg1@hotmail.com');
    assert.ok(acc.enc_password && acc.enc_email && acc.enc_email_password, 'TikTok password generated, mailbox stored, all encrypted');
    await assert.rejects(s.createRegistrations(1, { lines: 'REG1@hotmail.com' }), e => e.status === 409, 'no duplicate account');
    await s.sync(device, { runId: 'reg', version: '1.0.30', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    const res = await s.createRegistrations(1, { lines: `reg3@hotmail.com|mp3|${token}`, deviceId: device.id });
    assert.equal(res.opened, 1);
    const reg3 = row('accounts').find(a => a.username === 'reg3@hotmail.com');
    let sync = await s.sync(device, { runId: 'reg', capacity: 2, slots: 3 });
    const handed = sync.jobs.find(j => j.kind === 'register');
    assert.ok(handed, 'a register job needs and gets a window');
    const claim = await s.claim(device, handed.id);
    assert.equal(claim.register, true); assert.equal(claim.email, 'reg3@hotmail.com'); assert.equal(claim.mailPassword, 'mp3');
    assert.equal(claim.mailRefreshToken, token, 'the agent gets the OAuth token to read the code');
    assert.equal(claim.mailClientId, '9e5f94bc-e8a4-4e73-b8be-63364c29d753', 'default Outlook client when the line has none');
    assert.ok(claim.password && claim.password.length >= 8 && /[!@#$%]/.test(claim.password) && /\d/.test(claim.password));
    assert.ok(claim.profileId, 'a fresh browser profile');
    assert.equal(row('browser_registrations').find(r => r.account_id === reg3.id).state, 'opened');
    // While it works, the agent reports the step; the web reads it from the job.
    await s.sync(device, { runId: 'reg', capacity: 1, knownJobs: [claim.id], reports: [{ jobId: claim.id, step: { name: 'code_wait' } }, { jobId: claim.id, step: { name: 'Bad Name!' } }] });
    assert.equal(JSON.parse(row('browser_jobs').find(j => j.id === claim.id).step).name, 'code_wait', 'junk step names are ignored');
    assert.equal(JSON.parse((await s.browserState(1)).jobs.find(j => j.id === claim.id).step).name, 'code_wait');
    // The user finished signing up: the agent reports the real @handle.
    await s.sync(device, { runId: 'reg', capacity: 1, knownJobs: [claim.id], reports: [{ jobId: claim.id, profileId: claim.profileId, status: 'logged_in' }, { jobId: claim.id, handle: 'newcreator.01' }] });
    assert.equal(row('accounts').find(a => a.id === reg3.id).username, 'newcreator.01');
    const r3 = row('browser_registrations').find(r => r.account_id === reg3.id);
    assert.equal(r3.state, 'done'); assert.equal(r3.handle, 'newcreator.01'); assert.equal(r3.email, 'reg***@hotmail.com');
    const dash = await s.dashboard(1, '', []);
    assert.ok(dash.registrations.some(r => r.username === 'newcreator.01' && r.state === 'done'));
  });
  await test('"Mở trình duyệt" menu: open + đổi username + lướt feed queued in order; rename renames the account', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (60,1,'old.one',NULL),(61,1,'old.two',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'menu fixture', version: '1.0.33' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'menu', version: '1.0.33', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    await assert.rejects(s.queue(1, { deviceId: device.id, kind: 'rename', ids: [60], renameTo: { 60: 'new.one' } }), e => e.status === 409 && /1\.0\.34/.test(e.message));
    await s.sync(device, { runId: 'menu', version: '1.0.34', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    const bad = await s.queue(1, { deviceId: device.id, kind: 'rename', ids: [60], renameTo: { 60: 'bad name!' } });
    assert.equal(bad.results[0].ok, false);
    // The menu: open (order 0), rename (1), feed (4) — one task per account, in that order.
    await s.queue(1, { deviceId: device.id, kind: 'open', ids: [60, 61], order: 0 });
    await s.queue(1, { deviceId: device.id, kind: 'rename', ids: [60, 61], order: 1, renameTo: { 60: 'new.one', 61: 'new.two' }, closeWhenDone: true });
    await s.queue(1, { deviceId: device.id, kind: 'feed', ids: [60], order: 4, durationMs: 60000, likeRate: 0.1, closeWhenDone: true });
    const created = kind => row('browser_jobs').find(j => j.account_id === 60 && j.kind === kind).created_at;
    assert.ok(created('open') < created('rename') && created('rename') < created('feed'), 'queued in menu order');
    let sync = await s.sync(device, { runId: 'menu', capacity: 2, slots: 6 });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['open', 'open'], 'the windows first');
    const opens = []; for (const j of sync.jobs) opens.push(await s.claim(device, j.id));
    const known = opens.map(o => o.id);
    sync = await s.sync(device, { runId: 'menu', capacity: 0, slots: 6, knownJobs: known, reports: opens.map(o => ({ jobId: o.id, profileId: o.profileId, status: 'logged_in' })) });
    assert.deepEqual(sync.jobs.map(j => j.kind), ['rename', 'rename'], 'then the rename, before the feed');
    const r60 = await s.claim(device, sync.jobs.find(j => row('browser_jobs').find(r => r.id === j.id).account_id === 60).id);
    assert.equal(r60.rename, 'new.one'); assert.equal(r60.reuse, true, 'in the window the open owns'); assert.equal(r60.closeWhenDone, true);
    known.push(r60.id);
    // Done: the new @handle renames the account; the outcome is kept for the table.
    sync = await s.sync(device, { runId: 'menu', capacity: 0, slots: 6, knownJobs: known, reports: [{ jobId: r60.id, handle: 'new.one' }, { jobId: r60.id, done: true, rename: { handle: 'new.one' } }] });
    assert.equal(row('accounts').find(a => a.id === 60).username, 'new.one');
    assert.deepEqual(JSON.parse(row('browser_jobs').find(j => j.id === r60.id).result), { handle: 'new.one' });
    assert.ok(sync.jobs.some(j => j.kind === 'feed'), 'the feed comes next in the same window (no close: work left)');
    assert.ok(!sync.jobs.some(j => j.kind === 'close' && row('browser_jobs').find(r => r.id === j.id).account_id === 60));
    const failed = await s.queue(1, { deviceId: device.id, kind: 'rename', ids: [61], renameTo: {} });
    assert.equal(failed.results[0].ok, false, 'a missing name is refused');
  });
  await test('Creator Rewards check: opens its own window, saves the state on the account, a failed check keeps the last one', async () => {
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (65,1,'crp.one',NULL),(66,1,'crp.two',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'crp fixture', version: '1.0.34' });
    let device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'crp', version: '1.0.34', capacity: 0 });
    await assert.rejects(s.queue(1, { deviceId: device.id, kind: 'rewards', ids: [65] }), e => e.status === 409 && /1\.0\.35/.test(e.message));
    await s.sync(device, { runId: 'crp', version: '1.0.35', capacity: 0 });
    device = await s.authenticateDevice(req(enrolled.token));
    const acc = id => row('accounts').find(a => a.id === id);
    const check = async () => {
      const q = await s.queue(1, { deviceId: device.id, kind: 'rewards', ids: [65], closeWhenDone: true });
      assert.equal(q.results[0].ok, true);
      assert.equal((await s.queue(1, { deviceId: device.id, kind: 'rewards', ids: [65] })).results[0].ok, false, 'not twice at once');
      const sync = await s.sync(device, { runId: 'crp', capacity: 1, slots: 3 });
      assert.deepEqual(sync.jobs.map(j => j.kind), ['rewards']);
      return s.claim(device, sync.jobs[0].id);
    };
    let job = await check();
    assert.equal(job.reuse, false); assert.ok(job.profileId);
    await s.sync(device, { runId: 'crp', capacity: 0, slots: 3, knownJobs: [job.id], reports: [{ jobId: job.id, profileId: job.profileId, status: 'logged_in' }] });
    await s.sync(device, { runId: 'crp', capacity: 0, slots: 3, knownJobs: [job.id], reports: [{ jobId: job.id, done: true, rewards: { status: 'ineligible', met: 3, total: 4, button: 'Ineligible', income30: '$0.00', junk: 'x' } }] });
    assert.equal(acc(65).rewards_status, 'ineligible'); assert.ok(acc(65).rewards_checked_at > 0);
    assert.deepEqual(JSON.parse(acc(65).rewards_detail), { met: 3, total: 4, button: 'Ineligible', income30: '$0.00' });
    assert.equal(row('browser_jobs').find(j => j.id === job.id).state, 'done');
    assert.equal(row('browser_profiles').find(p => p.account_id === 65).status, 'closed', 'its own window is closed');
    assert.equal(acc(66).rewards_status, null);
    // Failed, or an unknown answer: the job says so, the account keeps what was last read.
    for (const report of [{ error: 'REWARDS_MANUAL' }, { rewards: { status: 'whatever' } }]) {
      job = await check();
      await s.sync(device, { runId: 'crp', capacity: 0, slots: 3, knownJobs: [job.id], reports: [{ jobId: job.id, done: true, ...report }] });
      const j = row('browser_jobs').find(x => x.id === job.id);
      assert.equal(j.state, 'error'); assert.equal(j.error, report.error ?? 'REWARDS_FAILED');
      assert.equal(acc(65).rewards_status, 'ineligible');
    }
    // Restricted wins over the list it is in; Claude sees and filters it.
    job = await check();
    await s.sync(device, { runId: 'crp', capacity: 0, slots: 3, knownJobs: [job.id], reports: [{ jobId: job.id, done: true, rewards: { status: 'joined', restricted: true } }] });
    assert.equal(acc(65).rewards_status, 'restricted');
    const m = load('src/lib/mcp-server.ts');
    const list = async args => (await m.handleRpc(1, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_accounts', arguments: { search: 'crp.', ...args } } })).result;
    assert.deepEqual((await list({ creator_rewards: 'restricted' })).structuredContent.accounts.map(a => [a.id, a.creatorRewards.status]), [[65, 'restricted']]);
    assert.deepEqual((await list({ creator_rewards: 'unchecked' })).structuredContent.accounts.map(a => [a.id, a.creatorRewards]), [[66, null]]);
    assert.equal((await list({ creator_rewards: 'nope' })).isError, true);
  });
  await test('MCP: Claude lists accounts and runs browser features as its user only; keys gate it', async () => {
    const m = load('src/lib/mcp-server.ts');
    const call = (owner, method, params, id = 1) => m.handleRpc(owner, { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    const init = await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-03-26'); assert.equal(init.result.serverInfo.name, 'social-manager'); assert.ok(init.result.capabilities.tools);
    assert.equal(await m.handleRpc(1, { jsonrpc: '2.0', method: 'notifications/initialized' }), null, 'notifications get no reply');
    const list = (await call(1, 'tools/list')).result.tools;
    assert.ok(list.some(t => t.name === 'open_browser') && list.every(t => !('run' in t) && t.inputSchema.type === 'object'));
    assert.equal(list.find(t => t.name === 'hide_posts').annotations.destructiveHint, true);
    assert.equal(list.find(t => t.name === 'rename_accounts').annotations.destructiveHint, true);
    assert.equal(list.find(t => t.name === 'list_accounts').annotations.readOnlyHint, true);
    const tool = async (owner, name, args) => (await call(owner, 'tools/call', { name, arguments: args })).result;
    // Reading: only this user's accounts.
    const mine = await tool(1, 'list_accounts', { search: 'px', limit: 10 });
    assert.equal(mine.isError, false); assert.ok(mine.structuredContent.accounts.length > 0);
    assert.ok(mine.structuredContent.accounts.every(a => a.username.includes('px')));
    const theirs = await tool(2, 'list_accounts', { search: 'px', limit: 10 });
    assert.ok(theirs.structuredContent.accounts.every(a => a.username === 'pxother'), "never another user's accounts");
    // Acting: open a browser on the online machine (picked automatically).
    sqlite.exec("INSERT INTO accounts(id,owner_user_id,username,enc_password) VALUES (70,1,'mcp.one',NULL)");
    const pair = await s.createPairing(1);
    const enrolled = await s.enroll({ code: pair.code, name: 'mcp fixture', version: '1.0.34' });
    const device = await s.authenticateDevice(req(enrolled.token));
    await s.sync(device, { runId: 'mcp', version: '1.0.34', capacity: 0 });
    const opened = await tool(1, 'open_browser', { account_ids: [70] });
    assert.equal(opened.isError, false, JSON.stringify(opened)); assert.equal(opened.structuredContent.queued, 1);
    const status = await tool(1, 'get_browser_status', { account_ids: [70] });
    assert.deepEqual(status.structuredContent.accounts[0].waiting.map(w => w.kind), ['open']);
    // Bad input / someone else's account: a readable tool error, not a crash.
    const badArgs = await tool(1, 'browse_feed', { account_ids: [70], minutes: 999 });
    assert.equal(badArgs.isError, true); assert.match(badArgs.content[0].text, /minutes/);
    const foreign = await tool(2, 'open_browser', { account_ids: [70] });
    assert.ok(foreign.isError || foreign.structuredContent.queued === 0, 'cannot touch another user\'s account');
    assert.equal((await call(1, 'tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
    assert.equal((await call(1, 'resources/list')).error.code, -32601);
    // Keys: header or ?key=, hashed, never expire; several per user; a new one keeps the old; revoke = 401.
    const auth = load('src/lib/mcp-auth.ts');
    const k1 = await auth.createMcpKey(1, 'Claude Code');
    assert.match(k1.key, /^smm_[A-Za-z0-9_-]{43}$/);
    assert.equal(row('mcp_keys').some(r => r.key_hash.includes(k1.key) || r.key_hash === k1.key), false, 'only the hash is stored');
    assert.equal(await auth.requireMcpKey(new Request('https://x/api/mcp', { headers: { Authorization: `Bearer ${k1.key}` } })), 1);
    assert.equal(await auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k1.key}`)), 1);
    await assert.rejects(auth.requireMcpKey(new Request('https://x/api/mcp', { headers: { Authorization: 'Bearer smm_wrong' } })), e => e.status === 401);
    const k2 = await auth.createMcpKey(1, 'claude.ai');
    assert.equal(await auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k1.key}`)), 1, 'a new key does not cut the old one');
    // "Never expires": a key last used a year ago still works.
    sqlite.prepare('UPDATE mcp_keys SET created_at=1, last_used_at=1 WHERE id=?').run(k1.id);
    assert.equal(await auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k1.key}`)), 1);
    assert.deepEqual((await auth.listMcpKeys(1)).map(k => k.label).sort(), ['Claude Code', 'claude.ai']);
    await assert.rejects(auth.revokeMcpKey(2, k1.id), e => e.status === 404, "someone else's key");
    await auth.revokeMcpKey(1, k1.id);
    await assert.rejects(auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k1.key}`)), e => e.status === 401, 'revoked');
    assert.equal(await auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k2.key}`)), 1, 'the other key still works');
    // A locked user: every key stops.
    sqlite.exec('UPDATE app_users SET is_active=0 WHERE id=1');
    await assert.rejects(auth.requireMcpKey(new Request(`https://x/api/mcp?key=${k2.key}`)), e => e.status === 401);
    sqlite.exec('UPDATE app_users SET is_active=1 WHERE id=1');
    await auth.revokeMcpKey(1, k2.id);
  });
  await test('MCP OAuth "Connect": discovery, registration, consent once, PKCE, token without expiry, refresh keeps it alive, revoke', async () => {
    const o = load('src/lib/mcp-oauth.ts');
    const auth = load('src/lib/mcp-auth.ts');
    const appAuth = load('src/lib/auth.ts');
    const routeMod = load('src/app/api/mcp-oauth/[...path]/route.ts');
    const origin = 'https://site.test';
    const call = (method, p, body, headers = {}) => routeMod[method](new Request(`${origin}/api/mcp-oauth/${p}`, { method, headers, ...(body != null ? { body } : {}) }), { params: Promise.resolve({ path: p.split('/') }) });
    const meta = await (await call('GET', 'server-metadata')).json();
    assert.equal(meta.authorization_endpoint, `${origin}/mcp-authorize`); assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
    assert.equal((await (await call('GET', 'resource-metadata')).json()).resource, `${origin}/api/mcp`);
    // claude.ai registers itself.
    const reg = await call('POST', 'register', JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }), { 'content-type': 'application/json' });
    assert.equal(reg.status, 201); const client = await reg.json();
    assert.equal((await call('POST', 'register', JSON.stringify({ redirect_uris: ['http://evil.example/cb'] }))).status, 400, 'plain http only to localhost');
    // The consent page's check; a wrong redirect is refused (shown, never redirected to).
    const verifier = 'v'.repeat(20) + require('node:crypto').randomBytes(24).toString('hex');
    const challenge = require('node:crypto').createHash('sha256').update(verifier).digest('base64url');
    const params = { client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'st8' };
    await assert.rejects(o.checkAuthorize({ ...params, redirect_uri: 'https://evil.example/cb' }), /không khớp/);
    // Approve: only from this site's page, signed in.
    const form = new URLSearchParams({ ...params, decision: 'allow' }).toString();
    assert.equal((await appAuth.runAsUser(1, () => call('POST', 'approve', form, { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }))).status, 403);
    const ok = await appAuth.runAsUser(1, () => call('POST', 'approve', form, { origin, 'content-type': 'application/x-www-form-urlencoded' }));
    assert.equal(ok.status, 303);
    const back = new URL(ok.headers.get('location'));
    assert.equal(back.origin + back.pathname, 'https://claude.ai/api/mcp/auth_callback'); assert.equal(back.searchParams.get('state'), 'st8');
    const code = back.searchParams.get('code');
    // Token: wrong PKCE refused (and the code is then used up); right PKCE → a token with NO expiry.
    const tokenReq = (fields) => call('POST', 'token', new URLSearchParams(fields).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
    const tok = await tokenReq({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier });
    assert.equal(tok.status, 200, await tok.clone().text()); const t = await tok.json();
    assert.match(t.access_token, /^smm_/); assert.equal(t.token_type, 'Bearer'); assert.equal('expires_in' in t, false, 'never expires');
    assert.equal((await tokenReq({ grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier })).status, 400, 'a code works once');
    assert.equal(await auth.requireMcpKey(new Request(`${origin}/api/mcp`, { headers: { Authorization: `Bearer ${t.access_token}` } })), 1);
    assert.equal((await auth.listMcpKeys(1)).find(k => k.kind === 'oauth').label, 'Claude (kết nối OAuth)');
    // A second approval with a bad verifier fails.
    const ok2 = await appAuth.runAsUser(1, () => call('POST', 'approve', form, { origin, 'content-type': 'application/x-www-form-urlencoded' }));
    const code2 = new URL(ok2.headers.get('location')).searchParams.get('code');
    assert.equal((await tokenReq({ grant_type: 'authorization_code', code: code2, client_id: client.client_id, redirect_uri: params.redirect_uri, code_verifier: 'x'.repeat(50) })).status, 400);
    // Refresh: new access token, SAME refresh token (works again and again).
    const r1 = await (await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: client.client_id })).json();
    assert.equal(r1.refresh_token, t.refresh_token); assert.notEqual(r1.access_token, t.access_token);
    const r2 = await (await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token })).json();
    assert.equal(await auth.requireMcpKey(new Request(`${origin}/api/mcp`, { headers: { Authorization: `Bearer ${r2.access_token}` } })), 1);
    // Revoke the connection on the website: token and refresh both stop.
    const conn = (await auth.listMcpKeys(1)).find(k => k.kind === 'oauth');
    await auth.revokeMcpKey(1, conn.id);
    await assert.rejects(auth.requireMcpKey(new Request(`${origin}/api/mcp`, { headers: { Authorization: `Bearer ${r2.access_token}` } })), e => e.status === 401);
    assert.equal((await tokenReq({ grant_type: 'refresh_token', refresh_token: t.refresh_token })).status, 400);
    // The MCP endpoint's 401 tells clients where OAuth lives.
    const mcpRoute = load('src/app/api/mcp/route.ts');
    const unauth = await mcpRoute.POST(new Request(`${origin}/api/mcp`, { method: 'POST', body: '{}' }));
    assert.equal(unauth.status, 401); assert.match(unauth.headers.get('www-authenticate'), /resource_metadata="https:\/\/site\.test\/\.well-known\/oauth-protected-resource"/);
  });
  await test('Nhãn AI: set by editing the post on Graph v27, video/photo id → post id, pending, never posts twice', async () => {
    const pp = load('src/lib/page-publish.ts');
    const at = Math.floor(Date.now() / 1000) + 7200;
    assert.equal(pp.checkPost({ message: 'x' }).aiLabel, false);
    assert.equal(pp.checkPost({ message: 'x', aiLabel: true }).aiLabel, true);
    assert.throws(() => pp.checkPost({ message: 'x', aiLabel: 'true' }), /Nhãn AI/);
    const calls = [];
    const realFetch = global.fetch;
    let scheduled = [], published = [], labelReply = { success: true }, labelStatus = 200, refuseSecond = false;
    global.fetch = async (url, init = {}) => {
      const u = new URL(url); const method = init.method ?? 'GET';
      const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
      calls.push({ method, path: u.pathname, body });
      const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      if (u.pathname.endsWith('/scheduled_posts')) return json(200, { data: scheduled });
      if (u.pathname.endsWith('/published_posts')) return json(200, { data: published });
      if (method === 'GET') return json(200, { access_token: 'PT' });
      if (u.pathname.endsWith('/videos')) return json(200, { id: '9001' });
      if (u.pathname.endsWith('/photos')) return json(200, body.published === 'false' ? { id: '7001' } : { id: '7001', post_id: '501_7001' });
      if (u.pathname.endsWith('/feed')) return json(200, { id: '501_6001' });
      if (refuseSecond && 'is_self_disclosed_as_ai_generated' in body) return json(400, { error: { message: 'Invalid parameter', code: 100 } });
      return json(labelStatus, labelReply);
    };
    const edits = () => calls.filter(c => c.method === 'POST' && 'is_ai_generated' in c.body);
    const creates = () => calls.filter(c => c.method === 'POST' && !('is_ai_generated' in c.body));
    const cand = id => ({ tokenId: id, label: `T${id}`, kind: 'user', fbId: 'u', token: `U${id}` });
    const publish = raw => { calls.length = 0; return pp.publishToPage('501', [cand(951), cand(952)], pp.checkPost({ message: 'x', aiLabel: true, ...raw })); };
    try {
      // Not asked for: no extra call, no field.
      const plain = await publish({ aiLabel: false });
      assert.ok(!('aiLabel' in plain)); assert.equal(edits().length, 0);
      // Text post: its id is the post id; edited once, on v27, with nothing but the label.
      assert.deepEqual((await publish({})).aiLabel, { ok: true, postId: '501_6001' });
      assert.equal(edits().length, 1); assert.match(edits()[0].path, /^\/v27\.0\/501_6001$/);
      assert.deepEqual(Object.keys(edits()[0].body).sort(), ['access_token', 'is_ai_generated', 'is_self_disclosed_as_ai_generated']); assert.equal(edits()[0].body.is_ai_generated, 'true');
      assert.ok(creates().every(c => c.path.startsWith('/v23.0/') && !('is_ai_generated' in c.body)));
      // Photo now (post_id given) and scheduled (only a photo id: found through scheduled_posts).
      assert.equal((await publish({ imageUrls: ['https://a/1.jpg'] })).aiLabel.postId, '501_7001');
      scheduled = [{ id: '501_70019', permalink_url: 'https://www.facebook.com/photo.php?fbid=70019&type=3' }, { id: '501_7001', permalink_url: 'https://www.facebook.com/photo.php?fbid=7001&type=3' }];
      assert.equal((await publish({ imageUrls: ['https://a/1.jpg'], scheduledAt: at })).aiLabel.postId, '501_7001');
      // AI photos from our store are fetched with the AI tag (single and album); outside links and unlabelled posts as they are.
      const own = `https://site.test/api/media/${'a'.repeat(43)}`, sent = () => creates().filter(c => c.path.endsWith('/photos')).map(c => c.body.url);
      await publish({ imageUrls: [own] }); assert.deepEqual(sent(), [`${own}?ai=1`]);
      await publish({ imageUrls: [own, 'https://a/1.jpg'] }); assert.deepEqual(sent(), [`${own}?ai=1`, 'https://a/1.jpg']);
      await publish({ imageUrls: [own], aiLabel: false }); assert.deepEqual(sent(), [own]);
      // Facebook does not know the second flag (#100): labelled with the first alone, posted once.
      refuseSecond = true;
      assert.equal((await publish({ imageUrls: [own] })).aiLabel.ok, true);
      assert.equal(edits().length, 2); assert.ok(!('is_self_disclosed_as_ai_generated' in edits()[1].body)); assert.equal(creates().length, 1);
      assert.ok(calls.length <= pp.callsPerPage(pp.checkPost({ message: 'x', imageUrls: [own], aiLabel: true })) + 1);
      refuseSecond = false;
      // Scheduled video: the video id is only in the permalink; a longer id must not match.
      scheduled = [{ id: '501_1', permalink_url: 'https://www.facebook.com/reel/90019/' }, { id: '501_2', permalink_url: 'https://www.facebook.com/reel/9001/' }];
      const v = await publish({ videoUrl: 'https://a/v.mp4', scheduledAt: at });
      assert.equal(v.postId, '9001'); assert.deepEqual(v.aiLabel, { ok: true, postId: '501_2' });
      assert.deepEqual(Object.keys(edits()[0].body).sort(), ['access_token', 'is_ai_generated']);
      // Video now, not listed yet: the post is reported as up, label pending, posted exactly once.
      const p = await publish({ videoUrl: 'https://a/v.mp4' });
      assert.equal(p.ok, true); assert.equal(p.aiLabel.ok, false); assert.equal(p.aiLabel.pending, true);
      assert.equal(creates().length, 1); assert.equal(edits().length, 0);
      assert.ok(calls.length <= pp.callsPerPage(pp.checkPost({ message: 'x', videoUrl: 'https://a/v.mp4', aiLabel: true })) + 1);
      // Facebook refuses the label (even as a permission error): still posted once, never via the next token.
      labelStatus = 400; labelReply = { error: { message: 'Permissions error', code: 200 } };
      const refused = await publish({});
      assert.equal(refused.ok, true); assert.match(refused.aiLabel.error, /#200/); assert.equal(refused.aiLabel.pending, false); assert.equal(creates().length, 1);
      // An answer without success:true is not reported as labelled.
      labelStatus = 200; labelReply = {};
      assert.equal((await publish({})).aiLabel.ok, false);
      // Later: label by the video id, once published; off = false; wrong Page's post id refused.
      labelReply = { success: true }; scheduled = []; published = [{ id: '501_3', permalink_url: 'https://www.facebook.com/501/videos/ten-phim/9001/' }];
      calls.length = 0;
      assert.deepEqual(await pp.setAiLabel('501', '9001', false, [cand(951)]), { ok: true, postId: '501_3' });
      assert.equal(edits()[0].body.is_ai_generated, 'false'); assert.equal(creates().length, 0);
      calls.length = 0;
      assert.equal((await pp.setAiLabel('501', '777_3', true, [cand(951)])).ok, false); assert.equal(calls.length, 0);
    } finally { global.fetch = realFetch; }
  });
  await test('Xoá bài trên Trang: scheduled only by default, by post or photo id, token fallback, snapshot updated, web + MCP', async () => {
    const pd = load('src/lib/page-post-delete.ts'), snap = load('src/lib/insight-snapshots.ts');
    const realFetch = global.fetch; const calls = [];
    const at = 1798300800;
    let scheduled, reply, status, page2 = null;
    const reset = () => {
      scheduled = [{ id: '601_10', message: 'Tập 9', permalink_url: 'https://www.facebook.com/photo.php?fbid=10&type=3', scheduled_publish_time: at }, { id: '601_11', message: 'Video tập 9', permalink_url: 'https://www.facebook.com/reel/7777/', scheduled_publish_time: String(at) }];
      reply = { success: true }; status = 200; calls.length = 0; page2 = null;
    };
    global.fetch = async (url, init = {}) => {
      const u = new URL(url), method = init.method ?? 'GET', token = u.searchParams.get('access_token');
      calls.push({ method, path: u.pathname.replace(/^\/v[\d.]+/, ''), token });
      const json = (s, d) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
      if (method === 'DELETE') return token === 'PA' ? json(403, { error: { message: 'Permissions error', code: 200 } }) : json(status, reply);
      if (u.pathname.endsWith('/scheduled_posts')) {
        if (page2) return u.searchParams.get('after') === 'C2' ? json(200, { data: page2 }) : json(200, { data: scheduled, paging: { next: 'https://x', cursors: { after: 'C2' } } });
        return json(200, { data: scheduled });
      }
      if (u.searchParams.get('fields') === 'access_token') return json(200, { access_token: token === 'UA' ? 'PA' : 'PB' });
      if (u.pathname.endsWith('/601_99')) return json(200, { id: '601_99', message: 'Bài đã lên' });
      return json(404, { error: { message: 'none', code: 100 } });
    };
    const deletes = () => calls.filter(c => c.method === 'DELETE');
    const A = { tokenId: 961, label: 'A', kind: 'user', fbId: 'u', token: 'UA' }, B = { tokenId: 962, label: 'B', kind: 'user', fbId: 'u', token: 'UB' };
    try {
      reset();
      assert.deepEqual(await pd.deletePagePost('601', '601_10', [B]), { ok: true, postId: '601_10', scheduled: true, scheduledTime: new Date(at * 1000).toISOString(), message: 'Tập 9' });
      assert.deepEqual(deletes().map(c => c.path), ['/601_10']);
      // The video's own id (what publishing returned) finds its post; a token without permission hands over.
      reset(); assert.equal((await pd.deletePagePost('601', '7777', [A, B])).postId, '601_11'); assert.deepEqual(deletes().map(c => c.token), ['PA', 'PB']);
      reset(); page2 = [{ id: '601_12' }]; assert.equal((await pd.deletePagePost('601', '601_12', [B])).ok, true);
      // Already public (or gone): nothing is deleted unless asked for.
      reset(); const live = await pd.deletePagePost('601', '601_99', [B]); assert.equal(live.ok, false); assert.match(live.error, /danh sách hẹn giờ/); assert.equal(deletes().length, 0);
      const pub = await pd.deletePagePost('601', '601_99', [B], true); assert.deepEqual([pub.ok, pub.scheduled, pub.message], [true, false, 'Bài đã lên']); assert.equal(deletes().length, 1);
      reset(); assert.equal((await pd.deletePagePost('601', '99', [B], true)).ok, false); assert.equal(deletes().length, 0);
      // Wrong ids never reach Facebook; an unconfirmed delete is not reported as done; unclear errors stop.
      reset(); for (const id of ['602_10', '601_10/x', '', 'abc']) assert.equal((await pd.deletePagePost('601', id, [B])).ok, false); assert.equal(calls.length, 0);
      reset(); reply = {}; assert.equal((await pd.deletePagePost('601', '601_10', [B])).ok, false);
      reset(); status = 500; reply = { error: { message: 'unexpected', code: 1 } }; assert.match((await pd.deletePagePost('601', '601_10', [B, B])).error, /#1/); assert.equal(deletes().length, 1);
      assert.equal((await pd.deletePagePost('601', '601_10', [])).ok, false);
      // Several: one failure does not stop the rest; the saved list forgets only what was deleted, its age stays.
      reset(); await snap.saveSnapshots(1, 'posts', [{ key: '601', data: { posts: [{ id: '601_99' }], scheduled: [{ id: '601_10' }, { id: '601_11' }] } }]);
      sqlite.prepare("UPDATE insight_snapshots SET fetched_at=123 WHERE kind='posts' AND key='601'").run();
      const many = await pd.deletePagePosts(1, [{ pageId: '601', postId: '601_55' }, { pageId: '601', postId: '601_10' }], () => [B]);
      assert.deepEqual(many.map(r => r.ok), [false, true]);
      const kept = (await snap.loadSnapshots(1, 'posts'))['601']; assert.equal(kept.fetchedAt, 123); assert.deepEqual(kept.data, { posts: [{ id: '601_99' }], scheduled: [{ id: '601_11' }] });
      // MCP and web: the same checks; another user's Page has no token.
      const m = load('src/lib/mcp-server.ts');
      const tool = async (owner, name, args) => (await m.handleRpc(owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, 'https://site.test')).result;
      const tools = (await m.handleRpc(1, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools;
      assert.equal(tools.find(t => t.name === 'delete_page_posts').annotations.destructiveHint, true); assert.ok(tools.some(t => t.name === 'list_scheduled_posts'));
      reset();
      assert.equal((await tool(2, 'delete_page_posts', { posts: [{ page_id: '601', post_id: '601_10' }] })).structuredContent.results[0].ok, false);
      assert.equal((await tool(1, 'delete_page_posts', { posts: [] })).isError, true);
      assert.equal((await tool(1, 'delete_page_posts', { posts: Array(11).fill({ page_id: '601', post_id: '601_10' }) })).isError, true);
      assert.equal((await tool(1, 'delete_page_posts', { posts: [{ page_id: '601', post_id: '601_10' }], published: 'true' })).isError, true);
      assert.equal((await tool(2, 'list_scheduled_posts', { page_ids: ['601'] })).structuredContent.results['601'].error.length > 0, true);
      const web = async body => (await tool(1, 'call_web_api', { method: 'POST', path: 'insight/posts-delete', body })).structuredContent;
      assert.equal((await web({ posts: [{ pageId: '601', postId: '601_10' }] })).status, 400);
      assert.equal((await web({ posts: [{ pageId: '601', postId: '601_10', tokens: [999999] }] })).data.results[0].ok, false);
      assert.equal(deletes().length, 0);
    } finally { global.fetch = realFetch; }
  });
  await test('Đăng bài lên Page: checks, token fallback on permission, never posts twice, photos, schedule, MCP tools', async () => {
    const pp = load('src/lib/page-publish.ts');
    const nowSec = Math.floor(Date.now() / 1000);
    assert.throws(() => pp.checkPost({}), /cần nội dung/);
    assert.throws(() => pp.checkPost({ message: 'x', imageUrls: ['ftp://a'] }), /Link ảnh/);
    assert.throws(() => pp.checkPost({ message: 'x', imageUrls: ['https://a/1.jpg'], videoUrl: 'https://a/v.mp4' }), /ảnh hoặc video/);
    assert.throws(() => pp.checkPost({ message: 'x', scheduledAt: nowSec + 60 }), /10 phút/);
    assert.equal(pp.checkPost({ message: ' hi ', scheduledAt: nowSec + 3600 }).scheduledAt, nowSec + 3600);
    // A fake Graph: token A can read the page but not post (#200); token B posts.
    const calls = [];
    const realFetch = global.fetch;
    let feedError = null;
    global.fetch = async (url, init = {}) => {
      const u = new URL(url); const body = init.body ? Object.fromEntries(new URLSearchParams(String(init.body))) : {};
      const token = u.searchParams.get('access_token') ?? body.access_token;
      calls.push({ method: init.method ?? 'GET', path: u.pathname, token, body });
      const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      if ((init.method ?? 'GET') === 'GET') return json(200, { access_token: token === 'UA' ? 'PA' : 'PB' });
      if (u.pathname.endsWith('/photos')) return json(200, { id: `ph${calls.length}` });
      if (token === 'PA') return json(403, { error: { message: 'Requires pages_manage_posts', code: 200 } });
      if (feedError) return json(500, { error: feedError });
      return json(200, { id: '111_222' });
    };
    try {
      const cands = [{ tokenId: 901, label: 'Token A', kind: 'user', fbId: 'u', token: 'UA' }, { tokenId: 902, label: 'Token B', kind: 'user', fbId: 'u', token: 'UB' }];
      const r = await pp.publishToPage('111', cands, pp.checkPost({ message: 'Xin chào', link: 'https://example.com' }));
      assert.deepEqual(r, { ok: true, postId: '111_222', via: 'Token B', scheduled: false });
      assert.equal(calls.filter(c => c.method === 'POST').length, 2, 'A refused (nothing posted), B posted');
      assert.equal(calls.at(-1).body.link, 'https://example.com');
      // An unclear failure: reported, NOT retried with another token (could post twice).
      calls.length = 0; feedError = { message: 'An unexpected error has occurred', code: 1 };
      const unclear = await pp.publishToPage('333', [cands[1], cands[0]], pp.checkPost({ message: 'x' }));
      assert.equal(unclear.ok, false); assert.equal(calls.filter(c => c.method === 'POST').length, 1);
      feedError = null;
      // Several photos, scheduled: each uploaded unpublished (temporary), one feed post carries them.
      calls.length = 0;
      const at = nowSec + 7200;
      const multi = await pp.publishToPage('444', [cands[1]], pp.checkPost({ message: 'album', imageUrls: ['https://a/1.jpg', 'https://a/2.jpg'], scheduledAt: at }));
      assert.equal(multi.ok, true); assert.equal(multi.scheduled, true);
      const posts = calls.filter(c => c.method === 'POST');
      assert.deepEqual(posts.map(c => c.path.split('/').pop()), ['photos', 'photos', 'feed']);
      assert.equal(posts[0].body.published, 'false'); assert.equal(posts[0].body.temporary, 'true');
      assert.equal(posts[2].body.scheduled_publish_time, String(at)); assert.ok(posts[2].body['attached_media[1]'].includes('media_fbid'));
    } finally { global.fetch = realFetch; }
    const names = (await load('src/lib/mcp-server.ts').handleRpc(1, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map(t => t.name);
    assert.ok(names.includes('list_facebook_pages') && names.includes('publish_to_pages') && names.includes('set_ai_label'));
  });
  await test('MCP call_web_api: every website feature as the key owner only; private routes refused', async () => {
    const m = load('src/lib/mcp-server.ts');
    const tool = async (owner, name, args) => (await m.handleRpc(owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, 'https://site.test')).result;
    const api = async (owner, method, p, extra = {}) => {
      const r = await tool(owner, 'call_web_api', { method, path: p, ...extra });
      return r.isError ? { error: r.content[0].text } : r.structuredContent;
    };
    // The catalog: all areas, filterable.
    const cat = (await tool(1, 'list_web_api', {})).structuredContent;
    for (const a of ['tiktok', 'danh-muc', 'trinh-duyet', 'facebook', 'insight', 'youtube', 'admin']) assert.ok(cat.areas.includes(a), a);
    assert.ok((await tool(1, 'list_web_api', { area: 'insight' })).structuredContent.routes.every(r => r.area === 'insight'));
    // Reading through the real route handler: only this user's accounts.
    const mine = await api(1, 'GET', '/api/accounts', { query: { limit: 200 } });
    assert.equal(mine.status, 200, JSON.stringify(mine));
    assert.ok(mine.data.accounts.length > 0 && mine.data.accounts.every(a => sqlite.prepare('SELECT owner_user_id o FROM accounts WHERE id=?').get(a.id).o === 1));
    const q = await api(2, 'GET', 'accounts?q=bob');
    assert.deepEqual(q.data.accounts.map(a => a.username), ['bob']);
    // Writing: a group is created for the key owner (body via the same X-Body path as the web).
    const made = await api(1, 'POST', 'groups', { body: { name: 'Nhóm từ Claude' } });
    assert.equal(made.status < 300, true, JSON.stringify(made));
    assert.equal(sqlite.prepare("SELECT owner_user_id o FROM groups WHERE name='Nhóm từ Claude'").get().o, 1);
    // Another user's account: the route's own owner check answers 404, nothing changes.
    const foreign = await api(2, 'PATCH', 'accounts/3', { body: { note: 'hack' } });
    assert.equal(foreign.status, 404, JSON.stringify(foreign));
    assert.notEqual(sqlite.prepare('SELECT note FROM accounts WHERE id=3').get().note, 'hack');
    const own = await api(1, 'PATCH', 'accounts/3', { body: { note: 'ghi chú từ Claude' } });
    assert.equal(own.status, 200, JSON.stringify(own));
    assert.equal(sqlite.prepare('SELECT note FROM accounts WHERE id=3').get().note, 'ghi chú từ Claude');
    // The browser routes pass their same-origin check; the Windows program's own routes do not exist here.
    const st = await api(1, 'GET', 'browser/state');
    assert.equal(st.status, 200, JSON.stringify(st)); assert.ok(Array.isArray(st.data.devices));
    for (const p of ['browser/agent/sync', 'browser/release', 'auth/login', 'auth/logout', 'mcp/key', 'mcp', 'ext/key', 'scheduler', 'cron/autocomment', 'oauth/facebook/start', 'accounts/../auth/login'])
      assert.ok((await api(1, 'POST', p)).error, `${p} must be refused`);
    assert.match((await api(1, 'PUT', 'groups')).error, /không hỗ trợ PUT/);
    // Admin-only routes keep their check: a normal user gets 403.
    assert.equal((await api(1, 'GET', 'admin/users')).status, 403);
  });
  await test('Tải ảnh lên: real images only, pieces round-trip, public URL, upload link, owner-only ids, expiry, MCP tools', async () => {
    const ms = load('src/lib/media-store.ts');
    const auth = load('src/lib/auth.ts');
    const media = load('src/app/api/media/route.ts');
    const serve = load('src/app/api/media/[id]/route.ts');
    const origin = 'https://site.test';
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
    // A 2.5 MB "JPEG": more than one stored piece.
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), require('node:crypto').randomBytes(2_500_000)]);
    assert.equal(ms.sniffImage(png), 'image/png'); assert.equal(ms.sniffImage(big), 'image/jpeg');
    assert.equal(ms.sniffImage(Buffer.from('<html><script>alert(1)</script>')), null);
    // Signed in (as user 1): upload through the route, raw bytes + file name header.
    const post = (bytes, q = '', name = 'a%20b.jpg') => new Request(`${origin}/api/media${q}`, { method: 'POST', headers: { 'x-file-name': name }, body: bytes });
    const r1 = await auth.runAsUser(1, () => media.POST(post(big)));
    assert.equal(r1.status, 200); const img = (await r1.json()).image;
    assert.match(img.id, /^[A-Za-z0-9_-]{43}$/); assert.equal(img.name, 'a b.jpg'); assert.equal(img.url, `${origin}/api/media/${img.id}`);
    assert.ok(sqlite.prepare('SELECT count(*) n FROM media_chunks WHERE file_id=?').get(img.id).n >= 2, 'stored in pieces');
    // Public URL (no sign-in): the exact bytes, as an image only.
    const got = await serve.GET(new Request(img.url), { params: Promise.resolve({ id: img.id }) });
    assert.equal(got.status, 200); assert.equal(got.headers.get('content-type'), 'image/jpeg'); assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(big), 'same bytes back');
    assert.equal((await serve.GET(new Request(origin), { params: Promise.resolve({ id: 'x'.repeat(43) }) })).status, 404);
    // ?ai=1: the same picture with the "made with AI" tag; the plain link stays untouched.
    {
      const { tagAiImage } = load('src/lib/ai-image-tag.ts');
      const seg = (m, body) => Buffer.concat([Buffer.from([0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
      const scan = Buffer.concat([seg(0xdb, Buffer.alloc(65, 3)), Buffer.from([0xff, 0xda, 1, 2, 3, 0xff, 0xd9])]);
      const jfif = seg(0xe0, Buffer.from('JFIF\0\x01\x01')), exif = seg(0xe1, Buffer.from('Exif\0\0abc')), oldXmp = seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<old/>')), icc = seg(0xe2, Buffer.from('ICC_PROFILE\0x'));
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, oldXmp, exif, icc, scan]);
      const saved = await ms.saveImage(1, jpg, 'j.jpg', origin);
      const fetchIt = async (q, m = 'GET') => serve[m](new Request(saved.url + q, { method: m }), { params: Promise.resolve({ id: saved.id }) });
      assert.ok(Buffer.from(await (await fetchIt('')).arrayBuffer()).equals(jpg));
      const res = await fetchIt('?ai=1'), out = Buffer.from(await res.arrayBuffer()), txt = out.toString('latin1');
      assert.equal(res.headers.get('content-length'), String(out.length)); assert.equal((await fetchIt('?ai=1', 'HEAD')).headers.get('content-length'), String(out.length));
      assert.equal(txt.split('digitalsourcetype/trainedAlgorithmicMedia').length, 2); assert.ok(!txt.includes('<old/>'));
      assert.ok(out.subarray(0, 2 + jfif.length + exif.length).equals(Buffer.concat([Buffer.from([0xff, 0xd8]), jfif, exif]))); assert.ok(out.subarray(-icc.length - scan.length).equals(Buffer.concat([icc, scan])));
      assert.ok(Buffer.from(tagAiImage(out, 'image/jpeg')).equals(out), 'tagging twice changes nothing');
      // PNG: a valid chunk after IHDR, the rest as it was. Broken files and other types come back unchanged.
      const zlib = require('node:zlib'), n = v => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
      const chunk = (t, d) => { const td = Buffer.concat([Buffer.from(t), d]); return Buffer.concat([n(d.length), td, n(zlib.crc32(td))]); };
      const head = Buffer.concat([png.subarray(0, 8), chunk('IHDR', Buffer.alloc(13, 1))]), tail = Buffer.concat([chunk('IDAT', Buffer.alloc(9, 2)), chunk('IEND', Buffer.alloc(0))]);
      const p2 = Buffer.from(tagAiImage(Buffer.concat([head, tail]), 'image/png')), mid = p2.subarray(head.length, p2.length - tail.length);
      assert.ok(p2.subarray(0, head.length).equals(head) && p2.subarray(-tail.length).equals(tail));
      assert.ok(mid.equals(chunk('iTXt', mid.subarray(8, -4)))); assert.ok(mid.includes('trainedAlgorithmicMedia'));
      assert.ok(Buffer.from(tagAiImage(p2, 'image/png')).equals(p2));
      for (const [b, m] of [[png, 'image/png'], [big, 'image/webp'], [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]), 'image/jpeg']]) assert.ok(Buffer.from(tagAiImage(b, m)).equals(b));
      await ms.deleteImage(1, saved.id);
    }
    // Not an image / no sign-in / bad link → refused, nothing stored.
    const before = sqlite.prepare('SELECT count(*) n FROM media_files').get().n;
    assert.equal((await auth.runAsUser(1, () => media.POST(post(Buffer.from('<html>hi</html>'))))).status, 400);
    assert.equal((await media.POST(post(png, '?t=sml_' + 'A'.repeat(43)))).status, 401);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM media_files').get().n, before);
    // Upload link: works without a session, for its owner, until it expires.
    const link = await ms.createUploadLink(2, origin);
    assert.match(link.page, /^https:\/\/site\.test\/tai-anh\?t=sml_/);
    const r2 = await media.POST(post(png, `?t=${link.token}`, 'p.png'));
    assert.equal(r2.status, 200); const img2 = (await r2.json()).image;
    assert.equal(sqlite.prepare('SELECT owner_user_id o FROM media_files WHERE id=?').get(img2.id).o, 2);
    sqlite.exec('UPDATE media_upload_links SET expires_at=0');
    assert.equal((await media.POST(post(png, `?t=${link.token}`))).status, 401, 'expired link');
    // Ids are per owner: user 2 cannot post user 1's image.
    assert.deepEqual(await ms.imageUrlsFor(1, [img.id], origin), [img.url]);
    await assert.rejects(ms.imageUrlsFor(2, [img.id], origin), /Không tìm thấy 1 ảnh/);
    // MCP: list + link tools, and publish_to_pages refuses someone else's image id.
    const m = load('src/lib/mcp-server.ts');
    const tool = async (owner, name, args) => (await m.handleRpc(owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, origin)).result;
    const listed = await tool(2, 'list_uploaded_images', {});
    assert.deepEqual(listed.structuredContent.images.map(i => i.id), [img2.id]);
    const made = await tool(1, 'create_image_upload_link', {});
    assert.equal(made.isError, false); assert.match(made.structuredContent.upload_page, /\/tai-anh\?t=sml_/);
    assert.ok(made.structuredContent.send_command.includes(made.structuredContent.post_url));
    assert.ok(made.structuredContent.if_blocked.includes(new URL(origin).host));
    const foreign = await tool(2, 'publish_to_pages', { page_ids: ['111'], message: 'x', image_ids: [img.id] });
    assert.equal(foreign.isError, true); assert.match(foreign.content[0].text, /Không tìm thấy/);
    // Delete (owner only) and expiry: gone from the public URL; expired pieces purged.
    await assert.rejects(ms.deleteImage(2, img.id), e => e.status === 404);
    sqlite.prepare('UPDATE media_files SET expires_at=0 WHERE id=?').run(img.id);
    assert.equal((await serve.GET(new Request(img.url), { params: Promise.resolve({ id: img.id }) })).status, 404);
    assert.ok(await ms.purgeExpired() >= 1);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM media_chunks WHERE file_id=?').get(img.id).n, 0);
    await ms.deleteImage(2, img2.id);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM media_files').get().n, 0);
  });
  await test('uploaded videos: link command, list, publish_to_pages video_ids (owner-scoped, one per post)', async () => {
    const m = load('src/lib/mcp-server.ts'), origin = 'https://site.test';
    const tool = async (owner, name, args) => (await m.handleRpc(owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, origin)).result;
    const data = r => JSON.parse(r.content[0].text);
    const link = data(await tool(1, 'create_video_upload_link', {}));
    assert.match(link.send_command, /https:\/\/site\.test\/api\/video\?t=sml_[A-Za-z0-9_-]{43}&u=\$U&size=\$S&part=\$i/);
    assert.equal(link.max_size_mb, 2048);
    const id = c => c.repeat(43), t = Math.floor(Date.now() / 1000);
    const add = sqlite.prepare("INSERT INTO media_videos VALUES (?,?,?,'video/mp4',5,?,?,?,'up')");
    add.run(id('a'), 1, 'a.mp4', 'ready', t, t + 999); add.run(id('b'), 1, 'b.mp4', 'uploading', t, t + 999);
    add.run(id('c'), 1, 'c.mp4', 'ready', t, t - 1); add.run(id('d'), 2, 'd.mp4', 'ready', t, t + 999);
    const { videos } = data(await tool(1, 'list_uploaded_videos', {}));
    assert.deepEqual(videos.map(v => [v.id, v.name, v.size, v.url]), [[id('a'), 'a.mp4', 5, `${origin}/api/video/${id('a')}.mp4`]]);
    const realFetch = global.fetch, realSnap = load('src/lib/insight-snapshots.ts').loadSnapshots, realCand = load('src/lib/insight-tokens.ts').loadCandidates;
    const sent = [];
    global.fetch = async (url, init) => { sent.push([String(url), String(init?.body ?? '')]); return Response.json({ id: '9', access_token: 'PT' }); };
    load('src/lib/insight-snapshots.ts').loadSnapshots = async () => ({ 't:1': { data: [{ id: '111' }] } });
    load('src/lib/insight-tokens.ts').loadCandidates = async () => [{ tokenId: 1, token: 'UT', label: 'T1', kind: 'user', type: 'user' }];
    try {
      const post = a => tool(1, 'publish_to_pages', { page_ids: ['111'], message: 'x', ...a });
      for (const a of [{ video_ids: [id('b')] }, { video_ids: [id('c')] }, { video_ids: [id('d')] }, { video_ids: ['bad'] },
        { video_ids: [id('a'), id('a')] }, { video_ids: [id('a')], video_url: 'https://x/y.mp4' }, { video_ids: [id('a')], image_urls: ['https://x/y.jpg'] }])
        assert.equal((await post(a)).isError, true, JSON.stringify(a));
      assert.equal(sent.length, 0, 'refused before calling Facebook');
      const ok = await post({ video_ids: [id('a')] });
      assert.equal(data(ok).results['111'].ok, true, ok.content[0].text);
      const v = sent.filter(([u]) => u.includes('/111/videos'));
      assert.equal(v.length, 1); assert.ok(decodeURIComponent(v[0].join(' ')).includes(`${origin}/api/video/${id('a')}.mp4`));
    } finally { global.fetch = realFetch; load('src/lib/insight-snapshots.ts').loadSnapshots = realSnap; load('src/lib/insight-tokens.ts').loadCandidates = realCand; }
  });
  await test('Thu nhập Trang: day range, sums, sources, odd answers, token fallback, MCP tool', async () => {
    const e = load('src/lib/page-earnings.ts'), m = load('src/lib/mcp-server.ts'), pr = load('src/lib/page-reach.ts');
    const now = new Date('2026-12-25T05:00:00Z'); // still 24/12 in Pacific time
    assert.deepEqual(e.earningsRange({}, now), { from: '2026-11-27', to: '2026-12-24' });
    assert.deepEqual(e.earningsRange({ days: '1' }, now), { from: '2026-12-24', to: '2026-12-24' });
    assert.deepEqual(e.earningsRange({ from: '2026-12-01', to: '2027-05-01' }, now), { from: '2026-12-01', to: '2026-12-24' });
    assert.equal(e.earningsRange({ from: '2026-09-26' }, now).to, '2026-12-24', 'exactly 90 days');
    for (const q of [{ days: 0 }, { days: 91 }, { days: 1.5 }, { days: 'x' }, { from: '2026-09-25' }, { from: '2026-02-30' }, { to: '2026-12-01' }, { from: '2026-12-10', to: '2026-12-01' }, { from: '2026-12-26' }, { days: 7, from: '2026-12-01' }])
      assert.throws(() => e.earningsRange(q, now), e.EarningsInputError, JSON.stringify(q));

    const range = { from: '2026-12-20', to: '2026-12-22' };
    const usd = n => ({ currency: 'USD', microAmount: n * 100 }); // live: 100,000,000 = 1 USD
    const end = d => `2026-12-${d}T08:00:00+0000`; // midnight Pacific closing day d-1
    const ok = values => ({ code: 200, body: JSON.stringify({ data: values ? [{ values }] : [] }) });
    const fail = (code, message, sub) => ({ code: 400, body: JSON.stringify({ error: { code, message, error_subcode: sub } }) });
    const realFetch = global.fetch, urls = [], used = [];
    let answer; // page token → the three batch items
    const realSaveCheck = async () => {
      const sn = load('src/lib/insight-snapshots.ts');
      await sn.saveSnapshots(1, 'earnings', [{ key: '1', data: { days: { '2026-12-20': 1.5 } } }]);
      assert.equal((await realSnap(1, 'earnings'))['1'].data.days['2026-12-20'], 1.5);
      assert.deepEqual(await realSnap(2, 'earnings'), {}, 'another user');
      await sn.deleteSnapshot(1, 'earnings', '1');
    };
    global.fetch = async (url, init) => {
      if (init?.method !== 'POST' && String(url).includes('/insights?')) return Response.json({ error: { code: 100, message: 'must be a valid insights metric' } }, { status: 400 });
      if (init?.method !== 'POST') return Response.json({ access_token: `P-${new URL(url).searchParams.get('access_token')}` });
      const f = new URLSearchParams(init.body), batch = JSON.parse(f.get('batch'));
      assert.ok(batch.every(b => b.method === 'GET'), 'reads only');
      urls.push(...batch.map(b => b.relative_url)); used.push(f.get('access_token'));
      return Response.json(answer(f.get('access_token')));
    };
    const cand = id => ({ tokenId: id, token: `U${id}`, label: `T${id}`, kind: 'user', fbId: null });
    const get = (ids = [901]) => e.fetchPageEarnings('111', ids.map(cand), range);
    const snaps = load('src/lib/insight-snapshots.ts'), toks = load('src/lib/insight-tokens.ts'), realSnap = snaps.loadSnapshots, realCand = toks.loadCandidates;
    try {
      pr.resetReachState();
      // 19/12 and 23/12 are outside the range; 22/12 is not published yet.
      const rows = [{ value: usd(9e6), end_time: end(20) }, { value: usd(1500000), end_time: end(21) }, { value: usd(250000), end_time: end(22) }, { value: usd(9e6), end_time: end(24) }];
      answer = () => [ok(rows), ok([{ value: 1, earning_source: 'reel', end_time: end(21) }, { value: 0.25, earning_source: 'reel', end_time: end(22) }, { value: usd(500000), earning_source: 'photo', end_time: end(21) }, { value: 0, end_time: end(22) }, { value: 9, earning_source: 'reel', end_time: end(24) }]), ok([{ value: 12, end_time: end(21) }, { value: 3, end_time: end(22) }])];
      const r = await get();
      assert.equal(r.ok, true); assert.equal(r.total, 1.75); assert.equal(r.currency, 'USD'); assert.equal(r.via, 'T901');
      assert.deepEqual(r.daily, [{ date: '2026-12-20', amount: 1.5 }, { date: '2026-12-21', amount: 0.25 }, { date: '2026-12-22', amount: null }]);
      assert.deepEqual(r.bySource, { reel: 1.25, photo: 0.5 });
      assert.deepEqual([r.approximate.total, r.approximate.unit], [15, null]);
      assert.match(r.notes.join(), /lệch với tổng/, 'the second metric disagrees');
      assert.equal(urls.length, 3); assert.match(urls[1], /breakdown=earning_source/);
      const w = new URLSearchParams(urls[0].split('?')[1]);
      assert.ok(+w.get('since') < Date.parse(end(20)) / 1000 && +w.get('until') - w.get('since') === 5 * 86400 && +w.get('until') > Date.parse(end(23)) / 1000);

      // A split we cannot read in full, or a refused one, keeps the total.
      answer = () => [ok(rows), ok([{ value: 1.5, end_time: end(21) }]), fail(100, 'bad metric')];
      const odd1 = await get(); assert.equal(odd1.bySource, null); assert.equal(odd1.total, 1.75); assert.equal(odd1.approximate, null); assert.match(odd1.notes.join(), /dạng lạ/);
      answer = () => [ok(rows), fail(100, 'bad breakdown'), ok()];
      const noSplit = await get(); assert.equal(noSplit.total, 1.75); assert.equal(noSplit.bySource, null); assert.match(noSplit.notes.join(), /theo nguồn: bad breakdown/);
      // Real answers of 21–25/12/2026: both metrics agree at 100,000,000 per USD.
      answer = () => [ok([{ value: { currency: 'USD', microAmount: 1683004900 }, end_time: end(22) }]), ok(), ok([{ value: 16.830049, end_time: end(22) }])];
      const real = await get(); assert.equal(real.total, 16.830049); assert.doesNotMatch(real.notes.join(), /lệch|USD, hãy/);

      // Zero, nothing at all, unknown shape, two currencies, metric refused: never a made-up amount.
      answer = () => [ok([{ value: usd(0), end_time: end(21) }]), ok(), ok()];
      const zero = await get(); assert.equal(zero.total, 0); assert.match(zero.notes.join(), /chưa biết Trang đã bật/);
      answer = () => [ok(), ok(), ok()];
      const none = await get(); assert.equal(none.total, null); assert.equal(none.daysWithData, 0);
      answer = () => [ok([{ value: 7, end_time: end(21) }, { value: usd(1e6), end_time: end(22) }]), ok(), ok()];
      const odd = await get(); assert.equal(odd.total, 1); assert.equal(odd.daily[0].amount, null); assert.match(odd.notes.join(), /dạng lạ/);
      answer = () => [ok([{ value: usd(1e6), end_time: end(21) }, { value: { currency: 'EUR', microAmount: 1e8 }, end_time: end(22) }]), ok(), ok()];
      const two = await get(); assert.equal(two.total, null); assert.equal(two.currency, null); assert.match(two.notes.join(), /USD, EUR/);
      answer = () => [fail(100, 'must be a valid insights metric'), fail(100, 'x'), ok([{ value: 4, end_time: end(21) }])];
      const refused = await get(); assert.equal(refused.total, null); assert.equal(refused.approximate.total, 4); assert.match(refused.notes.join(), /không trả thu nhập/);

      // The first token lacks the permission → the second one answers; nobody has it → an error.
      pr.resetReachState(); used.length = 0;
      answer = t => (t === 'P-U901' ? [fail(200, 'no perm'), fail(200, 'no perm'), fail(200, 'no perm')] : [ok(rows), ok(), ok()]);
      assert.equal((await get([901, 902])).via, 'T902'); assert.deepEqual(used, ['P-U901', 'P-U902']);
      answer = () => [fail(200, 'no perm'), ok(), ok()];
      const denied = await get(); assert.equal(denied.ok, false); assert.match(denied.error, /thiếu quyền/);
      answer = () => [fail(4, 'limit'), ok(), ok()];
      assert.match((await get()).error, /giới hạn/);
      assert.equal((await get([])).ok, false);

      // The "Thu nhập" tab: 90 days of many pages in one Graph call, only days that earned something.
      pr.resetReachState(); urls.length = 0; used.length = 0;
      const one = realAnswer => { answer = () => urls.slice(-realAnswer.length).map((_, i) => realAnswer[i]); };
      const pageTok = i => ({ tokenId: 950 + i, token: `P${i}`, label: `T${i}`, kind: 'page', fbId: String(i) });
      one([ok([{ value: usd(0), end_time: end(20) }, ...rows.slice(1, 3)]), ok(), ok([{ value: 'x', end_time: end(21) }]), fail(100, 'must be a valid insights metric')]);
      const many = await e.fetchEarningsDays([1, 2, 3, 4].map(i => ({ pageId: String(i), candidates: [pageTok(i)] })).concat({ pageId: '5', candidates: [] }), now);
      assert.deepEqual(many['1'], { from: '2026-09-26', to: '2026-12-24', currency: 'USD', days: { '2026-12-20': 1.5, '2026-12-21': 0.25 }, problem: null });
      assert.match(many['2'].problem, /không trả số nào/); assert.match(many['3'].problem, /dạng lạ/);
      assert.match(many['4'].error, /#100/); assert.match(many['5'].error, /Không có token/);
      assert.equal(used.length, 1); assert.equal(urls.length, 4);
      const lw = new URLSearchParams(urls[0].split('?')[1]); assert.ok(+lw.get('until') - lw.get('since') <= 93 * 86400);
      await realSaveCheck();

      // The tool: only the caller's own pages and tokens; bad input is refused before any call.
      pr.resetReachState();
      answer = () => [ok(rows), ok(), ok()];
      snaps.loadSnapshots = async o => (o === 1 ? { 't:901': { data: [{ id: '111' }] } } : {});
      toks.loadCandidates = async (_o, ids) => ids.map(cand);
      const tool = async (owner, args) => (await m.handleRpc(owner, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_page_earnings', arguments: args } }, 'https://site.test')).result;
      const got = (await tool(1, { page_ids: ['111', '222'], from: range.from, to: range.to })).structuredContent;
      assert.equal(got.results['111'].total, 1.75); assert.equal(got.results['222'].ok, false); assert.equal(got.timezone, 'America/Los_Angeles');
      const before = used.length;
      assert.equal((await tool(2, { page_ids: ['111'] })).structuredContent.results['111'].ok, false, 'another user');
      for (const args of [{}, { page_ids: [] }, { page_ids: ['abc'] }, { page_ids: ['111'], days: 500 }, { page_ids: ['111'], from: 'x' }, { page_ids: Array.from({ length: 11 }, (_, i) => `${i + 1}`) }])
        assert.equal((await tool(1, args)).isError, true, JSON.stringify(args));
      assert.equal(used.length, before);
    } finally { global.fetch = realFetch; snaps.loadSnapshots = realSnap; toks.loadCandidates = realCand; pr.resetReachState(); }
  });
  await test('delete uploaded video: owner only, waits until Facebook has the file on every Page', async () => {
    const m = load('src/lib/mcp-server.ts'), vs = load('src/lib/video-store.ts'), pp = load('src/lib/page-publish.ts');
    const id = c => c.repeat(43), t = Math.floor(Date.now() / 1000);
    sqlite.prepare("INSERT INTO media_videos VALUES (?,1,'v.mp4','video/mp4',5,'ready',?,?,'up')").run(id('e'), t, t + 999);
    const asked = [], store = { fetch: async (u, i) => { asked.push([u, i.method]); return Response.json({ ok: true }); } };
    await assert.rejects(vs.deleteVideo(2, id('e'), store), e => e.status === 404);
    await assert.rejects(vs.deleteVideo(1, 'bad', store), e => e.status === 400);
    await assert.rejects(vs.deleteVideo(1, id('e'), null), e => e.status === 503);
    assert.equal(asked.length, 0);
    await assert.rejects(vs.deleteVideo(1, id('e'), { fetch: async () => new Response('', { status: 500 }) }), e => e.status === 502);
    assert.deepEqual(await vs.deleteVideo(1, id('e'), store), { ok: true, id: id('e'), name: 'v.mp4', freedBytes: 5 });
    assert.deepEqual(asked, [[`https://video-store/internal/delete?id=${id('e')}`, 'POST']]);
    // The tool: nothing is deleted while one Page's video is still processing.
    const snaps = load('src/lib/insight-snapshots.ts'), toks = load('src/lib/insight-tokens.ts');
    const realFetch = global.fetch, realSnap = snaps.loadSnapshots, realCand = toks.loadCandidates;
    const state = { 71: 'ready', 72: 'processing' };
    global.fetch = async url => { const v = /\/(7\d)\?fields=status/.exec(String(url)); return Response.json(v ? { status: { video_status: state[v[1]] } } : { access_token: 'PT' }); };
    toks.loadCandidates = async () => [{ tokenId: 77, token: 'UT', label: 'T1', kind: 'user', type: 'user' }];
    snaps.loadSnapshots = async () => ({ 't:77': { data: [{ id: '111' }, { id: '222' }] } });
    try {
      const del = async posts => (await m.handleRpc(1, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delete_uploaded_video', arguments: { id: id('e'), posts } } }, 'https://site.test')).result;
      const both = [{ page_id: '111', video_id: '71' }, { page_id: '222', video_id: '72' }];
      const wait = (await del(both)).structuredContent;
      assert.equal(wait.deleted, false); assert.deepEqual(wait.posts.map(p => p.ready), [true, false]);
      const noToken = (await del([{ page_id: '999', video_id: '71' }])).structuredContent;
      assert.equal(noToken.deleted, false, 'cannot check = not deleted');
      for (const posts of ['x', [{ page_id: '111' }], [null]]) assert.equal((await del(posts)).isError, true);
      state[72] = 'ready';
      assert.match((await del(both)).content[0].text, /Cloudflare/, 'all ready: goes on to the store (not bound in tests)');
      assert.equal((await pp.pageVideoStatus('111', '71', [])).ready, false);
    } finally { global.fetch = realFetch; snaps.loadSnapshots = realSnap; toks.loadCandidates = realCand; }
    sqlite.prepare('DELETE FROM media_videos WHERE id=?').run(id('e'));
  });
  await test('compose_post_image: input checks, allowed hosts, saved for its owner, composer errors', async () => {
    const pi = load('src/lib/post-image.ts'), ms = load('src/lib/media-store.ts'), m = load('src/lib/mcp-server.ts');
    const origin = 'https://site.test', url = 'https://upload.wikimedia.org/a/b.jpg';
    const good = { layout: 'single', photos: [{ url }], headline: '31 & 10', subline: 'Có phải ngôi sao?', credit: '© Ai đó', filename: 'x/reaves.png' };
    const spec = pi.checkPostImage(good);
    assert.deepEqual(spec.photos, [{ url, focus_x: 0.5, focus_y: 0.3 }]);
    for (const u of ['http://upload.wikimedia.org/a.jpg', 'https://upload.wikimedia.org.evil.com/a.jpg', 'https://evil.com/?upload.wikimedia.org', 'https://u:p@upload.wikimedia.org/a.jpg', 'https://upload.wikimedia.org:8443/a.jpg', 'https://127.0.0.1/a.jpg', 'x', null])
      assert.throws(() => pi.checkPostImage({ ...good, photos: [{ url: u }] }), /chỉ nhận link/, String(u));
    for (const [patch, re] of [[{ layout: 'grid' }, /layout/], [{ layout: 'split' }, /đúng 2 ảnh/], [{ photos: [{ url }, { url }] }, /đúng 1 ảnh/], [{ headline: ' ' }, /Thiếu headline/], [{ headline: 'WOW 🔥' }, /không vẽ được/], [{ photos: [{ url, focus_x: 1.2 }] }, /focus_x/]])
      assert.throws(() => pi.checkPostImage({ ...good, ...patch }), re);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 1)]);
    let sent;
    const out = await pi.composePostImage(1, good, origin, { fetch: async (_u, init) => { sent = JSON.parse(init.body); return new Response(jpg); } });
    assert.equal(sent.headline, '31 & 10');
    assert.deepEqual(out, { id: out.id, url: `${origin}/api/media/${out.id}`, width: 1080, height: 1080, size: 304 });
    const listed = await ms.listImages(1, origin);
    assert.equal(listed[0].id, out.id); assert.equal(listed[0].name, 'x-reaves.jpg');
    assert.deepEqual(await ms.imageUrlsFor(1, [out.id], origin), [out.url]);
    await assert.rejects(ms.imageUrlsFor(2, [out.id], origin));
    await assert.rejects(pi.composePostImage(1, good, origin, { fetch: async () => Response.json({ error: 'Ảnh gốc quá lớn' }, { status: 400 }) }), /quá lớn/);
    await assert.rejects(pi.composePostImage(1, good, origin, { fetch: async () => new Response('x', { status: 500 }) }), /đang lỗi/);
    assert.equal((await ms.listImages(1, origin)).length, 1, 'failures store nothing');
    const r = (await m.handleRpc(1, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'compose_post_image', arguments: { ...good, photos: [] } } }, origin)).result;
    assert.equal(r.isError, true);
    await ms.deleteImage(1, out.id);
  });
  console.log(`${passed} browser integration scenarios passed (isolated in-memory SQLite).`);
  sqlite.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
