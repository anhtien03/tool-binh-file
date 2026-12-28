# Phát hành PrintKit Desktop từ V5.6.0

Bản EXE chạy trực tiếp trên Windows. Khách dùng V5.5.1 trở xuống nhận V5.6.0 một lần và đặt vào thư mục có quyền ghi. Ứng dụng giữ dữ liệu kích hoạt theo cùng mã sản phẩm và khóa công khai của máy chủ.

## Tạo bản mới

1. Giữ nguyên PRINTKIT_API và PRINTKIT_PUBLIC của máy chủ thật. Cập nhật phiên bản trong Cargo.toml, Cargo.lock, tauri.conf.json và bài kiểm tra checkDesktopRelease.mjs. Dùng ba số, ví dụ 5.6.1.
2. Từ thư mục dự án chạy `node src-tauri/release.mjs` rồi `node tests/checkDesktopRelease.mjs`. Dùng đúng EXE trong release, không sửa file sau khi ký.
3. Tài khoản Windows đã build V5.6.0 giữ khóa ký trong %LOCALAPPDATA%\PrintKitSigning\release.dpapi. Cần bảo toàn hồ sơ Windows và khóa này. Sao chép file sang máy khác không đảm bảo giải mã được. Không đăng khóa riêng lên Git. Có thể dùng PRINTKIT_RELEASE_PEM_PATH nếu có cùng khóa riêng. Mất khóa sẽ phải phân phối lại ứng dụng với khóa mới.
4. Đăng file PrintKit-Desktop-V5.6.1.exe và file .sha256 vào GitHub Releases của anhtien03/tool-binh-file với tag v5.6.1. Tệp phát hành là công khai, phạm vi thử nghiệm chỉ điều khiển đề xuất trong app.
5. Trong Admin chọn Phiên bản, nhập 5.6.1, để trống phiên bản tối thiểu, chọn một key thử, bật tải và lưu. Thử trên bản sao trong thư mục có quyền ghi, xác nhận cập nhật xong mở được app và còn quyền xuất. Sau đó mới mở rộng cho mọi khách.
6. Nếu gặp lỗi, bỏ chọn cho phép tải và lưu. Để khôi phục máy đã cập nhật, đóng ứng dụng và đổi tên bản sao .bak trong cùng thư mục thành tên EXE cũ sau khi di chuyển bản lỗi. Máy đã cập nhật không tự hạ phiên bản.

App kiểm tra cùng lần đồng bộ bản quyền. Phiên bản tối thiểu giới hạn xuất file trên app hỗ trợ cập nhật kể từ lần đồng bộ, kể cả khi offline. Tránh bắt buộc trước khi xác nhận link tải và chữ ký hoạt động. Nếu máy mất mạng trước lúc nhận thay đổi thì chính sách cũ còn hiệu lực trong hạn đã cấp.
