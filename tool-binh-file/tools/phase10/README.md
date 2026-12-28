# PrintKit Live Graph

Chạy Start.cmd trên Windows hoặc chạy `node tools/phase10/run.mjs` ở thư mục dự án đã cài thư viện. Cần Node tương thích với Vite của PrintKit. Mở đường dẫn Graph ở cửa sổ lệnh. Nhấn Ctrl+C ở cửa sổ đó để dừng máy chủ. Máy chủ chỉ nghe tại 127.0.0.1. Mỗi lần chạy tạo một bản dựng riêng trong thư mục tạm.

- Chọn Chạy PDF mẫu để mở tab thử nghiệm riêng. Tệp PDF 4 trang được tự tạo cục bộ.
- Chọn Mở PrintKit để dùng tệp riêng. Trong bản đo, Ctrl+Shift+F12 mở Graph. Chọn đúng phiên khi mở nhiều tab. Dữ liệu bắt đầu hiển thị khi Graph kết nối.
- Chọn một dòng để xem nguồn và nút tệp Graphify tương ứng nếu có. Mã nút tệp tham chiếu bản đồ Phase 9. Nhánh cây dựa trên lần gọi thực tế được gắn đo. Các callback chưa liên kết hiện ở gốc.
- Đổi sang Thống kê thời gian để xem số lượt, trung bình và lần chậm nhất. Thời gian tính bằng ms, gồm thời gian chờ và các bước con. Không cộng các dòng lại. Màu chỉ là gợi ý. Worker gửi → nhận gồm cả khởi động, sao chép và chờ lập lịch. Long task có thể trùng với các bước khác. FPS đo nhịp requestAnimationFrame, heap là ước tính của trình duyệt.
- Tối đa 8 phiên và 3.000 bước gần nhất mỗi phiên. Cây hiển thị tối đa 300 dòng. Xuất JSON lưu lịch sử còn trong bộ nhớ, không ghi nội dung hay tên tệp người dùng. Tạm dừng ngừng thu mới, các bước đang chạy có thể vẫn kết thúc. Việc đo có chi phí và thay đổi thời gian thực thi.
- Bộ đo chỉ chạy với cấu hình riêng trong run.mjs. Bản phát hành và EXE thông thường không phát dữ liệu. Không dùng bản đo để chốt thời gian sản xuất.
