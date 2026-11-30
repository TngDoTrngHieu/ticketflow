---
name: test-and-benchmark
description: Thiết kế test tích hợp, race test, kiểm thử trình duyệt hoặc đo tải k6 cho TicketFlow.
---

# test-and-benchmark

- Xác định acceptance trước khi chọn tầng test. Dùng Testcontainers và SQL hậu kiểm cho invariant, dùng Playwright cho thao tác buyer/admin và trạng thái UI.
- Chỉ chạy tải trên môi trường TicketFlow do người dùng kiểm soát. Ghi SHA, topology, fixture, offered/achieved rate, p95, dropped iterations và unexpected errors. Tách 409 nghiệp vụ khỏi lỗi hệ thống.
- Lưu raw output và lệnh tái lập. Khi chưa chạy, ghi rõ chưa đo. Các script được bổ sung theo từng task.
