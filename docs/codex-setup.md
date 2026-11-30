# Dùng Codex với TicketFlow

## Mở dự án

Mở thư mục `ticketflow` làm project trong Codex, xem nội dung `.codex/config.toml` rồi chọn tin cậy nếu Codex hỏi. Mở chat mới trong thư mục này để nạp lại cấu hình. Dùng `codex mcp list` từ thư mục gốc để xem các server đã được nạp. Việc liệt kê không xác nhận server đã kết nối. [Tài liệu MCP theo project](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

Kỹ năng nằm trong `.agents/skills/`. Ví dụ khi bắt đầu TASK-007, yêu cầu “Dùng `$postgres-concurrency` và `$api-contract` cho TASK-007”. [Tài liệu kỹ năng theo repo](https://learn.chatgpt.com/docs/build-skills)

## Hai MCP của project

- **Playwright** chạy qua npm, dùng phiên bản 0.0.86 và profile trình duyệt riêng, không mượn phiên đăng nhập cá nhân. Cấu hình mặc định dùng Windows và mở các origin local của Vite/API. Chạy `pnpm dev` rồi thử yêu cầu mở `http://localhost:5173` và kiểm tra tiêu đề TicketFlow. Nếu server báo thiếu trình duyệt, chạy `npx --yes @playwright/mcp@0.0.86 install-browser chrome`. Trên macOS/Linux, đổi `command` thành `npx` và bỏ `/d`, `/c`, `npx` khỏi đầu danh sách `args`. [Playwright MCP](https://github.com/microsoft/playwright-mcp/releases/tag/v0.0.86)
- **Context7** tra tài liệu thư viện công khai qua HTTPS. Chỉ gửi tên thư viện, phiên bản và câu hỏi kỹ thuật. Thử tra NestJS application context. Nếu dịch vụ yêu cầu xác thực hoặc quota cao hơn, tạo key trên Context7, đưa vào biến môi trường `CONTEXT7_API_KEY`, rồi đặt `bearer_token_env_var = "CONTEXT7_API_KEY"` dưới bảng `[mcp_servers.context7]`. Không lưu giá trị key trong repo. [Context7](https://github.com/upstash/context7)

Các cấu hình này thuộc repo và có thể tắt từng server bằng `enabled = false`. Các bài Jest, k6 và Playwright dùng cho CI vẫn chạy theo script và workflow của dự án.
