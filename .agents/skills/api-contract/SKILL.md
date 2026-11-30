---
name: api-contract
description: Thêm hoặc sửa HTTP endpoint, DTO, OpenAPI hay generated React client của TicketFlow.
---

# api-contract

- Đọc mục API contract. Ghi phương thức, path, actor, quyền sở hữu, input, response và mã lỗi trước khi sửa.
- Nghiệm thu bằng request thật. Kiểm tra status, headers và body, đặc biệt owner khác, retry cùng key, cursor và JSON tiền dạng chuỗi khi có liên quan.
- Cập nhật OpenAPI và generate client types khi hạ tầng tồn tại. Kiểm tra contract và chạy typecheck.
