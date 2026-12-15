# PrintKit Desktop · thử nghiệm bản quyền Windows

Chạy từ thư mục chứa package.json của ứng dụng, dùng Node 26, Rust MSVC và WebView2. Dùng chung frontend với web. Bản thử dùng SQLite và chỉ nghe tại 127.0.0.1. Không gửi file in.

## Build thử trên máy mới

```powershell
npm ci
node licensing/server.mjs init
$env:PRINTKIT_PUBLIC = node licensing/server.mjs public
$env:PRINTKIT_API = 'http://127.0.0.1:47831/activate'
node src-tauri/build-web.mjs
cargo test --manifest-path src-tauri/Cargo.toml --locked
cargo build --manifest-path src-tauri/Cargo.toml --locked
New-Item -Force -ItemType Directory release
Copy-Item src-tauri/target/debug/printkit-desktop.exe release/PrintKit-License-Test.exe
.\licensing\demo.ps1
```

Chỉ init một lần. Mỗi lần chạy demo.ps1 sẽ tạo key mới. Dùng cửa sổ PowerShell thứ hai để quản lý.

```powershell
node licensing/server.mjs list
node licensing/server.mjs create 30 1
node licensing/server.mjs revoke 2
```

Tham số revoke là ID trong list. Hạn tính từ lúc tạo. Key chỉ in ra lúc tạo. Mỗi lượt cài có mã ngẫu nhiên được bảo vệ cùng key bằng DPAPI theo tài khoản Windows. Mất cache có thể mất lượt máy. Thu hồi có hiệu lực khi xác thực lại, tối đa 7 ngày offline trên máy có đồng hồ chính xác.

## Trước khi bán

- Tách máy chủ khỏi máy khách. Đặt PRINTKIT_LICENSE_DIR ngoài thư mục dự án và ngoài web root, phân quyền riêng, sao lưu an toàn. Không đưa storage/printkit-dev, khóa ký, cơ sở dữ liệu hay công cụ quản trị vào bộ cài. Dùng cặp khóa mới cho production.
- Đặt dịch vụ sau HTTPS có giới hạn tần suất. Build với PRINTKIT_PUBLIC là khóa công khai hex và PRINTKIT_API là URL HTTPS đầy đủ kết thúc /activate. HTTP localhost chỉ dùng debug. Kiểm tra cấu hình trước phát hành.
- Chưa xử lý chống quay lui thời gian đáng tin cậy, chuyển thiết bị, quản trị nhiều người và phân quyền từng tính năng. Dialog trong phiên chỉ là UI. Luôn xác thực lại ở các API và lệnh Rust xử lý nghiệp vụ trả phí trước khi phát hành.
- Mã JavaScript vẫn có trong gói và trên web. Giữ thuật toán cần bảo mật trên server. Bản Vercel và EXE cũ chưa có khóa.

