import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AppWindow, Check, Download, LockKeyhole, Monitor, Puzzle, RefreshCw } from "lucide-react";
import { getCurrentUser } from "@/lib/auth";
import release from "@/generated/extension-release.json";
import { AGENT_RELEASE } from "@/lib/agent-release";
import ExtKeyCard from "./ext-key";
import McpKeyCard from "./mcp-key";
import styles from "./utilities.module.css";

export const metadata: Metadata = { title: "Tiện ích · Social Manager" };

export default async function UtilitiesPage() {
  if (!(await getCurrentUser())) redirect("/login?from=/utilities");
  const size = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 }).format(release.size / 1024);
  const agentSize = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 }).format(AGENT_RELEASE.size / 1048576);

  return (
    <div className={styles.page}>
      <header className="page-header">
        <div className="page-header-left">
          <span className="eyebrow">Công cụ cho công việc hằng ngày</span>
          <h1 className="h1-serif">Tiện ích</h1>
        </div>
        <span className={styles.count}><Puzzle size={15} aria-hidden="true" />3 tiện ích</span>
      </header>

      <div className={styles.grid}>
        <article className={styles.extension} aria-labelledby="browser-title">
          <div className={styles.cardTop}>
            <div className={styles.mark}><AppWindow size={30} strokeWidth={1.6} aria-hidden="true" /></div>
            <span className={styles.version}>v{AGENT_RELEASE.version}</span>
          </div>
          <span className={styles.category}>CHƯƠNG TRÌNH WINDOWS · CAMOUFOX</span>
          <h2 id="browser-title">Social Manager Browser</h2>
          <p className={styles.description}>
            Chạy trên máy Windows của bạn để website mở <strong>trình duyệt riêng cho từng tài khoản TikTok</strong> (giữ đăng nhập, proxy riêng)
            và làm việc trong đó theo lệnh bấm trên web. Các trình duyệt nằm gọn trong bảng <strong>Browser Manager</strong>.
          </p>
          <ul className={styles.features}>
            <li><Check size={16} aria-hidden="true" />Tự đăng nhập, tự lấy mã xác minh từ mail (OAuth)</li>
            <li><Check size={16} aria-hidden="true" />Đăng bài theo kịch bản, hẹn giờ, chia thư mục video</li>
            <li><Check size={16} aria-hidden="true" />Ẩn bài, lướt feed như người thật, đổi username</li>
            <li><Check size={16} aria-hidden="true" />Đăng ký tài khoản (bạn chỉ giải captcha)</li>
            <li><Check size={16} aria-hidden="true" />Proxy theo tài khoản / nhóm, chia đều nhóm proxy</li>
            <li><Check size={16} aria-hidden="true" />Theo dõi từng bước ngay trên website</li>
          </ul>
          <div className={styles.downloadArea}>
            <a className={`btn btn-primary ${styles.download}`} href={AGENT_RELEASE.url} rel="noopener">
              <Download size={18} aria-hidden="true" />Tải chương trình Windows
            </a>
            <div className={styles.fileInfo}><Monitor size={14} aria-hidden="true" />Windows 10/11 64-bit<span>ZIP · {agentSize} MB</span></div>
          </div>
          <ol className={`${styles.steps} ${styles.cardSteps}`}>
            <li><strong>Giải nén</strong><p>Giải nén ZIP vào một thư mục cố định, ví dụ <code>D:\SocialManagerBrowser</code>.</p></li>
            <li><strong>Mở Setup.vbs</strong><p>Đăng nhập bằng <b>tài khoản website này</b>. Lần đầu chương trình tải trình duyệt khoảng 1,4 GB.</p></li>
            <li><strong>Đợi “Đã kết nối”</strong><p>Máy hiện ở <Link href="/browser">Quản lý trình duyệt › Máy Windows</Link> và tự chạy mỗi khi bật máy. Lối tắt <b>Browser Manager</b> có trên Desktop.</p></li>
          </ol>
          <div className={styles.update}>
            <RefreshCw size={19} aria-hidden="true" />
            <div><h3>Khi có bản mới</h3><p>Website báo <b>Có bản mới</b> cạnh tên máy. Chạy <code>Stop.cmd</code>, giải nén bản mới đè vào cùng thư mục, mở lại <b>Setup.vbs</b> — máy và hồ sơ trình duyệt (đăng nhập TikTok đã lưu) giữ nguyên.</p></div>
          </div>
          <p className={styles.notice}>Cần khoảng 2 GB trống và Microsoft Edge (có sẵn trên Windows). Gói kèm Node.js chính thức — không cần cài thêm gì. Hồ sơ trình duyệt lưu ở <code>%LOCALAPPDATA%\SocialManagerBrowser</code>; cookie TikTok không gửi lên website.</p>
          <details className={styles.checksum}>
            <summary>Thông tin bản tải</summary>
            <dl><dt>Phiên bản</dt><dd>{AGENT_RELEASE.version} · {new Date(AGENT_RELEASE.date).toLocaleDateString("vi-VN")}</dd><dt>File</dt><dd>{AGENT_RELEASE.url.split("/").pop()}</dd><dt>SHA-256</dt><dd><code>{AGENT_RELEASE.sha256}</code></dd><dt>Ghi chú</dt><dd><a href={AGENT_RELEASE.page} rel="noopener">Trang phát hành</a></dd></dl>
          </details>
        </article>
        <article className={styles.extension} aria-labelledby="extension-title">
          <div className={styles.cardTop}>
            <div className={styles.mark}><LockKeyhole size={30} strokeWidth={1.6} aria-hidden="true" /></div>
            <span className={styles.version}>v{release.version}</span>
          </div>
          <span className={styles.category}>TIỆN ÍCH TRÌNH DUYỆT</span>
          <h2 id="extension-title">{release.name}</h2>
          <p className={styles.description}>
            Chuyển các bài đăng công khai sang <strong>Chỉ mình tôi</strong>.
            Tự mở Studio, lọc Mọi người và Áp dụng trước khi cuộn xử lý bài. Gặp bài lỗi thì làm bài khác rồi kiểm tra lại cuối lượt.
            Ngoài ra, khi vào một kênh <strong>YouTube</strong>, tiện ích hiện nút <strong>Lưu kênh</strong> để lưu nhanh vào Bookmark Key.
          </p>
          <ul className={styles.features}>
            <li><Check size={16} aria-hidden="true" />Tự mở Studio → Bài đăng</li>
            <li><Check size={16} aria-hidden="true" />Chọn Mọi người → Áp dụng trước khi đổi bài</li>
            <li><Check size={16} aria-hidden="true" />Lỗi hộp thoại: thử đóng, cuộn xuống làm bài khác</li>
            <li><Check size={16} aria-hidden="true" />Cuối lượt: lọc Mọi người và xử lý bài còn sót</li>
            <li><Check size={16} aria-hidden="true" />Có tiến độ, nhật ký và nút dừng</li>
            <li><Check size={16} aria-hidden="true" />Dùng phiên TikTok đang đăng nhập</li>
          </ul>
          <div className={styles.downloadArea}>
            <a className={`btn btn-primary ${styles.download}`} href={release.downloadUrl} download={release.filename}>
              <Download size={18} aria-hidden="true" />Tải extension
            </a>
            <div className={styles.fileInfo}><Monitor size={14} aria-hidden="true" />Chrome / Edge trên máy tính<span>ZIP · {size} KB</span></div>
          </div>
          <p className={styles.notice}>
            Bản thử nghiệm: đã kiểm thử DOM và cuộn/hộp thoại trên Chromium với trang mô phỏng, chưa xác minh trên TikTok Studio đăng nhập thật.
            Giao diện khác có thể khiến tiện ích dừng để bạn kiểm tra.
          </p>
          <details className={styles.checksum}>
            <summary>Thông tin bản tải</summary>
            <dl><dt>Phiên bản</dt><dd>{release.version}</dd><dt>File</dt><dd>{release.filename}</dd><dt>SHA-256</dt><dd><code>{release.sha256}</code></dd></dl>
          </details>
        </article>

        <aside className={styles.guide} aria-labelledby="install-title">
          <div className={styles.guideHeader}><span className={styles.stepLabel}>TIỆN ÍCH TRÌNH DUYỆT (EXTENSION)</span><h2 id="install-title">Cài extension trong vài bước</h2></div>
          <ol className={styles.steps}>
            <li><strong>Tải và giải nén</strong><p>Giải nén ZIP vào một thư mục cố định trên máy tính.</p></li>
            <li><strong>Mở trang tiện ích</strong><p>Nhập <code>chrome://extensions</code> hoặc <code>edge://extensions</code> vào thanh địa chỉ.</p></li>
            <li><strong>Tải thư mục đã giải nén</strong><p>Bật <b>Developer mode</b>, chọn <b>Load unpacked</b> rồi chọn thư mục chứa <code>manifest.json</code>.</p></li>
            <li><strong>Đăng nhập TikTok và bắt đầu</strong><p>Mở tiện ích, bấm <b>Ẩn tất cả bài công khai</b>. Giữ tab Studio mở đến khi bộ lọc Mọi người không còn bài.</p></li>
          </ol>
          <div className={styles.update}>
            <RefreshCw size={19} aria-hidden="true" />
            <div><h3>Khi có bản mới</h3><p>Nút tải luôn trỏ tới bản đang được phát hành trên web. Tải lại ZIP, thay các file trong thư mục cũ rồi bấm <b>Reload / Tải lại</b> ở trang tiện ích của trình duyệt.</p><p>Extension cài bằng Load unpacked không tự cập nhật trên máy của bạn.</p></div>
          </div>
        </aside>

        <ExtKeyCard />
        <McpKeyCard />
      </div>
    </div>
  );
}
