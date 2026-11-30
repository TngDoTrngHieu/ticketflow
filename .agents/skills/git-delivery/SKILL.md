---
name: git-delivery
description: Chuẩn bị thay đổi TicketFlow bàn giao thành commit hoặc PR theo lộ trình.
---

# git-delivery

- Đối chiếu task ID, dependency và branch trong kế hoạch. Kiểm tra git status và giữ phần thay đổi có sẵn của người dùng.
- Stage đúng file, đọc staged diff, kiểm tra secrets, chạy các kiểm tra hiện có. Tóm tắt acceptance, migration/API impact và kết quả đã kiểm chứng.
- Dùng `$task-self-review` trước khi đánh dấu hoàn thành. Ghi kết luận review và bằng chứng kiểm tra vào phần bàn giao hoặc PR.
- Dùng Conventional Commit. Chỉ commit, push hoặc mở PR khi được giao quyền. PR nhắm vào main và nêu thao tác rollback nếu liên quan.
