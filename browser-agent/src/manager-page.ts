// The Browser Manager page (served by manager.ts on 127.0.0.1 only). Self-contained:
// no external fonts/scripts. The inline script avoids template literals on purpose.
export const MANAGER_HTML = String.raw`<!doctype html>
<html lang="vi" translate="no">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="google" content="notranslate">
<title>Browser Manager</title>
<style>
:root { --bg:#f3f5f7; --paper:#fff; --bg2:#eef1f4; --ink:#172033; --muted:#5b6475; --line:#e1e5ea; --accent:#0f7b5f; --accent-soft:rgba(15,123,95,.1); --warn:#a15c07; --warn-soft:rgba(161,92,7,.12); --danger:#b42318; --danger-soft:rgba(180,35,24,.08); --shot:#0f1217; --shadow:0 1px 2px rgba(23,32,51,.06),0 8px 24px rgba(23,32,51,.06); color-scheme: light; }
@media (prefers-color-scheme: dark) { :root { --bg:#15181d; --paper:#1c2027; --bg2:#222730; --ink:#e7eaee; --muted:#9aa3b2; --line:#2a303a; --accent:#34b98f; --accent-soft:rgba(52,185,143,.14); --warn:#e0a345; --warn-soft:rgba(224,163,69,.14); --danger:#f0796f; --danger-soft:rgba(240,121,111,.12); --shot:#0b0d11; --shadow:0 1px 2px rgba(0,0,0,.3); color-scheme: dark; } }
* { box-sizing: border-box; }
[hidden] { display:none !important; }
body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif; }
header { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:14px; flex-wrap:wrap; padding:14px 22px; background:color-mix(in srgb,var(--bg) 88%,transparent); backdrop-filter:blur(8px); border-bottom:1px solid var(--line); }
h1 { font-size:18px; font-weight:650; margin:0; letter-spacing:-.2px; }
.count { display:inline-flex; align-items:center; gap:8px; padding:5px 12px; border-radius:999px; background:var(--paper); border:1px solid var(--line); font-size:13px; }
.count b { font-variant-numeric:tabular-nums; }
.dot { width:8px; height:8px; border-radius:50%; background:var(--muted); flex:none; }
.live .dot, .dot.on { background:var(--accent); animation:pulse 1.8s ease-out infinite; }
@keyframes pulse { 0% { box-shadow:0 0 0 0 var(--accent-soft); } 100% { box-shadow:0 0 0 8px transparent; } }
@media (prefers-reduced-motion: reduce) { .dot { animation:none !important; } }
.spacer { flex:1; }
.seg { display:inline-flex; padding:3px; gap:2px; background:var(--bg2); border:1px solid var(--line); border-radius:9px; }
.seg button { border:0; background:transparent; color:var(--muted); font:inherit; font-size:12.5px; padding:5px 11px; border-radius:7px; cursor:pointer; min-height:30px; }
.seg button[aria-pressed="true"] { background:var(--paper); color:var(--ink); box-shadow:0 1px 2px rgba(0,0,0,.12); }
.btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; min-height:34px; padding:0 13px; border:1px solid var(--line); border-radius:8px; background:var(--paper); color:var(--ink); font:inherit; font-size:13px; font-weight:550; cursor:pointer; transition:background .15s,border-color .15s; }
.btn:hover:not(:disabled) { background:var(--bg2); }
.btn:focus-visible, .seg button:focus-visible, .shot:focus-visible { outline:none; box-shadow:0 0 0 3px var(--accent-soft), 0 0 0 1px var(--accent); }
.btn:disabled { opacity:.5; cursor:default; }
.btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
.btn.primary:hover:not(:disabled) { filter:brightness(1.08); background:var(--accent); }
.btn.danger { color:var(--danger); }
.btn.danger:hover:not(:disabled) { background:var(--danger-soft); }
main { padding:20px 22px 40px; }
.grid { display:grid; gap:16px; grid-template-columns:repeat(auto-fill,minmax(var(--tile,380px),1fr)); }
.tile { display:flex; flex-direction:column; background:var(--paper); border:1px solid var(--line); border-radius:12px; overflow:hidden; box-shadow:var(--shadow); }
.tile.warn { border-color:color-mix(in srgb,var(--warn) 55%,var(--line)); }
.top { display:flex; align-items:center; gap:8px; padding:9px 12px; min-width:0; }
.top b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13.5px; }
.tag { flex:none; margin-left:auto; font-size:11px; font-weight:600; padding:2px 8px; border-radius:6px; background:var(--accent-soft); color:var(--accent); }
.tag.warn { background:var(--warn-soft); color:var(--warn); }
.tag.muted { background:var(--bg2); color:var(--muted); }
.shot { position:relative; display:block; width:100%; aspect-ratio:16/9; padding:0; border:0; background:var(--shot); cursor:pointer; overflow:hidden; }
.shot img { width:100%; height:100%; object-fit:contain; display:block; }
.shot .hint { position:absolute; inset:auto 8px 8px auto; padding:4px 9px; border-radius:6px; background:rgba(0,0,0,.62); color:#fff; font-size:11.5px; opacity:0; transition:opacity .15s; }
.shot:hover .hint, .shot:focus-visible .hint { opacity:1; }
.shot .wait { position:absolute; inset:0; display:grid; place-items:center; color:#8a93a3; font-size:12px; }
.stale { position:absolute; left:8px; top:8px; padding:2px 8px; border-radius:6px; background:rgba(0,0,0,.6); color:#fff; font-size:11px; }
.foot { display:flex; align-items:center; gap:8px; padding:9px 12px; border-top:1px solid var(--line); }
.task { flex:1; min-width:0; font-size:12px; color:var(--muted); }
.task div { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.task .msg { color:var(--ink); opacity:.85; }
.task .msg.ok { color:var(--accent); opacity:1; font-weight:550; }
.task .msg.err { color:var(--danger); opacity:1; font-weight:550; white-space:normal; }
.task .bar { height:4px; margin-top:5px; border-radius:3px; background:var(--bg2); overflow:hidden; }
.task .bar span { display:block; height:100%; background:var(--accent); transition:width .4s; }
.foot .btn { min-height:30px; padding:0 10px; font-size:12px; }
.empty { display:grid; place-items:center; gap:6px; text-align:center; padding:90px 20px; color:var(--muted); }
.empty b { color:var(--ink); font-size:15px; }
.arr { display:inline-flex; align-items:center; gap:8px; flex-wrap:wrap; }
.check { display:inline-flex; align-items:center; gap:6px; font-size:13px; color:var(--muted); cursor:pointer; user-select:none; }
.check input { width:16px; height:16px; accent-color:var(--accent); cursor:pointer; }
.toast { position:fixed; right:18px; bottom:18px; padding:9px 14px; border-radius:9px; background:var(--ink); color:var(--paper); font-size:13px; box-shadow:var(--shadow); opacity:0; transform:translateY(6px); transition:opacity .2s, transform .2s; pointer-events:none; }
.toast.show { opacity:1; transform:none; }
@media (prefers-reduced-motion: reduce) { .toast { transition:none; } }
/* Docked as the left column next to the tiled browsers: a compact list (the real windows are right there). */
@media (max-width: 640px) {
  header { padding:10px 12px; gap:8px; }
  h1 { font-size:16px; flex-basis:100%; }
  #sizes { display:none; }
  .arr { gap:6px; }
  .seg button { padding:4px 8px; min-height:28px; }
  .btn { min-height:30px; padding:0 10px; }
  main { padding:10px 12px 24px; }
  .grid { grid-template-columns:1fr !important; gap:8px; }
  .shot { display:none; }
  .tile { border-radius:10px; box-shadow:none; }
  .top { padding:8px 10px; }
  .foot { padding:6px 10px 8px; flex-wrap:wrap; border-top:0; }
  .task { flex-basis:100%; }
  .empty { padding:40px 8px; }
}
/* "Gom vào bảng": this page is a big window; the list is the left column and the real browser
   windows are held in the dark stage on the right by the agent (src/glue.ts). */
.stage { display:none; }
body.docked { display:grid; grid-template-columns:340px minmax(0,1fr); height:100vh; overflow:hidden; }
body.docked .side { overflow:auto; border-right:1px solid var(--line); }
body.docked .stage { display:grid; place-items:center; background:var(--shot); text-align:center; }
.stage-hint { display:grid; gap:6px; max-width:420px; padding:24px; color:#8a93a3; font-size:13px; }
.stage-hint b { color:#d5dae1; font-size:15px; font-weight:600; }
body.docked header { padding:10px 12px; gap:8px; }
body.docked h1 { font-size:16px; flex-basis:100%; }
body.docked #sizes { display:none; }
body.docked .arr { gap:6px; }
body.docked .seg button { padding:4px 8px; min-height:28px; }
body.docked .btn { min-height:30px; padding:0 10px; }
body.docked main { padding:10px 12px 24px; }
body.docked .grid { grid-template-columns:1fr !important; gap:8px; }
body.docked .shot { display:none; }
body.docked .tile { border-radius:10px; box-shadow:none; }
body.docked .top { padding:8px 10px; }
body.docked .foot { padding:6px 10px 8px; flex-wrap:wrap; border-top:0; }
body.docked .task { flex-basis:100%; }
body.docked .empty { padding:40px 8px; }
.banner { margin:0 0 16px; padding:10px 14px; border-radius:9px; background:var(--warn-soft); color:var(--warn); font-size:13px; display:none; }
</style>
</head>
<body class="docked">
<div class="side" id="side">
<header>
  <h1>Browser Manager</h1>
  <span class="count" id="count"><span class="dot"></span><span><b id="used">0</b>/<span id="max">–</span> luồng</span><span id="opening"></span></span>
  <span class="spacer"></span>
  <div class="arr" role="group" aria-label="Sắp xếp cửa sổ trình duyệt">
    <button class="btn primary" id="arrange" disabled title="Xếp lại các trình duyệt thành lưới gọn trong bảng và đưa lên trên">Xếp lại</button>
    <div class="seg" role="group" aria-label="Số cột khi sắp xếp" id="cols">
      <button data-cols="0">Tự động</button><button data-cols="2">2 cột</button><button data-cols="3">3 cột</button><button data-cols="4">4 cột</button>
    </div>
    <label class="check" title="Bật: các trình duyệt nằm gọn trong bảng này, đi theo bảng, không nhảy ra ngoài. Tắt: thành cửa sổ rời như bình thường."><input type="checkbox" id="auto">Gom vào bảng</label>
  </div>
  <div class="seg" role="group" aria-label="Cỡ ô xem trước" id="sizes">
    <button data-size="280px">Nhỏ</button><button data-size="380px">Vừa</button><button data-size="560px">Lớn</button><button data-size="760px">Rất lớn</button>
  </div>
  <button class="btn danger" id="closeAll" disabled>Đóng tất cả</button>
</header>
<main>
  <div class="banner" id="banner" role="alert">Mất kết nối với chương trình Social Manager Browser. Đang thử lại…</div>
  <div class="grid" id="grid" aria-live="polite"></div>
  <div class="empty" id="empty" hidden><b>Chưa có trình duyệt nào đang mở</b><span>Mở trình duyệt, Đăng bài, Ẩn bài hay Lướt feed từ trang quản lý TikTok: các trình duyệt sẽ tự vào bảng này.</span></div>
</main>
</div>
<section class="stage" id="stage" aria-label="Vùng trình duyệt"><div class="stage-hint"><b>Các trình duyệt đang mở nằm gọn ở đây</b><span>Mở trình duyệt, Đăng bài, Ẩn bài hay Lướt feed từ trang quản lý TikTok: cửa sổ sẽ tự vào vùng này. Kéo hay đổi cỡ bảng thì cả cụm đi theo.</span></div></section>
<script>
(function () {
  var token = new URLSearchParams(location.search).get('t') || '';
  var q = '?t=' + encodeURIComponent(token);
  var grid = document.getElementById('grid'), empty = document.getElementById('empty');
  var tiles = {}, shotUrls = {}, shotAt = {}, busy = {};
  var STATUS = { starting: 'Đang mở', open: 'Đã mở', logged_in: 'Đã đăng nhập', unverified: 'Chưa xác minh', needs_verification: 'Cần xác minh', wrong_account: 'Nhầm tài khoản', closed: 'Đã đóng' };
  var KIND = { open: 'Mở trình duyệt', hide: 'Ẩn bài', post: 'Đăng video', feed: 'Lướt feed', rename: 'Đổi username', password: 'Đổi mật khẩu', rewards: 'Kiểm tra Creator Rewards', register: 'Đăng ký tài khoản (giải captcha khi nó hiện)' };
  var STEP = { window: 'Đang mở trình duyệt', login: 'Đang đăng nhập', open: 'Mở trang đăng', queue: 'Chờ lượt tải lên (cùng proxy)', file: 'Chọn video', caption: 'Điền caption', schedule: 'Đặt lịch', upload: 'Đang tải lên', submit: 'Bấm Đăng', confirm: 'Chờ TikTok xác nhận' };
  var ERR = { PROXY_AUTH: 'Proxy từ chối đăng nhập: hết hạn hoặc sai username/mật khẩu', PROXY_DOWN: 'Máy chủ proxy không phản hồi', REWARDS_MANUAL: 'Chưa đăng nhập được nên chưa xem được Creator Rewards', REWARDS_FAILED: 'Không đọc được trạng thái Creator Rewards', FOLDER_EMPTY: 'Thư mục hết video chưa đăng', FOLDER_INVALID: 'Thư mục không hợp lệ', FILE_MISSING: 'Không còn file đã chọn trong thư mục', FILE_USED: 'File đã chọn đã đăng rồi', UPLOAD_FAILED: 'TikTok không nhận video (tải lên thất bại)', POST_MANUAL: 'Chưa đăng được (cần đăng nhập/xác minh hoặc TikTok đổi giao diện)', POST_UNKNOWN: 'Đã bấm Đăng nhưng không rõ kết quả', POST_SCHEDULE_MANUAL: 'Không đặt được lịch đăng', WRONG_PASSWORD: 'Sai mật khẩu', PROXY_FAILED: 'Proxy lỗi', BROWSER_FAILED: 'Trình duyệt lỗi', INTERRUPTED: 'Đã dừng', PROFILE_BUSY: 'Hồ sơ đang bận', HIDE_MANUAL: 'Cần đăng nhập để ẩn bài', HIDE_FAILED: 'Ẩn bài chưa xong', FEED_MANUAL: 'Cần đăng nhập để lướt feed', FEED_FAILED: 'Lướt feed bị lỗi', RENAME_TAKEN: 'Username đã có người dùng (đã thử thêm số)', RENAME_LIMIT: 'TikTok chỉ cho đổi username 30 ngày một lần', RENAME_FAILED: 'Không đổi được username', PASSWORD_FAILED: 'TikTok không đổi mật khẩu (mật khẩu cũ vẫn dùng được)', PASSWORD_UNKNOWN: 'Đã gửi đổi mật khẩu nhưng chưa thấy xác nhận', PASSWORD_NO_MAIL: 'Không đọc được mã email để đổi mật khẩu' };
  function errText(code) { return ERR[code] || code || 'Lỗi'; }
  // How the last post / hide / feed in this window ended.
  function lastText(l, now) {
    var when = ' · ' + ago(now - l.at) + ' trước';
    if (l.kind === 'post') {
      var count = l.total ? (l.posted || 0) + '/' + l.total + ' video' : '';
      if (l.ok) return 'Đã đăng ' + count + when;
      return 'Lỗi: ' + errText(l.error) + (l.total ? ' · đã đăng ' + count : '') + when;
    }
    if (l.kind === 'hide') return (l.ok ? 'Đã ẩn xong' : 'Lỗi: ' + errText(l.error)) + (l.hide ? ' · ' + l.hide.changed + ' bài đã ẩn' : '') + when;
    if (l.kind === 'password') return (l.ok ? 'Đã đổi mật khẩu' : 'Lỗi: ' + errText(l.error)) + when;
    if (l.kind === 'rewards') return (l.ok ? l.text : 'Lỗi: ' + errText(l.error)) + when;
    if (l.kind === 'rename') return (l.ok ? 'Đã đổi username thành @' + l.handle : 'Lỗi: ' + errText(l.error)) + when;
    if (l.kind === 'feed') return (l.ok ? 'Lướt xong' : 'Lỗi: ' + errText(l.error)) + (l.feed ? ' · xem ' + l.feed.watched + ', tim ' + l.feed.liked : '') + when;
    return (l.ok ? 'Xong' : 'Lỗi: ' + errText(l.error)) + when;
  }
  var WARN = ['needs_verification', 'wrong_account', 'unverified'];

  // Tile size (remembered on this PC).
  var size = '380px';
  try { size = localStorage.getItem('bm-size') || size; } catch (e) {}
  function setSize(v) { size = v; document.documentElement.style.setProperty('--tile', v); document.querySelectorAll('#sizes button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.size === v)); }); try { localStorage.setItem('bm-size', v); } catch (e) {} }
  document.querySelectorAll('#sizes button').forEach(function (b) { b.onclick = function () { setSize(b.dataset.size); }; });
  setSize(size);

  // Arranging the real browser windows (settings live in the agent, on this PC).
  var toastEl = document.createElement('div'); toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); document.body.append(toastEl);
  var toastTimer;
  function toast(text) { toastEl.textContent = text; toastEl.className = 'toast show'; clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.className = 'toast'; }, 2600); }
  var arrange = { auto: true, cols: 0 };
  // Where the stage starts (the list column's width in screen pixels), for the agent that holds
  // the browser windows in it. Re-sent now and then (the agent may have restarted).
  var lastW = -1, ticks = 0;
  function reportStage() {
    if (!document.body.classList.contains('docked')) return;
    var w = Math.round(document.getElementById('side').getBoundingClientRect().width * (window.devicePixelRatio || 1));
    if (w === lastW) return;
    lastW = w;
    fetch('/api/stage' + q + '&w=' + w, { method: 'POST' }).catch(function () { lastW = -1; });
  }
  window.addEventListener('resize', reportStage);
  function showArrange() {
    document.querySelectorAll('#cols button').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.dataset.cols) === arrange.cols)); });
    document.getElementById('auto').checked = arrange.auto;
    document.body.classList.toggle('docked', !!arrange.auto);
    lastW = -1; reportStage();
  }
  function sendArrange(params) {
    var btn = document.getElementById('arrange'); btn.disabled = true; btn.textContent = 'Đang xếp…';
    return fetch('/api/arrange' + q + params, { method: 'POST' }).then(function (r) { return r.ok ? r.json() : null; }, function () { return null; }).then(function (r) {
      btn.textContent = 'Xếp lại'; btn.disabled = !Object.keys(tiles).length;
      if (!r) { toast('Không sắp xếp được cửa sổ'); return; }
      arrange = { auto: r.auto, cols: r.cols }; showArrange();
      toast(!r.auto ? 'Đã tắt gom vào bảng: trình duyệt thành cửa sổ rời' : r.arranged ? 'Đã gom ' + r.arranged + ' trình duyệt vào bảng' : 'Chưa có trình duyệt nào đang mở');
    });
  }
  fetch('/api/arrange' + q, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (s) { if (s) { arrange = s; showArrange(); } }).catch(function () {});
  document.getElementById('arrange').onclick = function () { sendArrange(''); };
  document.querySelectorAll('#cols button').forEach(function (b) { b.onclick = function () { sendArrange('&cols=' + b.dataset.cols); }; });
  document.getElementById('auto').onchange = function () { sendArrange('&auto=' + (this.checked ? '1' : '0')); };

  function ago(ms) { var s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + 's'; if (s < 3600) return Math.floor(s / 60) + ' phút'; return Math.floor(s / 3600) + ' giờ ' + Math.floor((s % 3600) / 60) + ' phút'; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function post(path) { return fetch(path + q, { method: 'POST' }).then(function (r) { return r.ok ? r.json() : {}; }, function () { return {}; }); }

  function build(t) {
    var root = el('article', 'tile'), top = el('div', 'top'), dot = el('span', 'dot'), name = el('b'), tag = el('span', 'tag');
    top.append(dot, name, tag);
    var shot = el('button', 'shot'); shot.type = 'button';
    var img = el('img'); img.alt = ''; img.hidden = true;
    var wait = el('span', 'wait', 'Đang chụp màn hình…'), stale = el('span', 'stale', 'Ảnh cũ'); stale.hidden = true;
    shot.append(img, wait, stale, el('span', 'hint', 'Bấm để mở cửa sổ'));
    var foot = el('div', 'foot'), task = el('div', 'task'), line1 = el('div'), line2 = el('div', 'msg'), bar = el('div', 'bar'), fill = el('span');
    bar.append(fill); bar.hidden = true;
    task.append(line1, line2, bar);
    var focus = el('button', 'btn', 'Mở cửa sổ'), close = el('button', 'btn danger', 'Đóng');
    foot.append(task, focus, close);
    root.append(top, shot, foot);
    function bring() {
      focus.disabled = true;
      post('/api/focus/' + t.profileId).then(function (r) { focus.disabled = false; if (!r.ok) { focus.textContent = 'Không tìm thấy cửa sổ'; setTimeout(function () { focus.textContent = 'Mở cửa sổ'; }, 2500); } });
    }
    shot.onclick = bring; focus.onclick = bring;
    close.onclick = function () {
      if (!confirm('Đóng trình duyệt của @' + name.textContent.replace(/^@/, '') + '? Việc đang chạy trong cửa sổ này sẽ dừng.')) return;
      close.disabled = true; close.textContent = 'Đang đóng…';
      post('/api/close/' + t.profileId).then(refresh);
    };
    return { root: root, dot: dot, name: name, tag: tag, img: img, wait: wait, stale: stale, line1: line1, line2: line2, bar: bar, fill: fill, shot: shot };
  }

  function update(view, t, now) {
    view.name.textContent = '@' + t.username;
    view.shot.setAttribute('aria-label', 'Mở cửa sổ của @' + t.username);
    view.tag.textContent = STATUS[t.status] || t.status;
    var warn = WARN.indexOf(t.status) >= 0;
    view.tag.className = 'tag' + (warn ? ' warn' : t.status === 'starting' ? ' muted' : '');
    view.root.className = 'tile' + (warn ? ' warn' : '');
    view.dot.className = 'dot' + (t.job ? ' on' : '');
    view.line2.className = 'msg'; view.bar.hidden = true;
    if (t.job) {
      var text = KIND[t.job.kind] || t.job.kind, detail = '';
      var p = t.job.post;
      if (p) {
        // "Đăng video 2/3 · 1 phút" / "Đang tải lên 35% · đã đăng 1"
        text = 'Đăng video ' + Math.max(1, p.video || 1) + '/' + p.total;
        detail = (STEP[p.step] || 'Đang đăng') + (p.step === 'upload' && typeof p.upload === 'number' ? ' ' + p.upload + '%' : '') + (p.posted ? ' · đã đăng ' + p.posted : '');
        if (p.step === 'upload' && typeof p.upload === 'number') { view.bar.hidden = false; view.fill.style.width = Math.max(2, Math.min(100, p.upload)) + '%'; }
      }
      if (t.job.hide) { text += ' · ' + t.job.hide.changed + ' đã ẩn · ' + t.job.hide.skipped + ' vốn riêng tư'; detail = t.job.hide.message || ''; }
      if (t.job.feed) detail = t.job.feed.message || ('Đã xem ' + t.job.feed.watched + ', tim ' + t.job.feed.liked);
      view.line1.textContent = text + ' · ' + ago(now - t.job.startedAt);
      view.line2.textContent = detail;
    } else {
      view.line1.textContent = 'Đang mở, không chạy lệnh · ' + ago(now - t.openedAt);
      view.line2.textContent = t.last ? lastText(t.last, now) : '';
      if (t.last) view.line2.className = 'msg ' + (t.last.ok ? 'ok' : 'err');
    }
    if (t.last && !t.last.ok && !t.job) view.root.className = 'tile warn';
  }

  // One screenshot request per tile at a time, about once a second.
  function loadShot(id) {
    if (busy[id] || !tiles[id]) return;
    busy[id] = true;
    fetch('/api/shot/' + id + q, { cache: 'no-store' }).then(function (r) { return r.status === 200 ? r.blob() : null; }).then(function (blob) {
      var view = tiles[id]; if (!view) return;
      if (blob) {
        var url = URL.createObjectURL(blob);
        view.img.onload = function () { if (shotUrls[id] && shotUrls[id] !== url) URL.revokeObjectURL(shotUrls[id]); shotUrls[id] = url; };
        view.img.src = url; view.img.hidden = false; view.wait.hidden = true; shotAt[id] = Date.now();
      }
      view.stale.hidden = !shotAt[id] || Date.now() - shotAt[id] < 6000;
    }).catch(function () {}).then(function () { busy[id] = false; });
  }

  var offline = false;
  function refresh() {
    return fetch('/api/state' + q, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('state'); return r.json(); }).then(function (s) {
      if (offline) { offline = false; document.getElementById('banner').style.display = 'none'; }
      document.getElementById('used').textContent = s.used;
      document.getElementById('max').textContent = s.max;
      document.getElementById('opening').textContent = s.opening ? '· ' + s.opening + ' đang mở' : '';
      document.getElementById('count').className = 'count' + (s.tiles.length ? ' live' : '');
      document.getElementById('closeAll').disabled = !s.tiles.length;
      if (document.getElementById('arrange').textContent === 'Xếp lại') document.getElementById('arrange').disabled = !s.tiles.length;
      var seen = {};
      s.tiles.forEach(function (t) {
        seen[t.profileId] = true;
        if (!tiles[t.profileId]) { tiles[t.profileId] = build(t); grid.append(tiles[t.profileId].root); }
        update(tiles[t.profileId], t, s.now);
      });
      Object.keys(tiles).forEach(function (id) {
        if (seen[id]) return;
        tiles[id].root.remove(); delete tiles[id];
        if (shotUrls[id]) { URL.revokeObjectURL(shotUrls[id]); delete shotUrls[id]; }
      });
      empty.hidden = s.tiles.length > 0;
    }).catch(function () { offline = true; document.getElementById('banner').style.display = 'block'; });
  }

  document.getElementById('closeAll').onclick = function () {
    var n = Object.keys(tiles).length;
    if (!n || !confirm('Đóng tất cả ' + n + ' trình duyệt? Mọi việc đang chạy sẽ dừng.')) return;
    this.disabled = true;
    post('/api/close-all').then(refresh);
  };

  // Docked (browsers inside the board) or a narrow column: the real windows are right there, no screenshots.
  function narrow() { return window.innerWidth <= 640 || document.body.classList.contains('docked'); }
  function loop() { if (!document.hidden) { refresh(); if (++ticks % 10 === 0) lastW = -1; reportStage(); if (!narrow()) Object.keys(tiles).forEach(loadShot); } }
  loop(); setInterval(loop, 1000);
  document.addEventListener('visibilitychange', loop);
})();
</script>
</body>
</html>`;
