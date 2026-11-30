import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { root } from './storage.js';
import { MANAGER_HTML } from './manager-page.js';

// "Browser Manager": a page served only to this PC (127.0.0.1 + a random token) that
// shows every open TikTok window as a live tile. Opened in an Edge app window by
// `main.js manager` (Desktop shortcut). Nothing here leaves the machine.

export interface Tile {
  profileId: string; username: string; status: string; openedAt: number;
  job?: { kind: string; startedAt: number; hide?: { changed: number; skipped: number; message: string } };
}
export interface ManagerHost {
  tiles(): Tile[];
  page(profileId: string): Page | undefined;
  close(profileId: string): Promise<void>;
  limit(): { max: number; used: number; opening: number };
}

const PORTS = [47831, 47832, 47833, 47834, 47835];
const infoFile = join(root, 'manager.json');
const SHOT_MS = 700;

function sameToken(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function startManager(host: ManagerHost, options: { ports?: number[]; infoFile?: string } = {}) {
  const ports = options.ports ?? PORTS, info = options.infoFile ?? infoFile;
  const token = randomBytes(24).toString('hex');
  const shots = new Map<string, { at: number; data?: Buffer; pending?: Promise<Buffer | undefined> }>();
  let port = 0;

  async function shot(profileId: string) {
    const cached = shots.get(profileId) ?? { at: 0 };
    shots.set(profileId, cached);
    if (cached.data && Date.now() - cached.at < SHOT_MS) return cached.data;
    if (cached.pending) return cached.pending;
    const page = host.page(profileId);
    if (!page) return cached.data;
    cached.pending = page.screenshot({ type: 'jpeg', quality: 50, scale: 'css', timeout: 4000, animations: 'allow', caret: 'initial' })
      .then(data => { cached.data = data; cached.at = Date.now(); return data; }, () => cached.data)
      .finally(() => { cached.pending = undefined; });
    return cached.pending;
  }

  const send = (res: ServerResponse, status: number, body: string | Buffer, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      ...(type.startsWith('text/html') ? { 'Content-Security-Policy': "default-src 'none'; img-src 'self' blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" } : {}) });
    res.end(body);
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Only this PC, only with the token: blocks other machines, other local sites and DNS rebinding.
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, '{}');
    const url = new URL(req.url ?? '/', `http://${host}`);
    const given = url.searchParams.get('t') ?? String(req.headers['x-token'] ?? '');
    if (!sameToken(given, token)) return send(res, 403, '{"error":"token"}');
    if (req.method === 'POST' && req.headers.origin && req.headers.origin !== `http://${host}`) return send(res, 403, '{}');
    const id = url.pathname.split('/')[3] ?? '';
    const known = (pid: string) => /^[a-f0-9-]{36}$/.test(pid) && hostApi.tiles().some(t => t.profileId === pid);

    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, MANAGER_HTML, 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const tiles = hostApi.tiles();
      for (const pid of shots.keys()) if (!tiles.some(t => t.profileId === pid)) shots.delete(pid);
      return send(res, 200, JSON.stringify({ now: Date.now(), ...hostApi.limit(), tiles }));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/shot/')) {
      if (!known(id)) return send(res, 404, '{}');
      const data = await shot(id);
      return data ? send(res, 200, data, 'image/jpeg') : send(res, 204, '');
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/focus/')) {
      if (!known(id)) return send(res, 404, '{}');
      return send(res, 200, JSON.stringify({ ok: await focusWindow(id) }));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/close/')) {
      if (!known(id)) return send(res, 404, '{}');
      await hostApi.close(id); shots.delete(id);
      return send(res, 200, '{"ok":true}');
    }
    // Window arrangement: read / change the settings, and tile the real windows now.
    if (req.method === 'GET' && url.pathname === '/api/arrange') return send(res, 200, JSON.stringify(await readArrange()));
    if (req.method === 'POST' && url.pathname === '/api/arrange') {
      const current = await readArrange();
      const next = { auto: url.searchParams.has('auto') ? url.searchParams.get('auto') === '1' : current.auto, cols: url.searchParams.has('cols') ? clampCols(url.searchParams.get('cols')) : current.cols };
      await writeArrange(next);
      const order = [...hostApi.tiles()].sort((a, b) => a.openedAt - b.openedAt).map(t => t.profileId);
      // A click on "Sắp xếp" shows the grid on top; the automatic re-tiling never covers your work.
      return send(res, 200, JSON.stringify({ ok: true, ...next, arranged: await arrangeWindows(order, next.cols, true) }));
    }
    if (req.method === 'POST' && url.pathname === '/api/close-all') {
      for (const t of hostApi.tiles()) await hostApi.close(t.profileId).catch(() => {});
      shots.clear();
      return send(res, 200, '{"ok":true}');
    }
    return send(res, 404, '{}');
  }
  const hostApi = host;

  const server = createServer((req, res) => { handle(req, res).catch(() => { if (!res.headersSent) send(res, 500, '{}'); else res.end(); }); });
  for (const candidate of ports) {
    const ok = await new Promise<boolean>(resolve => {
      server.once('error', () => resolve(false));
      server.listen(candidate, '127.0.0.1', () => resolve(true));
    });
    if (ok) { port = candidate; break; }
  }
  if (!port) return { url: null, close: async () => {} };
  const url = `http://127.0.0.1:${port}/?t=${token}`;
  await writeFile(info, JSON.stringify({ url, pid: process.pid }), { mode: 0o600 });
  return {
    url,
    close: async () => { await new Promise<void>(r => server.close(() => r())); await unlink(info).catch(() => {}); },
  };
}

/** Restore + raise the Camoufox window whose command line holds this profile's folder. */
export function focusWindow(profileId: string): Promise<boolean> {
  if (!/^[a-f0-9-]{36}$/.test(profileId)) return Promise.resolve(false);
  const script = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public class SmWin {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
"@
$done = $false
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*camoufox*' -and $_.CommandLine -like '*${profileId}*' } | ForEach-Object {
  $h = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle
  if ($h -and $h -ne 0 -and -not $done) {
    if ([SmWin]::IsIconic($h)) { [SmWin]::ShowWindow($h, 9) | Out-Null }
    # A background process may not take the foreground; a synthetic Alt press lifts that lock.
    [SmWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [SmWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [SmWin]::SetForegroundWindow($h) | Out-Null
    $done = $true
  }
}
if ($done) { 'ok' } else { 'none' }`;
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (error, stdout) => resolve(!error && stdout.trim() === 'ok'));
  });
}

/** Window arrangement, remembered on this PC: tile automatically when windows open/close, and how
 *  many columns (0 = automatic). */
export interface ArrangeSettings { auto: boolean; cols: number }
const arrangeFile = join(root, 'arrange.json');
export async function readArrange(): Promise<ArrangeSettings> {
  // On unless the user turned it off: browsers go into the board by themselves.
  try { const s = JSON.parse(await readFile(arrangeFile, 'utf8')); return { auto: s.auto !== false, cols: clampCols(s.cols) }; }
  catch { return { auto: true, cols: 0 }; }
}
export async function writeArrange(s: ArrangeSettings) { await writeFile(arrangeFile, JSON.stringify({ auto: !!s.auto, cols: clampCols(s.cols) })); }
const clampCols = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(6, Math.max(0, n)) : 0; };

/** The board (Browser Manager) runs in an Edge app window with its own profile folder; that folder
 *  in its command line is how it is found again. */
const BOARD_DIR = join(root, 'manager-ui');
const BOARD_MARK = 'SocialManagerBrowser\\manager-ui';
/** Width of the board column at 100 % display scaling (scaled with the system DPI). */
const BOARD_WIDTH = 400;

/** Put the board in a column on the left of the primary screen's work area and tile the real
 *  Camoufox windows of these profiles (in this order) as an even grid in the rest. 0 columns =
 *  automatic (about square). DPI-aware; compensates Windows 10/11's invisible borders so
 *  neighbours touch; uses the board's real width (Edge has a minimum). `raise` also brings them
 *  above other apps (without taking the focus). Resolves to how many browser windows it moved. */
export function arrangeWindows(profileIds: string[], cols: number, raise = false): Promise<number> {
  const ids = profileIds.filter(id => /^[a-f0-9-]{36}$/.test(id));
  if (!ids.length) return Promise.resolve(0);
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public class SmArrange {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
}
"@
[SmArrange]::SetProcessDPIAware() | Out-Null
$raise = ${raise ? '$true' : '$false'}
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
# Where the visible frame is vs the window rect (invisible resize borders).
function Frame($h) { $f = New-Object SmArrange+RECT; if ([SmArrange]::DwmGetWindowAttribute($h, 9, [ref]$f, 16) -ne 0) { [SmArrange]::GetWindowRect($h, [ref]$f) | Out-Null }; $f }
function Place($h, $x, $y, $w, $hh) {
  if ([SmArrange]::IsIconic($h) -or [SmArrange]::IsZoomed($h)) { [SmArrange]::ShowWindow($h, 9) | Out-Null }
  $r = New-Object SmArrange+RECT; [SmArrange]::GetWindowRect($h, [ref]$r) | Out-Null
  $f = Frame $h
  $l = $f.L - $r.L; $t = $f.T - $r.T; $rr = $r.R - $f.R; $b = $r.B - $f.B
  [SmArrange]::MoveWindow($h, $x - $l, $y - $t, $w + $l + $rr, $hh + $t + $b, $true) | Out-Null
  if ($raise) { [SmArrange]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x0053) | Out-Null; [SmArrange]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 0x0053) | Out-Null }
}
# The board, docked as the left column; the browsers share the rest.
$ax = $wa.X; $aw = $wa.Width
$board = [IntPtr]::Zero
foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${BOARD_MARK}*' })) {
  $h = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle
  if ($h -and $h -ne [IntPtr]::Zero) { $board = $h; break }
}
if ($board -ne [IntPtr]::Zero) {
  $scale = 1.0; try { $scale = [SmArrange]::GetDpiForSystem() / 96.0 } catch {}
  Place $board $wa.X $wa.Y ([int](${BOARD_WIDTH} * $scale)) $wa.Height
  $bf = Frame $board
  $used = [Math]::Max(0, $bf.R - $wa.X)
  $ax = $wa.X + $used; $aw = $wa.Width - $used
}
$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*camoufox*' })
$wins = @()
foreach ($id in @(${ids.map(id => `'${id}'`).join(',')})) {
  foreach ($p in ($procs | Where-Object { $_.CommandLine -like "*$id*" })) {
    $h = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle
    if ($h -and $h -ne [IntPtr]::Zero) { $wins += $h; break }
  }
}
$n = $wins.Count
if ($n -eq 0) { '0'; return }
$cols = ${Math.floor(cols)}
if ($cols -le 0) { $cols = [int][Math]::Ceiling([Math]::Sqrt($n)) }
$cols = [Math]::Min($cols, $n)
$rows = [int][Math]::Ceiling($n / $cols)
$cw = [int][Math]::Floor($aw / $cols); $ch = [int][Math]::Floor($wa.Height / $rows)
for ($i = 0; $i -lt $n; $i++) {
  Place $wins[$i] ($ax + ($i % $cols) * $cw) ($wa.Y + [Math]::Floor($i / $cols) * $ch) $cw $ch
}
"$n"`;
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 30000 }, (error, stdout) => {
      resolve(error ? 0 : Number(String(stdout).trim().split(/\s+/).pop()) || 0);
    });
  });
}

/** Is the board open? 'window' once its window exists. */
function boardState(): Promise<'window' | 'process' | 'none'> {
  const script = `$w = 'none'; foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${BOARD_MARK}*' })) { if ($w -eq 'none') { $w = 'process' }; $h = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle; if ($h -and $h -ne [IntPtr]::Zero) { $w = 'window' } }; $w`;
  return new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }, (error, stdout) => {
    const v = String(stdout).trim(); resolve(error ? 'none' : v === 'window' || v === 'process' ? v : 'none');
  }));
}
const edgePath = () => [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
  .filter(Boolean).map(base => join(base!, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(p => existsSync(p));
function launchBoard(url: string, size: string) {
  const edge = edgePath();
  if (!edge) return false;
  spawn(edge, [`--app=${url}`, `--window-size=${size}`, '--window-position=0,0', `--user-data-dir=${BOARD_DIR}`, '--no-first-run', '--disable-features=Translate,msTranslate,msEdgeTranslate'], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  return true;
}
/** Open the board if it isn't (when a browser feature starts), and wait for its window so it can
 *  be docked. Resolves true if it was opened now. */
export async function ensureBoard(url: string): Promise<boolean> {
  if (await boardState() !== 'none') return false;
  if (!launchBoard(url, '420,900')) return false;
  for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 500)); if (await boardState() === 'window') break; }
  return true;
}

/** `main.js manager`: open the running agent's Browser Manager in an Edge app window. */
export async function openManagerWindow() {
  let info: { url: string } | null = null;
  try { info = JSON.parse(await readFile(infoFile, 'utf8')); } catch { /* not running */ }
  const alive = info ? await fetch(info.url.replace('/?', '/api/state?'), { signal: AbortSignal.timeout(3000) }).then(r => r.ok, () => false) : false;
  if (!info || !alive) {
    execFile('powershell.exe', ['-NoProfile', '-Command', "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('Chương trình Social Manager Browser chưa chạy. Mở Start trước rồi thử lại.', 'Browser Manager') | Out-Null"], { windowsHide: true });
    return;
  }
  if (await boardState() !== 'none') return; // already open: the agent docks it with the browsers
  if (!launchBoard(info.url, '1440,900')) spawn('cmd.exe', ['/c', 'start', '""', info.url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/** Desktop shortcut "Browser Manager" (created once; never overwritten). */
export function ensureShortcut(agentDir: string) {
  const script = `
$desktop = [Environment]::GetFolderPath('Desktop')
$path = Join-Path $desktop 'Browser Manager.lnk'
if (-not (Test-Path $path)) {
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $s.TargetPath = '${process.execPath.replace(/'/g, "''")}'
  $s.Arguments = '"' + '${join(agentDir, 'dist', 'main.js').replace(/'/g, "''")}' + '" manager'
  $s.WorkingDirectory = '${agentDir.replace(/'/g, "''")}'
  $s.WindowStyle = 7
  $s.Description = 'Xem tat ca trinh duyet TikTok dang mo'
  $s.IconLocation = 'shell32.dll,15'
  $s.Save()
}`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000 }, () => {});
}
