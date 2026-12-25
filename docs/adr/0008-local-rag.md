# ADR 0008 · Truy xuất kết hợp và sinh câu trả lời cục bộ

RAG-02 mở rộng ADR 0007. GET /api/v1/support/chat thêm localEnabled để báo cấu hình máy chủ. POST nhận thêm mode local. Redis giới hạn lượt hỏi trước khi gửi nội dung đi nhúng. Các chế độ tách lịch sử phía web. Chế độ local sử dụng hai dịch vụ llama.cpp nội bộ. Không chuyển sang Google khi dịch vụ cục bộ lỗi.

Khi có RAG_EMBEDDING_URL, API dùng Qwen3 Embedding 0.6B tạo vector 1.024 chiều cho năm hướng dẫn và tối đa 500 sự kiện công khai sắp tới. Chia nội dung theo đoạn 500 ký tự chồng 80 ký tự, kèm tiêu đề và địa điểm. Quét lại sau 60 giây kể từ khi hoàn thành lần trước, tái sử dụng vector theo nội dung và thay cả chỉ mục trong RAM sau khi tạo thành công. Khi khởi động lại, mỗi API dựng lại chỉ mục. Trong thời gian đó PostgreSQL và bộ từ khóa vẫn phục vụ tra cứu.

Xếp hạng vector theo cosine, lấy ứng viên từ 0,35 và cách điểm cao nhất tối đa 0,055. Hướng dẫn khớp cụm từ được ưu tiên. PostgreSQL kết hợp điểm toàn văn với thứ hạng vector, kiểm tra lại phạm vi công khai và đọc số ghế, giá, tình trạng bán mới nhất. Danh mục ngoài 500 sự kiện vẫn tìm được bằng từ khóa. Mô hình nhận dữ liệu công khai, không có công cụ truy cập tài khoản hay thực hiện giao dịch.

Qwen3 1.7B có thể trả lời sai dù lấy đúng nguồn. Với hướng dẫn giới hạn giữ ghế hoặc hoàn tiền đã nhận diện, API trả nguyên quy định trước khi gọi mô hình. Khi nguồn không đủ, yêu cầu làm rõ. Khi sinh câu trả lời cục bộ thất bại, giữ nguồn để khách tự đối chiếu. Danh sách nguồn thể hiện dữ liệu đã truy xuất, không đảm bảo mọi câu do mô hình sinh đều chính xác.

Kiểm tra thay đổi, xóa tài liệu, lọc bản nháp, lỗi mô hình, lượt hỏi riêng tư và giao diện bằng test tự động. Bộ đánh giá mô hình thật và giới hạn của phép đo ở [kết quả RAG](../benchmarks/rag-local/README.md).
