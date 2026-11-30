---
name: reliable-messaging
description: Triển khai hoặc rà soát signed payment callback, transactional outbox, RabbitMQ retry và notification dedup của TicketFlow.
---

# reliable-messaging

- Đọc mục 4.3–4.4. Vẽ ranh giới commit, publish, broker confirm và consumer ack cho thay đổi đang làm.
- Xử lý replay cùng event ID và hash, message gửi trùng, publish unroutable và lease hết hạn. Ghi dedup cùng side effect nội bộ, rồi mới ack. Giữ nguyên message ID khi retry.
- Dùng simulator và broker test. Ghi lại kết quả khi worker chết sau confirm và khi consumer chết sau commit. Kiểm tra notification, booking và outbox bằng dữ liệu đã commit.
