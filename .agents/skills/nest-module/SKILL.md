---
name: nest-module
description: Triển khai hoặc sửa module NestJS, controller, use case hoặc worker entrypoint của TicketFlow.
---

# nest-module

- Đọc ADR modular monolith và task hiện tại. Chọn module sở hữu dữ liệu trước khi định nghĩa provider.
- Giữ DTO, guards và mapping HTTP ở adapter. Đặt transaction boundary tại use case điều phối, truyền transaction client qua các module cần ghi chung.
- Giữ worker bootstrap độc lập. Khi thêm job dài hạn, kiểm tra graceful shutdown và các thao tác đang chạy.
- Bàn giao test use case và HTTP contract cho endpoint bị ảnh hưởng.
