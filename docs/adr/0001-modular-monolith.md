# ADR 0001 · Modular monolith

**Trạng thái** — Chấp nhận.

TicketFlow cần cập nhật giữ chỗ, thanh toán, vé và outbox trong một transaction PostgreSQL. API dùng NestJS với module theo miền nghiệp vụ. Worker dùng một Nest application context độc lập để chạy các tác vụ nền khi chúng được triển khai. React là một ứng dụng riêng trong cùng workspace.

Controller gọi use case qua ranh giới module. Use case điều phối transaction khi nhiều module tham gia một thay đổi nghiệp vụ. Redis phục vụ cache và rate limit. RabbitMQ chuyển thông điệp từ outbox sang consumer. Các adapter này sẽ được bổ sung theo roadmap.

Xem xét tách service khi số đo cho thấy nhu cầu mở rộng hoặc triển khai độc lập, sau khi đã xác định cách giữ invariant qua ranh giới transaction.

Tham khảo [NestJS standalone applications](https://docs.nestjs.com/standalone-applications).
