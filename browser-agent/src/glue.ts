import { spawn, type ChildProcess } from 'node:child_process';

// Keeps the TikTok browser windows INSIDE the Browser Manager board: a small native helper (C#
// compiled by PowerShell's Add-Type, no install) that, about three times a second,
//  - places each Camoufox window in its cell of the board's "stage" (the area right of the board's
//    list); a window dragged out, maximized or minimized goes back to its cell; the cluster follows
//    when the board is moved or resized;
//  - hides the windows while the board is minimized and shows them again with it;
//  - keeps them above the board when the board is clicked, and off the taskbar (only the board is
//    there);
//  - lets them go (normal windows again, back on the taskbar) when the board is closed, the
//    feature is turned off, or the agent stops (its stdin closes).
// The agent sends the wanted state as one line: "ids=<profile ids in order>;cols=N;side=PX;on=1;raise=1".

const HELPER = String.raw`
using System; using System.Collections.Generic; using System.Diagnostics; using System.Management;
using System.Runtime.InteropServices; using System.Text; using System.Threading;
[ComImport, Guid("56FDF342-FD6D-11d0-958A-006097C9A090"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISmTaskbarList { void HrInit(); void AddTab(IntPtr h); void DeleteTab(IntPtr h); void ActivateTab(IntPtr h); void SetActiveAlt(IntPtr h); }
[ComImport, Guid("56FDF344-FD6D-11d0-958A-006097C9A090")] public class SmTaskbarList {}
public static class SmGlue {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
  public delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder s, ref int n);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  // A browser window is put INTO the board the moment it appears (a Windows "shown" event), before
  // the user sees it anywhere else: in the next free cell of the stage, right above the board in the
  // z-order (so it never covers the app the user is working in), or minimized with a minimized board.
  static WinEventProc showProc; // kept alive for the hook
  static readonly Dictionary<uint, bool> foxPids = new Dictionary<uint, bool>();
  static bool IsCamoufox(uint pid) {
    bool known; lock (foxPids) if (foxPids.TryGetValue(pid, out known)) return known;
    bool fox = false;
    IntPtr p = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (p != IntPtr.Zero) {
      var s = new StringBuilder(1024); int n = s.Capacity;
      if (QueryFullProcessImageName(p, 0, s, ref n)) fox = s.ToString().IndexOf("camoufox", StringComparison.OrdinalIgnoreCase) >= 0;
      CloseHandle(p);
    }
    lock (foxPids) foxPids[pid] = fox;
    return fox;
  }
  static void HookThread() {
    showProc = OnShown;
    SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, showProc, 0, 0, 0x0002); // EVENT_OBJECT_SHOW, out of context, skip own process
    MSG m; while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
  }
  static void OnShown(IntPtr hook, uint ev, IntPtr h, int idObject, int idChild, uint thread, uint time) {
    if (idObject != 0 || idChild != 0 || h == IntPtr.Zero) return;
    try {
      var cls = new StringBuilder(64); GetClassName(h, cls, 64);
      if (cls.ToString() != "MozillaWindowClass" || GetWindow(h, 4) != IntPtr.Zero) return;
      if ((GetWindowLongPtr(h, -16).ToInt64() & 0x00C00000L) != 0x00C00000L) return;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!IsCamoufox(pid)) return;
      IntPtr b; RECT st; int n, c; bool iconic, en;
      lock (gate) { b = snapBoard; st = snapStage; n = snapCount; c = snapCols; iconic = snapIconic; en = on; dirty = true; }
      if (!en || b == IntPtr.Zero || !IsWindow(b)) return;
      if (iconic || IsIconic(b)) { ShowWindow(h, 7); return; } // with the (minimized) board
      // The next cell of the grid with this window added.
      int total = n + 1, cc = c <= 0 ? (int)Math.Ceiling(Math.Sqrt(total)) : Math.Min(c, total), rows = (total + cc - 1) / cc;
      int gap = Math.Max(2, (int)(4 * GetDpiForWindow(b) / 96.0));
      int cw = (st.R - st.L - gap * (cc + 1)) / cc, ch = (st.B - st.T - gap * (rows + 1)) / rows;
      if (cw > 50 && ch > 50) {
        int i = n;
        RECT r; GetWindowRect(h, out r); RECT f = Frame(h);
        int l = f.L - r.L, t = f.T - r.T, rr = r.R - f.R, bb = r.B - f.B;
        MoveWindow(h, st.L + gap + (i % cc) * (cw + gap) - l, st.T + gap + (i / cc) * (ch + gap) - t, cw + l + rr, ch + t + bb, true);
      }
      // Right above the board, without the focus: behind whatever the user is working in.
      // (Below the window just above the board; if that one is "always on top", just above the board's band.)
      IntPtr above = GetWindow(b, 3);
      bool aboveTopmost = above != IntPtr.Zero && (GetWindowLongPtr(above, -20).ToInt64() & 0x8L) != 0;
      if (above != h) SetWindowPos(h, above == IntPtr.Zero || aboveTopmost ? IntPtr.Zero : above, 0, 0, 0, 0, 0x0013);
      if (taskbar != null) { try { taskbar.DeleteTab(h); } catch { } }
    } catch { }
  }

  static readonly object gate = new object();
  static string[] ids = new string[0]; static int cols = 0, side = 0; static bool on = true, raiseReq = false, dirty = true, quit = false;
  static Dictionary<string, IntPtr> wins = new Dictionary<string, IntPtr>();
  static HashSet<IntPtr> untabbed = new HashSet<IntPtr>();
  static Dictionary<IntPtr, string> placed = new Dictionary<IntPtr, string>();
  static IntPtr board = IntPtr.Zero; static bool hidden = false;
  static DateTime lastFind = DateTime.MinValue, lastBoardFind = DateTime.MinValue, lastTabs = DateTime.MinValue;
  static ISmTaskbarList taskbar;

  static void Parse(string line) {
    lock (gate) {
      foreach (var part in line.Split(';')) {
        int i = part.IndexOf('='); if (i <= 0) continue;
        string k = part.Substring(0, i).Trim(), v = part.Substring(i + 1).Trim();
        if (k == "ids") ids = v.Length == 0 ? new string[0] : v.Split(',');
        else if (k == "cols") int.TryParse(v, out cols);
        else if (k == "side") int.TryParse(v, out side);
        else if (k == "on") on = v == "1";
        else if (k == "raise" && v == "1") raiseReq = true;
      }
      dirty = true;
    }
  }

  public static void Run() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { SetProcessDPIAware(); }
    try { taskbar = (ISmTaskbarList)new SmTaskbarList(); taskbar.HrInit(); } catch { taskbar = null; }
    var reader = new Thread(() => { string line; try { while ((line = Console.In.ReadLine()) != null) Parse(line); } catch { } lock (gate) quit = true; });
    reader.IsBackground = true; reader.Start();
    var hooker = new Thread(HookThread); hooker.IsBackground = true; hooker.Start();
    while (true) {
      bool q; lock (gate) q = quit;
      if (q) break;
      try { Tick(); } catch { }
      Thread.Sleep(300);
    }
    ReleaseAll();
  }

  // What the "window just appeared" hook needs (it runs on its own thread): the board, its stage,
  // how many browsers are in it, the columns. Refreshed every tick.
  static IntPtr snapBoard = IntPtr.Zero; static RECT snapStage; static int snapCount = 0, snapCols = 0; static bool snapIconic = false;

  static void Tick() {
    string[] want; int c, sd; bool en, rz, d;
    // A "show" request stays pending until the board exists (it may still be starting up).
    lock (gate) { want = ids; c = cols; sd = side; en = on; rz = raiseReq; d = dirty; dirty = false; }
    if (!en) { ReleaseAll(); lock (gate) snapBoard = IntPtr.Zero; return; }
    var now = DateTime.UtcNow;
    if (board == IntPtr.Zero || !IsWindow(board)) {
      board = IntPtr.Zero;
      if ((now - lastBoardFind).TotalSeconds > 1.5) { board = FindBoard(); lastBoardFind = now; }
    }
    if (board == IntPtr.Zero) { ReleaseAll(); lock (gate) snapBoard = IntPtr.Zero; return; }
    bool missing = false;
    foreach (var id in want) { IntPtr h; if (!wins.TryGetValue(id, out h) || !IsWindow(h)) missing = true; }
    if (want.Length > 0 && (d || (missing && (now - lastFind).TotalSeconds > 1.5))) { Resolve(want); lastFind = now; }
    if (rz) lock (gate) raiseReq = false;
    var list = new List<IntPtr>();
    foreach (var id in want) { IntPtr h; if (wins.TryGetValue(id, out h) && IsWindow(h) && !list.Contains(h)) list.Add(h); }
    foreach (var h in new List<IntPtr>(untabbed)) if (!list.Contains(h)) Release(h);
    bool iconic = IsIconic(board);
    RECT stNow = iconic ? snapStage : Stage(board, sd);
    lock (gate) { snapBoard = board; snapIconic = iconic; snapStage = stNow; snapCount = list.Count; snapCols = c; }
    if (list.Count == 0) return;
    // Nothing is ever brought to the front by itself: the browsers come up with the board only when
    // the user brings the board up (clicks it, restores it, presses "Xếp lại" on it).
    // Board minimized: the browsers are minimized with it (never hidden: a hidden window is hard to
    // find again), and come back with it.
    if (IsIconic(board)) { foreach (var h in list) if (!IsIconic(h)) ShowWindow(h, 7); hidden = true; return; }
    if (hidden) { foreach (var h in list) ShowWindow(h, 4); hidden = false; rz = true; placed.Clear(); }
    // A browser that ended up hidden (older versions hid them) is shown again.
    foreach (var h in list) if (!IsWindowVisible(h)) { ShowWindow(h, 4); placed.Remove(h); }
    // Only the board on the taskbar (re-applied now and then: Explorer may add a tab back).
    if (taskbar != null && (now - lastTabs).TotalSeconds > 2) {
      foreach (var h in list) { try { taskbar.DeleteTab(h); untabbed.Add(h); } catch { } }
      lastTabs = now;
    }
    RECT st = Stage(board, sd);
    // Not while the user holds the mouse button (dragging something): never fight a drag.
    if ((GetAsyncKeyState(1) & 0x8000) == 0) {
      int n = list.Count, cc = c <= 0 ? (int)Math.Ceiling(Math.Sqrt(n)) : Math.Min(c, n), rows = (n + cc - 1) / cc;
      int gap = Math.Max(2, (int)(4 * GetDpiForWindow(board) / 96.0));
      int cw = (st.R - st.L - gap * (cc + 1)) / cc, ch = (st.B - st.T - gap * (rows + 1)) / rows;
      if (cw > 50 && ch > 50)
        for (int i = 0; i < n; i++) Place(list[i], st.L + gap + (i % cc) * (cw + gap), st.T + gap + (i / cc) * (ch + gap), cw, ch);
    }
    // Clicking the board must not cover the browsers: keep them right above it.
    if (GetForegroundWindow() == board) { if (AnyBelow(board, list)) foreach (var h in list) Raise(h); }
  }

  static RECT Frame(IntPtr h) { RECT f; if (DwmGetWindowAttribute(h, 9, out f, 16) != 0) GetWindowRect(h, out f); return f; }
  static void Place(IntPtr h, int x, int y, int w, int hh) {
    if (IsIconic(h)) ShowWindow(h, 4);
    if (IsZoomed(h)) ShowWindow(h, 9);
    RECT f = Frame(h);
    string target = x + "," + y + "," + w + "," + hh, seen = f.L + "," + f.T + "," + f.R + "," + f.B;
    string last; // already placed there and untouched since (a window with a minimum size may not shrink exactly)
    if (placed.TryGetValue(h, out last) && last == target + "|" + seen) return;
    if (Math.Abs(f.L - x) <= 1 && Math.Abs(f.T - y) <= 1 && Math.Abs(f.R - f.L - w) <= 1 && Math.Abs(f.B - f.T - hh) <= 1) { placed[h] = target + "|" + seen; return; }
    RECT r; GetWindowRect(h, out r);
    int l = f.L - r.L, t = f.T - r.T, rr = r.R - f.R, b = r.B - f.B;
    MoveWindow(h, x - l, y - t, w + l + rr, hh + t + b, true);
    f = Frame(h);
    placed[h] = target + "|" + f.L + "," + f.T + "," + f.R + "," + f.B;
  }
  static void Raise(IntPtr h) { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0013); SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0013); }
  static bool AnyBelow(IntPtr b, List<IntPtr> list) {
    var rest = new HashSet<IntPtr>(list);
    IntPtr h = GetWindow(b, 3);
    for (int i = 0; i < 3000 && h != IntPtr.Zero && rest.Count > 0; i++) { rest.Remove(h); h = GetWindow(h, 3); }
    return rest.Count > 0;
  }
  // The web content area of the board (Edge draws its own title bar inside the client area).
  static RECT Stage(IntPtr b, int sidePx) {
    IntPtr content = IntPtr.Zero;
    EnumChildWindows(b, (h, l) => { var s = new StringBuilder(64); GetClassName(h, s, 64); if (s.ToString() == "Chrome_RenderWidgetHostHWND") { content = h; return false; } return true; }, IntPtr.Zero);
    RECT r;
    if (content == IntPtr.Zero || !GetWindowRect(content, out r) || r.R - r.L < 100) {
      RECT cr; GetClientRect(b, out cr); var p = new POINT(); ClientToScreen(b, ref p);
      int title = (int)(32 * GetDpiForWindow(b) / 96.0);
      r = new RECT { L = p.X, T = p.Y + title, R = p.X + cr.R, B = p.Y + cr.B };
    }
    r.L += sidePx > 0 ? sidePx : (int)(340 * GetDpiForWindow(b) / 96.0);
    return r;
  }
  // Each profile's browser window: the top-level Firefox window (caption, no owner) of the Camoufox
  // process whose command line holds the profile id — found even when hidden or minimized.
  static void Resolve(string[] want) {
    var found = new Dictionary<string, IntPtr>();
    foreach (var id in want) { IntPtr h; if (wins.TryGetValue(id, out h) && IsWindow(h)) found[id] = h; }
    var pidOf = new Dictionary<uint, string>();
    using (var s = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE ExecutablePath LIKE '%camoufox%'"))
      foreach (ManagementObject p in s.Get()) {
        string cmd = (p["CommandLine"] as string) ?? "";
        if (cmd.IndexOf("-contentproc", StringComparison.OrdinalIgnoreCase) >= 0) continue;
        foreach (var id in want) if (!found.ContainsKey(id) && cmd.IndexOf(id, StringComparison.OrdinalIgnoreCase) >= 0) pidOf[Convert.ToUInt32(p["ProcessId"])] = id;
      }
    if (pidOf.Count > 0) {
      var best = new Dictionary<string, IntPtr>();
      EnumWindows((h, l) => {
        uint pid; GetWindowThreadProcessId(h, out pid);
        string id; if (!pidOf.TryGetValue(pid, out id)) return true;
        var cls = new StringBuilder(64); GetClassName(h, cls, 64);
        if (cls.ToString() != "MozillaWindowClass" || GetWindow(h, 4) != IntPtr.Zero) return true;
        if ((GetWindowLongPtr(h, -16).ToInt64() & 0x00C00000L) != 0x00C00000L) return true; // has a caption: a real browser window
        IntPtr prev; if (!best.TryGetValue(id, out prev) || (!IsWindowVisible(prev) && IsWindowVisible(h))) best[id] = h;
        return true;
      }, IntPtr.Zero);
      foreach (var kv in best) found[kv.Key] = kv.Value;
    }
    wins = found;
  }
  static IntPtr FindBoard() {
    using (var s = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
      foreach (ManagementObject p in s.Get()) {
        string cmd = (p["CommandLine"] as string) ?? "";
        if (cmd.IndexOf("SocialManagerBrowser\\manager-ui", StringComparison.OrdinalIgnoreCase) < 0) continue;
        try { var h = Process.GetProcessById(Convert.ToInt32(p["ProcessId"])).MainWindowHandle; if (h != IntPtr.Zero) return h; } catch { }
      }
    return IntPtr.Zero;
  }
  static void Release(IntPtr h) {
    if (IsWindow(h)) { if (hidden || !IsWindowVisible(h) || IsIconic(h)) ShowWindow(h, 4); if (taskbar != null) { try { taskbar.AddTab(h); } catch { } } }
    untabbed.Remove(h); placed.Remove(h);
  }
  static void ReleaseAll() {
    foreach (var h in new List<IntPtr>(untabbed)) Release(h);
    if (hidden) { foreach (var h in wins.Values) if (IsWindow(h) && (!IsWindowVisible(h) || IsIconic(h))) ShowWindow(h, 4); hidden = false; }
    placed.Clear();
  }
}
`;

const SCRIPT = `$ErrorActionPreference = 'Stop'
$code = [System.IO.File]::ReadAllText($env:SM_GLUE_CS)
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Management
[SmGlue]::Run()`;

/** warm: start the helper even with no window yet (a window is about to open: catch it as it appears). */
export interface GlueState { ids: string[]; cols: number; side: number; on: boolean; raise?: boolean; warm?: boolean }

/** One helper per agent; restarted if it dies. */
export class Glue {
  private proc: ChildProcess | null = null;
  private last = '';
  constructor(private readonly sourceFile: string) {}

  update(state: GlueState) {
    const line = `ids=${state.ids.filter(id => /^[a-f0-9-]{36}$/.test(id)).join(',')};cols=${Math.max(0, Math.floor(state.cols))};side=${Math.max(0, Math.floor(state.side))};on=${state.on ? 1 : 0};raise=${state.raise ? 1 : 0}`;
    // Nothing to hold and no helper yet: don't start one.
    if (!this.proc && (!state.on || (!state.ids.length && !state.warm))) return;
    if (line === this.last && !state.raise) return;
    this.last = line;
    this.ensure()?.stdin?.write(line + '\n');
  }

  stop() { try { this.proc?.stdin?.end(); } catch { /* gone */ } this.proc = null; }

  private ensure() {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) return this.proc;
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, SM_GLUE_CS: this.sourceFile } });
    proc.on('exit', () => { if (this.proc === proc) { this.proc = null; this.last = ''; } });
    proc.stdin?.on('error', () => {});
    this.proc = proc;
    return proc;
  }
}

export const GLUE_SOURCE = HELPER;
