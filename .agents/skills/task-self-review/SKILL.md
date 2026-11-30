---
name: task-self-review
description: Tự review thay đổi của một task TicketFlow trước khi đánh dấu hoàn thành hoặc bắt đầu task kế tiếp.
---

# task-self-review

1. Đọc lại mục tiêu và acceptance criteria trong kế hoạch. Rà toàn bộ thay đổi của task, gồm staged, unstaged và file mới. Nếu chưa có lịch sử Git, đối chiếu danh sách file đã sửa và nội dung liên quan.
2. Đối chiếu từng tiêu chí với code hoặc bằng chứng test. Kiểm tra phạm vi, đường chạy thực tế, lỗi và retry. Chỉ kiểm tra migration, API contract, quyền truy cập, concurrency và idempotency khi thay đổi có tác động đến phần đó.
3. Sửa phát hiện thuộc phạm vi task, rồi chạy lại kiểm tra liên quan trên bản sửa cuối. Dùng kết quả lint, typecheck, test và build đã có nếu chúng vẫn phản ánh thay đổi cuối. Ghi chính xác kiểm tra nào chưa chạy hoặc chưa đạt.
4. Kết luận **Sẵn sàng** hoặc **Chưa sẵn sàng**. Ghi các phát hiện đã sửa, bằng chứng cho từng tiêu chí và việc còn vướng. Chỉ đánh dấu hoàn thành hoặc bắt đầu task tiếp theo khi mọi tiêu chí và kiểm tra bắt buộc đã đạt, không còn lỗi chặn. Nếu còn vướng, giữ task hiện tại mở và ghi bước cần làm để gỡ vướng.
