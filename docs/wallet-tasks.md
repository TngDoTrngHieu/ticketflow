# Mở rộng Vé của tôi

## WALLET-01 · Xem lại lịch sử

Phụ thuộc vào API đặt vé và thông báo đã có phân trang.
Cho phép tải thêm từng danh sách độc lập, giữ kết quả khi lỗi, thử lại đúng trang và đặt lại cả hai khi tải lại.
Đóng mã QR cũ khi làm mới dữ liệu. Kiểm tra bằng Playwright với trang thứ hai bị lỗi và luồng check-in thật.

**Sẵn sàng.** Hai test Playwright đã qua, gồm tải lại sau lỗi 503, giữ trang thông báo độc lập, đóng QR khi làm mới và cập nhật sau check-in. Lint, typecheck, unit test, build và Astryx Doctor đều đạt.

## WALLET-02 · Tìm vé

Phụ thuộc vào WALLET-01. Tìm trong các vé đã tải theo tên sự kiện, địa điểm hoặc mã vé, hỗ trợ tiếng Việt không dấu.
Giữ bộ lọc khi tải thêm, nêu rõ phạm vi tìm kiếm, không lọc thông báo và không tự mở lại QR khi xóa bộ lọc.
Kiểm tra bằng Playwright với nhiều trang, tìm không có kết quả và xóa bộ lọc.

**Sẵn sàng.** Playwright xác nhận tìm không dấu, tìm mã không phân biệt hoa thường, giữ tìm kiếm khi tải thêm và đóng QR khi xóa tìm kiếm. Cả 13 test web cùng lint, typecheck, unit test, build và Astryx Doctor đều đạt.

## WALLET-03 · Lọc từng vé chưa check-in

Phụ thuộc vào WALLET-02 và trạng thái vé trong ADR 0003, 0005. Khi bật lọc, chỉ hiện vé chưa check-in và không bị hủy hoặc chờ hoàn. Kết hợp với tìm kiếm, bỏ các đơn không còn vé phù hợp và khôi phục lịch sử khi tắt. Kiểm tra đơn nhiều trạng thái và thao tác bàn phím.

**Sẵn sàng.** Playwright xác nhận bộ lọc giữ đúng một vé trong đơn có bốn trạng thái, xử lý tìm kiếm không có kết quả và khôi phục vé đã dùng khi tắt lọc. Đã kiểm tra phím Space, 13 test web, 22 unit test, lint, typecheck, OpenAPI, build và Astryx Doctor. Bộ lọc chỉ dựa trên trạng thái đã tải. Máy chủ vẫn xác thực vé khi quét.
