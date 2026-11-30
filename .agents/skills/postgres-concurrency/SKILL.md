---
name: postgres-concurrency
description: Thiết kế migration, khóa PostgreSQL hoặc kiểm thử race cho ghế, hold, expiry và checkout.
---

# postgres-concurrency

- Đọc mục 3–4 của kế hoạch. Liệt kê invariant, chỉ rõ dữ liệu nào được bảo vệ bằng DB constraint và dữ liệu nào được cập nhật cùng transaction.
- Theo thứ tự reservation → ghế theo ID → payment cho reservation đã tồn tại. Tạo hold khóa ghế theo ID trước khi insert reservation mới. Kiểm tra hạn bằng giờ DB sau khi lấy đủ khóa.
- Dùng PostgreSQL thật và hai kết nối độc lập. Đồng bộ race bằng barrier hoặc xác nhận trạng thái lock. Hậu kiểm tất cả bảng liên quan sau commit.
- Test migration từ DB trống và phiên bản trước; kiểm tra SQL tham số hóa và transaction retry giữ nguyên idempotency key.
