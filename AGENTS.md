# Quy tắc làm việc với TicketFlow

- Đọc kế hoạch dự án và ADR liên quan. Triển khai một task đủ dependency trong mỗi PR.
- Chọn skill trong `.agents/skills/` theo task và đọc `SKILL.md` tương ứng. Xem hướng dẫn MCP trong `docs/codex-setup.md` khi cần tra tài liệu hoặc kiểm tra UI.
- Giữ API NestJS ở dạng modular monolith. Worker dùng entrypoint riêng. Đặt nghiệp vụ tại use case, giữ controller mỏng.
- Khi thêm đặt vé, giữ PostgreSQL làm nguồn trạng thái chuẩn. Mọi thay đổi lock, deadline, idempotency hoặc queue phải có test cho race/retry và cập nhật ADR khi đổi quyết định.
- Giữ TypeScript strict. Khi đổi API, đồng bộ OpenAPI và client types. Khi đổi schema, kiểm tra migration từ DB sạch và bản trước.
- Chạy kiểm tra mục tiêu rồi chạy lint, typecheck, test và build trước bàn giao. Báo kết quả thực tế, các mục chưa xác minh và giới hạn môi trường.
- Bắt buộc dùng `$task-self-review` sau khi triển khai, trước khi đánh dấu task hoàn thành hoặc bắt đầu task tiếp theo. Chỉ chuyển task khi review kết luận **Sẵn sàng**.
- Giữ secrets ngoài Git, giữ thay đổi sẵn có của người dùng. Chỉ commit, push và mở PR khi được giao. Số liệu benchmark phải có kết quả đo kèm cấu hình.
