# ADR 0006 · Đóng bán vé thủ công

Admin có thể đóng bán vé cho sự kiện đã công bố. PostgreSQL lưu thời điểm đóng riêng với giờ kết thúc bán theo lịch. Gọi lại API giữ nguyên thời điểm đóng. Khách vẫn xem được chương trình và dùng vé đã mua.

Khi giữ ghế mới, transaction khóa ghế theo thứ tự ID, lấy khóa chia sẻ trên hàng sự kiện rồi dùng giờ PostgreSQL để kiểm tra trạng thái và cửa sổ bán. Thao tác đóng bán cập nhật hàng sự kiện và dùng khóa xung đột với khóa chia sẻ. Nếu lượt giữ commit trước, lượt giữ đó vẫn có thể thanh toán đến hạn. Nếu đóng bán commit trước, yêu cầu giữ mới trả `SALE_CLOSED`. Hai lượt giữ ghế khác nhau có thể cùng giữ khóa chia sẻ. [Khóa hàng PostgreSQL](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS)
