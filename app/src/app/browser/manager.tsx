'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Monitor, Shield, Play, Send, Users, History, Search, RefreshCw, FolderOpen, Plus, X, CheckCircle2, AlertCircle, EyeOff, AppWindow, UserPlus, Download } from 'lucide-react';
import { confirmDialog } from '@/app/_components/notify';
import { postJson, safeJson } from '@/lib/req-body';
import type { dashboard } from '@/lib/browser-service';
import styles from './manager.module.css';
import { AGENT_RELEASE, agentOutdated } from '@/lib/agent-release';
import WindowsPanel from './windows-panel';

type Data = Awaited<ReturnType<typeof dashboard>>;
type Account = Data['accounts'][number];
type Section = 'windows' | 'accounts' | 'posting' | 'register' | 'proxies' | 'devices' | 'activity';
const sections = [
  { id: 'windows', label: 'Trình duyệt', icon: AppWindow },
  { id: 'accounts', label: 'Proxy tài khoản', icon: Users },
  { id: 'posting', label: 'Đăng bài', icon: Send },
  { id: 'register', label: 'Đăng ký tài khoản', icon: UserPlus },
  { id: 'proxies', label: 'Proxy', icon: Shield },
  { id: 'devices', label: 'Máy Windows', icon: Monitor },
  { id: 'activity', label: 'Lịch sử', icon: History },
] as const;
function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'good' | 'warn' | 'neutral' | 'danger' }) {
  return <span className={`${styles.badge} ${styles[tone]}`}>{children}</span>;
}
const labels: Record<string, string> = { starting: 'Đang mở', open: 'Đã mở', needs_verification: 'Cần xác minh', unverified: 'Chưa xác minh tài khoản', logged_in: 'Đã đăng nhập', wrong_account: 'Đăng nhập nhầm tài khoản', closed: 'Đã đóng', error: 'Có lỗi', interrupted: 'Bị gián đoạn', revoked: 'Đã thu hồi', queued: 'Đang chờ máy nhận lệnh', claimed: 'Máy đã nhận lệnh', running: 'Đang chạy', done: 'Hoàn tất', expired: 'Hết hạn', cancelled: 'Đã hủy' };
const errorMessages: Record<string, string> = {
  FOLDER_EMPTY: 'Hết video chưa dùng trong thư mục', FOLDER_INVALID: 'Không đọc được thư mục trên máy Windows', FILE_MISSING: 'Không còn file đã chọn trong thư mục', FILE_USED: 'File đã chọn đã đăng rồi',
  POST_UNKNOWN: 'Chưa xác nhận kết quả. Kiểm tra tab TikTok trước khi thao tác tiếp',
  POST_MANUAL: 'Cần kiểm tra tài khoản, CAPTCHA hoặc form đăng trong cửa sổ TikTok',
  BROWSER_FAILED: 'Không mở được browser. Cập nhật chương trình Windows và thử lại',
  PROFILE_BUSY: 'Hồ sơ đang được dùng hoặc còn khóa sau sự cố', WRONG_PASSWORD: 'Sai mật khẩu — đã đóng cửa sổ. Sửa mật khẩu đã lưu rồi thử lại.', PROXY_FAILED: 'Proxy không dùng được — kiểm tra hoặc đổi proxy', PROXY_AUTH: 'Proxy từ chối đăng nhập: hết hạn hoặc sai username/mật khẩu', PROXY_DOWN: 'Máy chủ proxy không phản hồi',
  HIDE_MANUAL: 'Chưa vào được TikTok Studio đúng tài khoản (cần đăng nhập/xác minh, hoặc trang bị tải lại). Chạy lại sau khi kiểm tra cửa sổ',
  HIDE_FAILED: 'Chưa ẩn hết bài. Xem thông báo cuối rồi chạy lại; bài đã riêng tư sẽ được bỏ qua',
  CLOSED: 'Cửa sổ bị đóng trước khi xong', INTERRUPTED: 'Đã dừng giữa chừng', CONFIG_CHANGED: 'Cấu hình đã đổi; gửi lại lệnh',
  REWARDS_MANUAL: 'Chưa đăng nhập được nên chưa xem được Creator Rewards', REWARDS_FAILED: 'Không đọc được trạng thái Creator Rewards',
};
const kindLabels: Record<string, string> = { open: 'Mở browser', close: 'Đóng browser', post: 'Đăng video', preview: 'Xem trước video', check_proxy: 'Kiểm tra proxy', hide: 'Ẩn bài (Chỉ mình tôi)', feed: 'Lướt feed', rename: 'Đổi username', rewards: 'Kiểm tra Creator Rewards', register: 'Đăng ký tài khoản' };
type HideResult = { changed: number; skipped: number; scanned: number; message: string; status: string | null };
function hideResult(job: { kind: string; result: string | null }): HideResult | null {
  if (job.kind !== 'hide' || !job.result) return null;
  try { return JSON.parse(job.result) as HideResult; } catch { return null; }
}
const hideSummary = (r: HideResult) => `${r.changed} bài đã ẩn · ${r.skipped} bài vốn riêng tư`;
const blankProxy = { id: 0, name: '', server: '', username: '', password: '', enabled: true, clearUsername: false, clearPassword: false, groupName: '' };
export default function BrowserManager() {
  const [section, setSection] = useState<Section>('windows');
  const [data, setData] = useState<Data>();
  const [error, setError] = useState(''); const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(''); const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<number[]>([]); const [deviceId, setDeviceId] = useState('');
  const autofill = true; const [mode, setMode] = useState('inherit'); const [proxyId, setProxyId] = useState(''); const [spreadGroup, setSpreadGroup] = useState(''); const [pickedProxies, setPickedProxies] = useState<number[]>([]); const [groupTarget, setGroupTarget] = useState('');
  const [regLines, setRegLines] = useState(''); const [regGroup, setRegGroup] = useState(''); const [regProxyGroup, setRegProxyGroup] = useState('');
  const [editing, setEditing] = useState(false); const [proxy, setProxy] = useState(blankProxy);
  const [postFolder, setPostFolder] = useState('');
  const [postCaption, setPostCaption] = useState('');
  const [postMode, setPostMode] = useState<'now' | 'at' | 'window'>('now');
  const [perAccount, setPerAccount] = useState(1);
  const [postAt, setPostAt] = useState('');
  const [postDate, setPostDate] = useState('');
  const [postStart, setPostStart] = useState('09:00');
  const [postEnd, setPostEnd] = useState('21:00');
  const [deleteAfter, setDeleteAfter] = useState(false);
  const toMin = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const [postGroup, setPostGroup] = useState('');
  const [loadingPostGroup, setLoadingPostGroup] = useState(false);
  const groupRequest = useRef(0);
  const refreshRequest = useRef(0);
  const deviceSelectionResolved = useRef(false);
  async function selectPostingGroup(value: string) {
    const request = ++groupRequest.current;
    setPostGroup(value);
    setSelected([]);
    if (!value) { setFilter(''); setLoadingPostGroup(false); return; }
    setLoadingPostGroup(true);
    setError('');
    try {
      const res = await postJson('/api/accounts/selection', { groups: [value === 'none' ? 'none' : Number(value)] });
      const result = await safeJson<{ ids: number[] }>(res);
      if (request !== groupRequest.current) return;
      if (!res.ok || result.error) throw new Error(result.error || 'Không thể chọn nhóm');
      const list = result.ids.slice(0, 20);
      setSelected(list); setFilter(list.length ? 'ids=' + list.join(',') : 'q=' + encodeURIComponent('__empty_group__'));
      if (result.ids.length > 20) setMessage(`Nhóm có ${result.ids.length} tài khoản. Đang chọn 20 tài khoản đầu cho lượt này.`);
    } catch (e) { if (request === groupRequest.current) setError(e instanceof Error ? e.message : 'Không thể chọn nhóm'); }
    finally { if (request === groupRequest.current) setLoadingPostGroup(false); }
  }
  const refresh = useCallback(async () => {
    const request = ++refreshRequest.current;
    const res = await fetch('/api/browser/dashboard?' + filter, { cache: 'no-store' });
    const value = await safeJson<Data>(res);
    if (!res.ok || value.error) throw new Error(value.error || 'Không thể tải dữ liệu');
    if (request !== refreshRequest.current) return;
    setData(value);
    if (!deviceSelectionResolved.current) {
      const saved = localStorage.getItem(`browser-device-${value.owner}`);
      const remembered = value.devices.find(device => device.id === saved && !device.revoked);
      const eligible = value.devices.filter(device => !device.revoked && device.lastSeenAt >= value.now - 60);
      const initialDevice = remembered?.id ?? (eligible.length === 1 ? eligible[0].id : '');
      if (initialDevice) {
        deviceSelectionResolved.current = true;
        setDeviceId(current => current || initialDevice);
      }
    }
  }, [filter]);
  useEffect(() => {
    const ids = new URLSearchParams(location.search).get('ids');
    if (ids) { const list = ids.split(',').map(Number).filter(n => Number.isSafeInteger(n) && n > 0).slice(0, 20); setSelected(list); setFilter('ids=' + list.join(',')); }
  }, []);
  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!live) return;
      if (!document.hidden) await refresh().catch(e => { if (live) setError(e.message); });
      if (live) timer = setTimeout(tick, 3000);
    };
    void tick(); return () => { live = false; clearTimeout(timer); };
  }, [refresh]);
  async function act(route: string, body: unknown) {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await postJson('/api/browser/' + route, body);
      const value = await safeJson<{ code?: string; expiresAt?: number; added?: number; created?: number; opened?: number; openError?: string; grouped?: number; groupName?: string | null; assigned?: number; proxies?: number; split?: { name: string; accounts: number }[]; results?: { id: number; ok: boolean; error?: string }[] }>(res);
      if (!res.ok || value.error) throw new Error(value.error || 'Thao tác thất bại');
      const failed = value.results?.filter(r => !r.ok) ?? [];
      if (failed.length) setError(failed.map(r => `#${r.id}: ${r.error}`).join(' · '));
      else setMessage(route === 'jobs' ? 'Đã gửi lệnh. Máy đang rảnh có thể mất 15 giây để nhận.'
        : route === 'registrations/create' ? `Đã tạo ${value.created} tài khoản chờ đăng ký${value.opened ? `, đang mở ${value.opened} trình duyệt đăng ký trong Browser Manager` : ''}.${value.openError ? ' ' + value.openError : ''}`
        : value.added ? `Đã thêm ${value.added} proxy.`
        : route === 'proxies/group' ? (value.groupName ? `Đã đưa ${value.grouped} proxy vào nhóm “${value.groupName}”.` : `Đã bỏ ${value.grouped} proxy khỏi nhóm.`)
        : route === 'proxies/distribute' ? `Đã chia ${value.assigned} tài khoản cho ${value.proxies} proxy: ${(value.split ?? []).filter(s => s.accounts).map(s => `${s.name} (${s.accounts})`).join(', ')}. Áp dụng từ lần mở trình duyệt tới.`
        : 'Đã lưu thay đổi.');
      if (route === 'proxies/save') { setEditing(false); setProxy(blankProxy); }
      if (route === 'proxies/group') { setPickedProxies([]); setGroupTarget(''); }
      if (route === 'registrations/create') setRegLines('');
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Không thể thực hiện'); }
    finally { setBusy(false); }
  }
  const online = data?.devices.filter(d => !d.revoked && d.lastSeenAt >= data.now - 60) ?? [];
  const selectedDevice = online.find(d => d.id === deviceId);
  // Proxies by group ("nhóm proxy"): named groups first (A→Z), then the ungrouped ones.
  const proxyGroups = (() => {
    const byGroup = new Map<string, NonNullable<Data>['proxies']>();
    for (const p of data?.proxies ?? []) { const key = p.groupName ?? ''; byGroup.set(key, [...(byGroup.get(key) ?? []), p]); }
    return [...byGroup.entries()]
      .sort(([a], [b]) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b, 'vi'))
      .map(([name, list]) => ({ name, list: [...list].sort((x, y) => x.name.localeCompare(y.name, 'vi', { numeric: true })) }));
  })();
  function connection(a: NonNullable<Data>['accounts'][number]) {
    const id = a.mode === 'custom' ? a.proxyId : a.mode === 'inherit' ? data?.groups.find(g => g.id === a.groupId)?.proxyId : null;
    const p = data?.proxies.find(p => p.id === id);
    return id ? `${a.mode === 'custom' ? 'Riêng' : 'Nhóm'}: ${p?.name ?? 'Không tìm thấy proxy'}${p && !p.enabled ? ' (đã tắt)' : ''}` : 'Không dùng proxy';
  }
  const selectedAccounts = data?.accounts.filter(account => selected.includes(account.id)) ?? [];
  const availableDevices = data?.devices.filter(device => !device.revoked) ?? [];
  const connectedDevice = availableDevices.find(device => device.id === deviceId);
  const activeProfiles = data?.profiles.filter(profile => ['starting', 'open', 'logged_in', 'unverified', 'needs_verification', 'wrong_account'].includes(profile.status)) ?? [];
  const pendingJobs = data?.jobs.filter(job => ['queued', 'claimed'].includes(job.state)) ?? [];
  function configurationChanged(account: Account) {
    const profile = data?.profiles.find(profile => profile.accountId === account.id);
    if (!profile?.configKey) return false;
    const inheritedProxy = data?.groups.find(group => group.id === account.groupId)?.proxyId ?? null;
    const effectiveProxyId = account.mode === 'custom' ? account.proxyId : account.mode === 'inherit' ? inheritedProxy : null;
    const revision = data?.proxies.find(proxy => proxy.id === effectiveProxyId)?.revision ?? 0;
    return profile.configKey !== JSON.stringify([account.groupId, account.mode, effectiveProxyId, revision, account.username]);
  }
  function readiness(account: Account): { ready: boolean; text: string; tone: 'good' | 'warn' | 'neutral' } {
    if (!deviceId) return { ready: false, text: 'Chọn máy Windows', tone: 'neutral' };
    if (!connectedDevice) return { ready: false, text: 'Máy đã ngắt kết nối', tone: 'warn' };
    if (!selectedDevice) return { ready: false, text: 'Máy đang offline', tone: 'warn' };
    const version = selectedDevice.version.split('.').map(Number);
    if (!/^\d+\.\d+\.\d+$/.test(selectedDevice.version) || version[0] < 1 || (version[0] === 1 && version[1] === 0 && version[2] < 3)) {
      return { ready: false, text: 'Cần Windows 1.0.3 trở lên', tone: 'warn' };
    }
    const profile = data?.profiles.find(profile => profile.accountId === account.id);
    const group = data?.groups.find(group => group.id === account.groupId);
    if (account.mode === 'inherit' && account.groupId !== null && !group) return { ready: false, text: 'Nhóm không còn hợp lệ', tone: 'warn' };
    const proxyId = account.mode === 'custom' ? account.proxyId : account.mode === 'inherit' ? group?.proxyId : null;
    const proxy = data?.proxies.find(proxy => proxy.id === proxyId);
    if ((account.mode === 'custom' && !proxy) || (proxyId && !proxy)) return { ready: false, text: 'Proxy không hợp lệ', tone: 'warn' };
    if (proxy && !proxy.enabled) return { ready: false, text: 'Proxy đã tắt', tone: 'warn' };
    if (!profile || ['closed', 'revoked', 'interrupted', 'error'].includes(profile.status)) return { ready: false, text: 'Cần mở trình duyệt', tone: 'neutral' };
    if (profile.deviceId !== deviceId) return { ready: false, text: 'Phiên nằm trên máy khác', tone: 'warn' };
    if (profile.status !== 'logged_in') return { ready: false, text: labels[profile.status] ?? 'Cần xác minh tài khoản', tone: 'warn' };
    const config = data?.posting.find(config => config.accountId === account.id);
    if (!config || config.deviceId !== deviceId) return { ready: false, text: 'Chưa gán thư mục trên máy này', tone: 'neutral' };
    if (data?.jobs.some(job => job.accountId === account.id && job.kind === 'post' && ['queued', 'claimed', 'running'].includes(job.state))) return { ready: false, text: 'Đang có lệnh đăng bài', tone: 'warn' };
    return { ready: true, text: 'Sẵn sàng đăng', tone: 'good' };
  }
  const readyCount = selectedAccounts.filter(account => readiness(account).ready).length;
  const canPost = !busy && !loadingPostGroup && selected.length > 0 && readyCount === selected.length;
  async function publish() {
    if (!canPost) return;
    const body: Record<string, unknown> = { kind: 'post', ids: selected, deviceId, deleteAfter, perAccount };
    let when = 'ngay bây giờ';
    if (postMode === 'at') {
      if (!postAt) { setError('Chọn ngày giờ đăng.'); return; }
      const at = Math.floor(new Date(postAt).getTime() / 1000);
      if (!Number.isFinite(at) || at < Math.floor(Date.now() / 1000) + 300) { setError('Giờ lên lịch phải sau hiện tại ít nhất 5 phút.'); return; }
      body.scheduleMode = 'at'; body.scheduleAt = at; when = new Date(postAt).toLocaleString('vi-VN');
    } else if (postMode === 'window') {
      if (!postDate) { setError('Chọn ngày đăng.'); return; }
      const s = toMin(postStart), e = toMin(postEnd);
      if (!(s < e)) { setError('Khung giờ không hợp lệ.'); return; }
      body.scheduleMode = 'window'; body.dayEpoch = Math.floor(new Date(postDate + 'T00:00').getTime() / 1000); body.startMin = s; body.endMin = e;
      when = `ngày ${postDate}, ngẫu nhiên ${postStart}–${postEnd}`;
    }
    const confirmed = await confirmDialog({
      title: 'Đăng video lên TikTok',
      message: `Đăng ${perAccount} video tiếp theo cho mỗi tài khoản (${selected.length} tài khoản) trên ${selectedDevice?.name}, thời gian: ${when}.${deleteAfter ? ' File sẽ bị XÓA sau khi đăng thành công.' : ''}`,
      confirmLabel: postMode === 'now' ? 'Đăng ngay' : 'Lên lịch',
    });
    if (confirmed) await act('jobs', body);
  }
  function changeSelection(accountId: number, checked: boolean) {
    setPostGroup('');
    setSelected(current => checked ? [...new Set([...current, accountId])].slice(0, 20) : current.filter(id => id !== accountId));
  }
  const toggleableAccounts = data?.accounts.slice(0, 20) ?? [];
  const allVisibleSelected = toggleableAccounts.length > 0 && toggleableAccounts.every(account => selected.includes(account.id));
  return <div className={styles.page}>
    <header className={styles.header}>
      <div><h1>Quản lý trình duyệt</h1><p>Các cửa sổ đang chạy, số luồng mỗi máy, proxy và lịch sử lệnh.</p></div>
      <Link href="/" className="btn btn-primary"><Users size={16} />Về danh sách TikTok</Link>
    </header>

    <div className={styles.overview} aria-label="Tổng quan trình duyệt">
      {[
        { label: 'Máy kết nối', value: online.length, detail: `${availableDevices.length} máy đã ghép`, icon: Monitor },
        { label: 'Phiên đang mở', value: activeProfiles.length, detail: `${data?.profiles.filter(profile => profile.status === 'logged_in').length ?? 0} đã xác minh`, icon: Users },
        { label: 'Proxy', value: data?.proxies.length ?? 0, detail: `${data?.proxies.filter(proxy => proxy.enabled).length ?? 0} đang bật`, icon: Shield },
        { label: 'Lệnh đang chờ', value: pendingJobs.length, detail: 'Mở, đóng và đăng video', icon: History },
      ].map(item => <div key={item.label} className={styles.metric}><item.icon size={19} /><div><span>{item.label}</span><strong>{data ? item.value : '—'}</strong><small>{item.detail}</small></div></div>)}
    </div>

    <div className={styles.connectionBar}>
      <Monitor size={21} className={styles.connectionIcon} />
      <label>Máy chạy<select aria-label="Máy chạy" value={deviceId} disabled={busy} onChange={event => {
        deviceSelectionResolved.current = true;
        setDeviceId(event.target.value);
        if (data) localStorage.setItem(`browser-device-${data.owner}`, event.target.value);
      }}><option value="">Chọn máy Windows</option>{deviceId && !connectedDevice && <option value={deviceId}>Máy đã ngắt kết nối — chọn lại máy</option>}{availableDevices.map(device => <option key={device.id} value={device.id}>{device.name} · {online.some(item => item.id === device.id) ? 'Online' : 'Offline'}</option>)}</select></label>
      <div className={styles.connectionState}>
        <Badge tone={selectedDevice ? 'good' : 'warn'}>{selectedDevice ? 'Đã kết nối' : connectedDevice ? 'Mất kết nối' : 'Chưa chọn máy'}</Badge>
        <small>{connectedDevice ? `Windows · v${connectedDevice.version}` : 'Chưa có máy được chọn'}</small>
      </div>
      <button className="btn btn-quiet" onClick={() => setSection('devices')}>Quản lý máy</button>
      <button className="btn btn-icon" aria-label="Làm mới trạng thái" disabled={busy} onClick={() => void refresh().catch(error => setError(error.message))}><RefreshCw size={16} /></button>
    </div>

    {error && <div className={styles.error} role="alert"><AlertCircle size={18} /><span>{error}</span><button aria-label="Đóng thông báo lỗi" onClick={() => setError('')}><X size={16} /></button></div>}
    {message && <div className={styles.message} role="status"><CheckCircle2 size={18} /><span>{message}</span><button aria-label="Đóng thông báo" onClick={() => setMessage('')}><X size={16} /></button></div>}

    <nav className={styles.navigation} aria-label="Quản lý trình duyệt">
      {sections.map(item => <button key={item.id} className={section === item.id ? styles.navActive : ''} aria-pressed={section === item.id} onClick={() => setSection(item.id)}><item.icon size={17} />{item.label}{item.id === 'activity' && pendingJobs.length > 0 && <span>{pendingJobs.length}</span>}</button>)}
    </nav>

    <div hidden={section !== 'windows'}><WindowsPanel data={data} deviceId={deviceId} busy={busy} act={act} /></div>
    {!data && <div className={styles.loading} role="status">Đang tải tài khoản và phiên trình duyệt…</div>}
    <div hidden={section !== 'accounts'}>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><h2>Tài khoản & phiên</h2><p>{data?.accounts.length ?? 0} tài khoản đang hiển thị</p></div><Badge>{selected.length}/20 đã chọn</Badge></div>
        <div className={styles.filters}>
          <form className={styles.search} onSubmit={event => { event.preventDefault(); groupRequest.current++; setLoadingPostGroup(false); setPostGroup(''); setSelected([]); setFilter('q=' + encodeURIComponent(query)); }}>
            <Search size={17} /><input aria-label="Tìm username" value={query} onChange={event => setQuery(event.target.value)} placeholder="Tìm username…" /><button className="btn" disabled={busy}>Tìm kiếm</button>
          </form>
          <label className={styles.inlineLabel}>Chọn nhóm<select aria-label="Chọn nhóm tài khoản" value={postGroup} disabled={busy} onChange={event => void selectPostingGroup(event.target.value)}><option value="">Tất cả nhóm</option><option value="none">Không nhóm</option>{data?.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
        </div>
        <div className={styles.selectionBar}>
          <span><b>{selected.length}</b> đã chọn</span>
          <button className="btn btn-quiet" disabled={!selected.length || busy} onClick={() => { groupRequest.current++; setLoadingPostGroup(false); setSelected([]); setPostGroup(''); }}>Bỏ chọn</button>
          <div className={styles.selectionButtons}>
            <Link href="/" className="btn"><Play size={15} />Mở / Ẩn bài ở danh sách TikTok</Link>
            <button className="btn" disabled={!selected.length || loadingPostGroup} onClick={() => setSection('posting')}><Send size={15} />Đăng bài</button>
          </div>
        </div>
        <div className={styles.table}><table><thead><tr>
          <th><input aria-label="Chọn 20 tài khoản đầu đang hiển thị" type="checkbox" checked={allVisibleSelected} disabled={busy || loadingPostGroup || !toggleableAccounts.length} onChange={event => { setPostGroup(''); setSelected(event.target.checked ? toggleableAccounts.map(account => account.id) : []); }} /></th>
          <th>Tài khoản TikTok</th><th>Proxy lần mở tới</th><th>Phiên trình duyệt</th><th>Máy lưu hồ sơ</th><th><span className={styles.srOnly}>Thao tác hồ sơ</span></th>
        </tr></thead><tbody>{data?.accounts.map(account => {
          const profile = data.profiles.find(profile => profile.accountId === account.id);
          const device = data.devices.find(device => device.id === profile?.deviceId);
          const hideJob = data.jobs.find(job => job.accountId === account.id && job.kind === 'hide'); // newest first
          const hiding = hideJob && ['queued', 'claimed', 'running'].includes(hideJob.state) ? hideJob : null;
          const hide = hideJob ? hideResult(hideJob) : null;
          return <tr key={account.id} className={selected.includes(account.id) ? styles.selectedRow : ''}>
            <td><input aria-label={`Chọn ${account.username}`} type="checkbox" checked={selected.includes(account.id)} disabled={busy || loadingPostGroup || (!selected.includes(account.id) && selected.length >= 20)} onChange={event => changeSelection(account.id, event.target.checked)} /></td>
            <td><b>@{account.username}</b><small>{data.groups.find(group => group.id === account.groupId)?.name ?? 'Không nhóm'}</small></td>
            <td>{connection(account)}{profile && <small>Phiên gần nhất · {profile.proxyLabel}</small>}{configurationChanged(account) && <small>Cấu hình mới áp dụng khi mở lại</small>}</td>
            <td><Badge tone={profile?.status === 'logged_in' ? 'good' : ['error', 'wrong_account', 'needs_verification', 'interrupted'].includes(profile?.status ?? '') ? 'warn' : 'neutral'}>{profile ? labels[profile.status] ?? profile.status : 'Chưa mở'}</Badge>{profile && <small>{new Date(profile.updatedAt * 1000).toLocaleString('vi-VN')}</small>}
              {hideJob && (hiding || hideJob.createdAt > data.now - 86400) && <div className={styles.hideStatus} role="status">
                <Badge tone={hiding ? 'warn' : hideJob.state === 'done' ? 'good' : 'danger'}><EyeOff size={12} />{hiding ? (hiding.state === 'running' ? 'Đang ẩn bài' : 'Chờ máy ẩn bài') : hideJob.state === 'done' ? 'Đã ẩn hết bài công khai' : 'Ẩn bài chưa xong'}</Badge>
                {hide && <small>{hideSummary(hide)}</small>}
                {hiding ? hide?.message && <small>{hide.message}</small> : hideJob.error && <small>{errorMessages[hideJob.error] ?? hideJob.error}</small>}
              </div>}</td>
            <td>{device?.name ?? '—'}{device && <small>{online.some(item => item.id === device.id) ? 'Online' : 'Offline'}</small>}</td>
            <td>{profile &&<button className="btn btn-quiet" disabled={busy} onClick={async () => {
              if (await confirmDialog({ title: 'Tạo hồ sơ trên máy khác', message: `Xác nhận đã dừng browser của @${account.username} trên máy cũ. Hồ sơ mới cần đăng nhập lại.`, confirmLabel: 'Tạo hồ sơ mới' })) void act('profiles/relocate', { accountId: account.id, confirmStopped: true });
            }}>Chuyển máy</button>}</td>
          </tr>;
        })}</tbody></table></div>
        {data && !data.accounts.length && <div className={styles.empty}><Users size={30} /><b>Chưa có tài khoản phù hợp</b><span>Thay đổi tìm kiếm hoặc chọn nhóm khác.</span><Link href="/" className="btn">Xem tài khoản TikTok</Link></div>}
        <div className={styles.accountOptions}>
          <div className={styles.row}><label>Proxy cho tài khoản đã chọn<select value={mode} onChange={event => setMode(event.target.value)}><option value="inherit">Dùng proxy của nhóm</option><option value="custom">Dùng proxy riêng</option><option value="spread">Chia đều nhóm proxy</option><option value="direct">Không dùng proxy</option></select></label>
            {mode === 'custom' && <label>Proxy riêng<select value={proxyId} onChange={event => setProxyId(event.target.value)}><option value="">Chọn proxy</option>{data?.proxies.map(proxy => <option key={proxy.id} value={proxy.id}>{proxy.name}</option>)}</select></label>}
            {mode === 'spread' && <label>Nhóm proxy<select value={spreadGroup} onChange={event => setSpreadGroup(event.target.value)}><option value="">Chọn nhóm proxy</option>{proxyGroups.filter(g => g.name).map(g => <option key={g.name} value={g.name}>{g.name} ({g.list.filter(p => p.enabled).length} proxy)</option>)}</select></label>}
            {mode === 'spread'
              ? <button className="btn" disabled={busy || loadingPostGroup || !selected.length || !spreadGroup} title="Mỗi tài khoản nhận một proxy trong nhóm; proxy đang có ít tài khoản nhất được chia trước" onClick={() => void act('proxies/distribute', { ids: selected, groupName: spreadGroup })}>Chia đều</button>
              : <button className="btn" disabled={busy || loadingPostGroup || !selected.length || (mode === 'custom' && !proxyId)} onClick={() => void act('assign', { ids: selected, mode, proxyId: mode === 'custom' ? Number(proxyId) : null })}>Gán proxy</button>}
          </div>
        </div>
      </section>
    </div>

    <div hidden={section !== 'posting'}>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><h2>Đăng video từ thư mục</h2><p>{selected.length ? `${readyCount}/${selected.length} tài khoản sẵn sàng trên máy đã chọn` : 'Chọn tài khoản để chuẩn bị đăng bài'}</p></div><Badge tone={canPost ? 'good' : 'neutral'}>{readyCount} sẵn sàng</Badge></div>
        <div className={styles.postingLayout}>
          <div className={styles.postForm}>
            <label>Chọn theo nhóm<select aria-label="Chọn theo nhóm" value={postGroup} onChange={event => void selectPostingGroup(event.target.value)} disabled={busy}><option value="">Dùng tài khoản đã chọn</option><option value="none">Không nhóm</option>{data?.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
            <label>Thư mục video trên máy Windows<input value={postFolder} onChange={event => setPostFolder(event.target.value)} placeholder={'D:\\Videos\\TikTok'} /><small>Gán cho một tài khoản hoặc dùng chung cho các tài khoản đã chọn.</small></label>
            <label>Nội dung bài đăng<textarea value={postCaption} onChange={event => setPostCaption(event.target.value)} maxLength={2200} rows={4} placeholder="Để trống để dùng tên video" /><small className={styles.characterCount}>{postCaption.length}/2200</small></label>
            <button className="btn" disabled={busy || loadingPostGroup || !selected.length || !connectedDevice || !postFolder.trim()} onClick={() => void act('posting/save', { ids: selected, deviceId, folder: postFolder, caption: postCaption })}><FolderOpen size={16} />Gán thư mục cho {selected.length} tài khoản</button>
          </div>
          <div className={styles.publishBox}>
            <Send size={24} /><h3>Lượt đăng tiếp theo</h3>
            <div><strong>{selected.length}</strong><span>tài khoản đã chọn</span></div>
            <p>Mỗi tài khoản đăng lần lượt số video chưa dùng (theo tên file) bạn chọn. Đăng ngay hoặc hẹn giờ bằng lịch TikTok; có thể xóa file sau khi đăng.</p>
            <div className={styles.row} style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
              <label className={styles.inlineLabel}>Số bài / tài khoản<input type="number" min={1} max={10} value={perAccount} onChange={e => setPerAccount(Math.min(10, Math.max(1, Math.floor(Number(e.target.value) || 1))))} style={{ width: 70 }} /></label>
              <label className={styles.inlineLabel}>Thời gian<select value={postMode} onChange={e => setPostMode(e.target.value as 'now' | 'at' | 'window')}><option value="now">Đăng ngay</option><option value="at">Giờ cụ thể</option><option value="window">Ngẫu nhiên trong khung</option></select></label>
            </div>
            {postMode === 'at' && <label className={styles.inlineLabel}>Ngày giờ<input type="datetime-local" value={postAt} onChange={e => setPostAt(e.target.value)} /></label>}
            {postMode === 'window' && <div className={styles.row} style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
              <label className={styles.inlineLabel}>Ngày<input type="date" value={postDate} onChange={e => setPostDate(e.target.value)} /></label>
              <label className={styles.inlineLabel}>Từ<input type="time" value={postStart} onChange={e => setPostStart(e.target.value)} /></label>
              <label className={styles.inlineLabel}>Đến<input type="time" value={postEnd} onChange={e => setPostEnd(e.target.value)} /></label>
            </div>}
            <label className={styles.inlineLabel} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><input type="checkbox" checked={deleteAfter} onChange={e => setDeleteAfter(e.target.checked)} />Xóa file sau khi đăng thành công</label>
            <button className="btn btn-primary" disabled={!canPost} onClick={() => void publish()}><Send size={16} />{postMode === 'now' ? (perAccount > 1 ? `Đăng ${perAccount} video / tài khoản` : 'Đăng video tiếp theo') : `Lên lịch đăng${perAccount > 1 ? ` ${perAccount}/TK` : ''}`}</button>
            {!canPost && <small>{!selected.length ? 'Chọn tài khoản trong mục Tài khoản hoặc chọn nhóm.' : 'Xem trạng thái từng tài khoản bên dưới để hoàn tất chuẩn bị.'}</small>}
            <button className="btn btn-quiet" disabled={!selected.length || !selectedDevice || busy || loadingPostGroup} onClick={() => void act('jobs', { kind: 'open', ids: selected, deviceId, autofill })}><Play size={15} />Mở phiên đã chọn</button>
          </div>
        </div>
        <div className={`${styles.table} ${styles.postingTable}`}><table><thead><tr><th>Tài khoản</th><th>Thư mục đã gán</th><th>Máy Windows</th><th>Trạng thái đăng bài</th></tr></thead><tbody>{selectedAccounts.map(account => {
          const config = data?.posting.find(config => config.accountId === account.id);
          const state = readiness(account);
          return <tr key={account.id}><td data-label="Tài khoản"><b>@{account.username}</b></td><td data-label="Thư mục" className={styles.path}>{config?.folder ?? 'Chưa gán'}</td><td data-label="Máy Windows">{data?.devices.find(device => device.id === config?.deviceId)?.name ?? '—'}</td><td data-label="Trạng thái"><Badge tone={state.tone}>{state.text}</Badge></td></tr>;
        })}</tbody></table></div>
        {!selected.length && <div className={styles.empty}><Users size={28} /><b>Chưa chọn tài khoản</b><button className="btn" onClick={() => setSection('accounts')}>Chọn tài khoản TikTok</button></div>}
      </section>
    </div>

    <div hidden={section !== 'register'}>
      <section className={styles.panel}>
        <div className={styles.sectionHeading}><div><h2>Đăng ký tài khoản TikTok</h2>
          <p>Mỗi email mở một trình duyệt mới (nằm trong Browser Manager) và tự đăng ký bằng email: chọn ngày sinh, điền email + mật khẩu, bấm Gửi mã, lấy mã từ hộp thư (OAuth hoặc mật khẩu mail), bấm Next, bỏ qua bước đặt username. <b>Bạn chỉ giải captcha khi nó hiện</b> — chương trình chờ bạn giải xong rồi làm tiếp. Xong là tài khoản tự lưu với @username thật, trình duyệt giữ đăng nhập.</p></div></div>
        <div className={styles.form}>
          <label className={styles.wide}>Email (mỗi dòng một hộp thư: <code>email|mật khẩu|refresh_token|client_id</code> hoặc <code>email|mật khẩu</code>, tối đa 20)
            <textarea rows={5} value={regLines} onChange={event => setRegLines(event.target.value)} placeholder={'abc@hotmail.com|matkhau|M.C5xx_BAY.0.U.-Cg…|9e5f94bc-e8a4-4e73-b8be-63364c29d753\nxyz@outlook.com|matkhau'} /></label>
          <small className={styles.hint}>Mail có OAuth (refresh token + client id) thì mã TikTok gửi về được tự lấy qua OAuth, không cần mở hộp thư; thứ tự token/client id không quan trọng. Không có token thì dùng mật khẩu mail. Mật khẩu TikTok được tạo ngẫu nhiên và lưu mã hóa cùng tài khoản.</small>
          <label>Nhóm tài khoản<select value={regGroup} onChange={event => setRegGroup(event.target.value)}><option value="">Không nhóm</option>{data?.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
          <label>Proxy<select value={regProxyGroup} onChange={event => setRegProxyGroup(event.target.value)}><option value="">Theo nhóm tài khoản</option>{proxyGroups.filter(g => g.name).map(g => <option key={g.name} value={g.name}>Chia đều nhóm proxy {g.name} ({g.list.filter(p => p.enabled).length})</option>)}</select></label>
          <div className={styles.row}>
            <button className="btn btn-primary" disabled={busy || !regLines.trim()} onClick={() => void act('registrations/create', { lines: regLines, groupId: regGroup ? Number(regGroup) : null, proxyGroup: regProxyGroup || null, deviceId: selectedDevice?.id ?? null })}><UserPlus size={16} />Tạo &amp; mở đăng ký</button>
            {!selectedDevice && <small className={styles.hint}>Chưa chọn máy Windows online: tài khoản vẫn được tạo, bấm “Mở đăng ký” sau.</small>}
          </div>
        </div>
        <div className={styles.table}><table><thead><tr><th>Email</th><th>Tài khoản</th><th>Trạng thái</th><th><span className={styles.srOnly}>Thao tác</span></th></tr></thead><tbody>
          {data?.registrations.map(r => <tr key={r.accountId}>
            <td>{r.email}<small>{new Date(r.createdAt * 1000).toLocaleString('vi-VN')}</small></td>
            <td><b>@{r.username}</b></td>
            <td><Badge tone={r.state === 'done' ? 'good' : r.state === 'opened' ? 'warn' : 'neutral'}>{r.state === 'done' ? 'Đã đăng ký' : r.state === 'opened' ? 'Đang đăng ký — chờ bạn trong trình duyệt' : 'Chờ mở'}</Badge>
              {r.state === 'done' && r.doneAt && <small>{new Date(r.doneAt * 1000).toLocaleString('vi-VN')}</small>}</td>
            <td>{r.state !== 'done' && <button className="btn" disabled={busy || !selectedDevice} onClick={() => void act('jobs', { kind: 'register', ids: [r.accountId], deviceId })}>Mở đăng ký</button>}</td>
          </tr>)}
        </tbody></table></div>
        {data && !data.registrations.length && <div className={styles.empty}><UserPlus size={28} /><b>Chưa có tài khoản đăng ký</b><span>Dán danh sách email ở trên để bắt đầu.</span></div>}
      </section>
    </div>

    <div hidden={section !== 'proxies'}>
      <div className={styles.proxyLayout}>
        <section className={styles.panel}>
          <div className={styles.sectionHeading}><div><h2>Danh sách proxy</h2><p>{data?.proxies.length ?? 0} proxy</p></div><button className="btn btn-primary" onClick={() => { setProxy(blankProxy); setEditing(true); }}><Plus size={16} />Thêm proxy</button></div>
          <datalist id="proxy-group-names">{proxyGroups.filter(g => g.name).map(g => <option key={g.name} value={g.name} />)}</datalist>
          {data && !!data.proxies.length && <div className={styles.groupBox}>
            <div className={styles.groupBoxHead}><b>Nhóm proxy</b><small>Dùng để “Chia proxy” đều cho nhiều tài khoản (tab tài khoản TikTok hoặc mục Proxy tài khoản).</small></div>
            <div className={styles.groupChips}>
              {proxyGroups.filter(g => g.name).map(g => <span key={g.name} className={styles.groupChip}>
                <b>{g.name}</b><small>{g.list.length} proxy · {g.list.filter(p => p.enabled).length} bật</small>
                <button type="button" className="btn btn-quiet" onClick={() => setPickedProxies(g.list.map(p => p.id))}>Chọn cả nhóm</button>
              </span>)}
              {!proxyGroups.some(g => g.name) && <small className={styles.hint}>Chưa có nhóm nào. Tick các proxy bên dưới, gõ tên nhóm (VD: Korea) rồi bấm “Đưa vào nhóm”.</small>}
            </div>
            <div className={styles.row}>
              <input list="proxy-group-names" maxLength={60} aria-label="Tên nhóm proxy" placeholder="Tên nhóm, VD: Korea" value={groupTarget} onChange={event => setGroupTarget(event.target.value)} />
              <button className="btn btn-primary" disabled={busy || !pickedProxies.length || !groupTarget.trim()} onClick={() => void act('proxies/group', { ids: pickedProxies, groupName: groupTarget })}>Đưa {pickedProxies.length || ''} proxy vào nhóm</button>
              {!!pickedProxies.length && <button className="btn btn-quiet" disabled={busy} onClick={() => void act('proxies/group', { ids: pickedProxies, groupName: '' })}>Bỏ khỏi nhóm</button>}
              {!!pickedProxies.length && <button className="btn btn-quiet" disabled={busy} onClick={() => setPickedProxies([])}>Bỏ chọn</button>}
            </div>
          </div>}
          {editing && <form className={styles.form} onSubmit={event => { event.preventDefault(); void act('proxies/save', proxy); }}>
            <h3>{proxy.id ? 'Sửa proxy' : 'Thêm proxy'}</h3>
            <label>Tên<input required value={proxy.name} onChange={event => setProxy({ ...proxy, name: event.target.value })} /></label>
            <label>Nhóm proxy<input list="proxy-group-names" maxLength={60} placeholder="VD: Mexico (để trống nếu không nhóm)" value={proxy.groupName} onChange={event => setProxy({ ...proxy, groupName: event.target.value })} /></label>
            {proxy.id
              ? <label className={styles.wide}>Proxy<input required placeholder="host:port@user@pass" value={proxy.server} onChange={event => setProxy({ ...proxy, server: event.target.value })} /></label>
              : <label className={styles.wide}>Proxy (mỗi dòng một proxy)<textarea required rows={4} placeholder={'host:port@user@pass\nhost:port@user@pass'} value={proxy.server} onChange={event => setProxy({ ...proxy, server: event.target.value })} /></label>}
            <small className={styles.hint}>Dán cả chuỗi: <code>host:port@user@pass</code>. Cũng nhận <code>host:port</code>, <code>user:pass@host:port</code>, <code>http://…</code>, <code>socks5://…</code>{proxy.id ? ' — để trống phần user:pass thì giữ nguyên thông tin cũ.' : '. Dán nhiều dòng để thêm cả nhóm một lần: tên tự đánh số “Tên 1”, “Tên 2”…'}</small>
            <label><input type="checkbox" checked={proxy.enabled} onChange={event => setProxy({ ...proxy, enabled: event.target.checked })} />Bật proxy</label>
            {!!proxy.id && <><label><input type="checkbox" checked={proxy.clearUsername} onChange={event => setProxy({ ...proxy, clearUsername: event.target.checked })} />Xóa username đã lưu</label><label><input type="checkbox" checked={proxy.clearPassword} onChange={event => setProxy({ ...proxy, clearPassword: event.target.checked })} />Xóa password đã lưu</label></>}
            <div className={styles.row}><button className="btn btn-primary" disabled={busy}>Lưu</button><button type="button" className="btn" disabled={busy} onClick={() => { setEditing(false); setProxy(blankProxy); }}>Hủy</button></div>
          </form>}
          {data && proxyGroups.map(group => <div key={group.name || '-'} className={styles.proxyGroup}>
            <div className={styles.proxyGroupTitle}><b>{group.name || 'Chưa có nhóm'}</b><small>{group.list.length} proxy · {group.list.filter(p => p.enabled).length} đang bật</small></div>
          {group.list.map(proxy => {
            const check = data.checks.find(check => check.proxyId === proxy.id && check.deviceId === deviceId && check.revision === proxy.revision);
            return <div key={proxy.id} className={styles.proxy}>
              <div className={styles.proxyHeading}><label className={styles.proxyPick}><input type="checkbox" aria-label={`Chọn proxy ${proxy.name}`} checked={pickedProxies.includes(proxy.id)} onChange={event => setPickedProxies(list => event.target.checked ? [...list, proxy.id] : list.filter(id => id !== proxy.id))} /><b>{proxy.name}</b></label><Badge tone={!proxy.enabled ? 'neutral' : check?.ip ? 'good' : check?.error ? 'warn' : 'neutral'}>{!proxy.enabled ? 'Đã tắt' : check?.ip ? 'Kết nối tốt' : check?.error ? 'Kiểm tra thất bại' : 'Chưa kiểm tra'}</Badge></div>
              <code>{proxy.server}</code><small>{check?.ip ? `IP ${check.ip} · ${check.latency ?? '?'} ms` : 'Kiểm tra từ máy Windows đang chọn'} · {proxy.hasPassword ? 'Đã lưu mật khẩu' : 'Không có mật khẩu'}</small>
              <div className={styles.row}><button className="btn" disabled={busy || !selectedDevice || !proxy.enabled} onClick={() => void act('jobs', { kind: 'check_proxy', proxyId: proxy.id, deviceId })}>Kiểm tra</button><button className="btn" disabled={busy} onClick={() => { setProxy({ ...blankProxy, id: proxy.id, name: proxy.name, server: proxy.server, enabled: !!proxy.enabled, groupName: proxy.groupName ?? '' }); setEditing(true); }}>Sửa</button><button className="btn btn-quiet" disabled={busy} onClick={async () => { if (await confirmDialog({ message: `Xóa proxy ${proxy.name}?`, confirmLabel: 'Xóa', danger: true })) void act('proxies/delete', { id: proxy.id }); }}>Xóa</button></div>
            </div>;
          })}
          </div>)}
          {data && !data.proxies.length && !editing && <div className={styles.empty}><Shield size={30} /><b>Chưa có proxy</b><span>Thêm proxy để gán cho tài khoản hoặc nhóm.</span></div>}
        </section>
        <section className={styles.panel}><div className={styles.sectionHeading}><div><h2>Proxy theo nhóm tài khoản</h2><p>Proxy chung cho cả một nhóm tài khoản TikTok. Áp dụng từ lần mở browser tiếp theo.</p></div></div>
          {data?.groups.map(group => <label className={styles.group} key={group.id}>{group.name}<select aria-label={`Proxy nhóm ${group.name}`} disabled={busy} value={group.proxyId ?? ''} onChange={event => void act('assign', { groupId: group.id, proxyId: event.target.value ? Number(event.target.value) : null })}><option value="">Không dùng proxy</option>{data.proxies.map(proxy => <option key={proxy.id} value={proxy.id}>{proxy.name}</option>)}</select></label>)}
          {data && !data.groups.length && <div className={styles.empty}><Users size={28} /><span>Chưa có nhóm tài khoản.</span></div>}
        </section>
      </div>
    </div>

    <div hidden={section !== 'devices'}>
      <section className={`${styles.panel} ${styles.download}`}>
        <div className={styles.downloadHead}>
          <div className={styles.deviceIcon}><Download size={22} /></div>
          <div><h2>Tải chương trình Windows</h2><p>Social Manager Browser {AGENT_RELEASE.version} · Windows 10/11 64-bit · {(AGENT_RELEASE.size / 1048576).toFixed(0)} MB · phát hành {new Date(AGENT_RELEASE.date).toLocaleDateString('vi-VN')}</p></div>
          <a className="btn btn-primary" href={AGENT_RELEASE.url} rel="noopener"><Download size={16} />Tải về (.zip)</a>
        </div>
        <ol className={styles.steps}>
          <li><b>Giải nén</b> file ZIP vào một thư mục cố định (ví dụ <code>D:\SocialManagerBrowser</code>).</li>
          <li>Mở <b>Setup.vbs</b>, đăng nhập bằng tài khoản website này.</li>
          <li>Đợi báo <b>Đã kết nối</b> — lần đầu tải trình duyệt khoảng 1,4 GB. Máy sẽ hiện ở danh sách bên dưới và tự chạy mỗi khi bật máy.</li>
        </ol>
        <small className={styles.hint}>Cập nhật: chạy <code>Stop.cmd</code>, giải nén bản mới đè vào cùng thư mục, mở lại <code>Setup.vbs</code> — máy và hồ sơ trình duyệt giữ nguyên. Cần Microsoft Edge (có sẵn trên Windows). SHA-256: <code className={styles.hash}>{AGENT_RELEASE.sha256}</code> · <a href={AGENT_RELEASE.page} rel="noopener">ghi chú phát hành</a></small>
      </section>
      <section className={styles.panel}><div className={styles.sectionHeading}><div><h2>Máy Windows</h2><p>{online.length} online · {availableDevices.length} máy đã ghép</p></div></div>
        {availableDevices.map(device => <div key={device.id} className={styles.device}><div className={styles.deviceIcon}><Monitor size={22} /></div><div className={styles.deviceInfo}><b>{device.name}</b><small>Windows · v{device.version}{agentOutdated(device.version) && <> · <a className={styles.update} href={AGENT_RELEASE.url} rel="noopener">Có bản mới {AGENT_RELEASE.version} — tải về</a></>}</small><small>Lần kết nối gần nhất · {new Date(device.lastSeenAt * 1000).toLocaleString('vi-VN')}</small></div><Badge tone={online.some(item => item.id === device.id) ? 'good' : 'warn'}>{online.some(item => item.id === device.id) ? 'Online' : 'Offline'}</Badge><button className="btn btn-quiet" disabled={busy} onClick={async () => { if (await confirmDialog({ title: 'Ngắt kết nối máy', message: `Ngắt ${device.name}? Các phiên sẽ đóng khi máy nhận thu hồi hoặc hết quyền chạy trong 90 giây.`, confirmLabel: 'Ngắt kết nối', danger: true })) void act('devices/revoke', { id: device.id }); }}>Ngắt kết nối</button></div>)}
        {data && !availableDevices.length && <div className={styles.empty}><Monitor size={30} /><b>Chưa có máy kết nối</b></div>}
      </section>
    </div>

    <div hidden={section !== 'activity'}>
      <section className={styles.panel}><div className={styles.sectionHeading}><div><h2>Hàng đợi & lịch sử</h2><p>{pendingJobs.length} lệnh chờ · số cửa sổ chạy cùng lúc chỉnh ở tab Trình duyệt</p></div></div>
        <div className={styles.table}><table><thead><tr><th>Thao tác</th><th>Tài khoản / proxy</th><th>Trạng thái</th><th>Thời gian</th><th><span className={styles.srOnly}>Hủy lệnh</span></th></tr></thead><tbody>{data?.jobs.map(job => <tr key={job.id}>
          <td>{kindLabels[job.kind] ?? job.kind}{(() => { const r = hideResult(job); return r && <small>{hideSummary(r)}</small>; })()}</td>
          <td>{data.accounts.find(account => account.id === job.accountId)?.username ?? (job.accountId ? `#${job.accountId}` : data.proxies.find(proxy => proxy.id === job.proxyId)?.name)}</td>
          <td><Badge tone={job.state === 'done' ? 'good' : job.state === 'error' ? 'danger' : ['queued', 'claimed', 'running'].includes(job.state) ? 'warn' : 'neutral'}>{labels[job.state] ?? job.state}</Badge>{job.error && <small>{errorMessages[job.error] ?? job.error}</small>}</td>
          <td>{new Date(job.createdAt * 1000).toLocaleString('vi-VN')}</td><td>{['queued', 'claimed'].includes(job.state) && <button className="btn" disabled={busy} onClick={() => void act('jobs/cancel', { id: job.id })}>Hủy</button>}</td>
        </tr>)}</tbody></table></div>
        {data && !data.jobs.length && <div className={styles.empty}><History size={30} /><b>Chưa có hoạt động</b><span>Lệnh mở, đóng và đăng bài sẽ xuất hiện tại đây.</span></div>}
      </section>
    </div>
  </div>;
}
