# Social Manager Browser — chương trình Windows

Chương trình chạy trên máy Windows của bạn để website Social Manager mở trình duyệt TikTok cho từng tài khoản (mỗi tài khoản một hồ sơ trình duyệt riêng, giữ đăng nhập), đăng bài, ẩn bài, lướt feed, đổi username, đăng ký tài khoản… Mọi lệnh bấm trên website, máy này thực hiện.

## Cần có

- Windows 10 hoặc 11, 64-bit.
- Khoảng 2 GB trống (trình duyệt tải lần đầu khoảng 1,4 GB).
- Microsoft Edge (có sẵn trên Windows) — dùng cho bảng Browser Manager.
- Tài khoản đăng nhập website Social Manager.

## Cài đặt

1. Giải nén file ZIP vào một thư mục cố định, ví dụ `D:\SocialManagerBrowser` (đừng chạy thẳng trong file ZIP, đừng để ở thư mục Tải xuống rồi xóa).
2. Mở **Setup.vbs**. Nhập tài khoản và mật khẩu website, bấm **Đăng nhập**.
3. Đợi tới khi cửa sổ báo **Đã kết nối** (lần đầu tải trình duyệt khoảng 1,4 GB, có thể mất vài phút). Đóng cửa sổ Setup.

Xong. Máy hiện ở website, mục **Quản lý trình duyệt › Máy Windows**. Chương trình tự chạy mỗi khi bật máy, và có lối tắt **Browser Manager** trên Desktop để xem các trình duyệt đang mở.

## Cập nhật bản mới

Website báo **Có bản mới** khi máy đang chạy bản cũ.

1. Chạy **Stop.cmd** trong thư mục cũ (dừng chương trình, đóng các trình duyệt).
2. Tải bản mới từ website, giải nén **đè lên cùng thư mục**.
3. Mở **Setup.vbs** và đăng nhập lại. Máy được nhận lại như cũ — hồ sơ trình duyệt và đăng nhập TikTok đã lưu vẫn giữ nguyên.

## Dừng / gỡ

- **Stop.cmd**: dừng chương trình và đóng các trình duyệt nó mở.
- Gỡ hẳn: chạy Stop.cmd, xóa thư mục chương trình, và (nếu muốn xóa cả hồ sơ trình duyệt) xóa thư mục `%LOCALAPPDATA%\SocialManagerBrowser`.

## Dữ liệu và bảo mật

- Hồ sơ trình duyệt, đăng nhập TikTok đã lưu và cấu hình nằm ở `%LOCALAPPDATA%\SocialManagerBrowser`, ngoài thư mục cài đặt — cập nhật không làm mất. Không chia sẻ thư mục này.
- Mật khẩu website chỉ dùng một lần để ghép máy; mã thiết bị được Windows mã hóa (DPAPI). Cookie TikTok không gửi lên website.
- Gói kèm Node.js chính thức (đã kiểm SHA-256) — không cần cài thêm gì. `SHA256SUMS` liệt kê mã kiểm tra từng file.

## Gặp lỗi

- **Setup báo tải trình duyệt thất bại**: kiểm tra mạng, bấm Đăng nhập lại để thử tiếp.
- **Website báo máy offline**: mở lại Setup.vbs và đăng nhập (chương trình có thể đã bị dừng).
- **Báo hồ sơ đang bận (PROFILE_BUSY)**: đóng cửa sổ Camoufox của tài khoản đó rồi thử lại.

Người phát triển: mã nguồn chạy với Node ≥ 22.15 — `npm ci`, `npm run build`, `npm run setup`, `npm start`; `npm run package` tạo gói ZIP phát hành.
