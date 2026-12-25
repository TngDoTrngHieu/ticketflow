# ADR 0003 · Check-in bằng mã QR

QR dùng mã UUID sẵn có của vé, không chứa thông tin người mua. Admin chọn sự kiện trước khi quét. API tra mã trong phạm vi sự kiện đã chọn và chỉ ghi nhận vé đã phát.

PostgreSQL lưu lần check-in đầu tiên trong `ticket_check_ins`. Khóa chính `ticket_id` phân xử các lượt quét đồng thời. Lượt quét trùng đọc lại thời gian check-in đầu tiên. Việc đọc dùng câu lệnh riêng sau khi xử lý xung đột để thấy bản ghi vừa commit ở mức `READ COMMITTED`.

Ảnh và khung hình camera được giải mã tại trình duyệt. API chỉ nhận mã vé và không lưu ảnh.
