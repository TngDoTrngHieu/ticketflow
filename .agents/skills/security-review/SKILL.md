---
name: security-review
description: Kiểm tra phòng thủ cho auth, phân quyền tài nguyên, webhook, dữ liệu nhạy cảm hoặc cấu hình deploy của TicketFlow.
---

# security-review

- Xem quyền theo route và theo đối tượng. Xác nhận database query scope theo user, admin chỉ được cấp bằng quy trình riêng và webhook kiểm tra chữ ký trên raw body.
- Kiểm thử bằng fixture local với token hết hạn, role sai, owner khác, chữ ký sai và refresh replay. Xác nhận response và logs không lộ token hoặc payload nhạy cảm.
- Bàn giao phát hiện, nơi sửa, test phòng hồi quy. Dùng tài khoản và secrets giả trong mọi ví dụ.
