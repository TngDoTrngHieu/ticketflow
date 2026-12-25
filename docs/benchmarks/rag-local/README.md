# Kiểm tra RAG cục bộ

Chạy từ thư mục gốc trong PowerShell với Docker Desktop và pnpm của dự án.

```powershell
./infra/prepare-rag.ps1
pnpm --filter @ticketflow/api build
node apps/api/test/evaluate-rag.cjs
node apps/api/test/smoke-local-rag.cjs
```

Kết quả [JSONL](results.jsonl) đo trên Windows, Docker Desktop Linux CPU, 4 luồng mỗi dịch vụ. Model và image được ghim theo SHA-256 trong script và compose.rag.yaml. Nền Git 114daa0 với thay đổi chưa commit. Một tiến trình gọi tuần tự, dữ liệu gồm 5 hướng dẫn và 2 sự kiện giả lập. Mã 0 đến 4 lần lượt chỉ giữ ghế, thanh toán, check-in, hoàn tiền, đóng bán. Hai sự kiện dùng mã classical và art.

14/14 kỳ vọng khớp sau khi chỉnh từ khóa và ngưỡng trên chính bộ câu hỏi này. Trường top là ba điểm cosine cao nhất. predicted là nguồn hướng dẫn ưu tiên hoặc ứng viên sự kiện ngữ nghĩa đầu tiên trước truy vấn SQL. Hai câu ngoài phạm vi mong đợi null. Đây là bộ hồi quy nhỏ, chưa đánh giá khả năng tổng quát hay tải đồng thời.

Bốn dòng cuối là HTTP qua NestJS, dùng mô hình thật, catalog và giới hạn lượt hỏi giả lập. Hai câu chính sách được xử lý bằng quy tắc. Hai câu sinh trực tiếp về vào cổng và chuyển khoản mất 3.489 ms và 3.384 ms trong lần chạy này. Bản đầu trả lời sai rằng được đặt năm chỗ. Sau khi áp dụng quy định gốc, cùng câu hỏi trả đúng tối đa bốn ghế. Các kiểm tra PostgreSQL, Redis và trình duyệt chạy riêng.

Script smoke chạy độc lập với PostgreSQL và Redis tạm thời qua Testcontainers, NestJS và hai model thật. Dữ liệu ghi “dương cầm”, câu hỏi dùng “piano”. Kiểm tra tìm theo từ khóa không khớp, trợ lý vẫn trả đúng tên và địa điểm, sau đó loại sự kiện khi đổi trạng thái về bản nháp ngay cả khi vector chưa cập nhật.
