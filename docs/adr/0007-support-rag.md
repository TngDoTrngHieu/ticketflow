# ADR 0007 · Truy xuất dữ liệu cho trợ lý TicketFlow

RAG-01 mở rộng POST /api/v1/support/chat công khai. Giữ message, history, eventIds và lỗi 400, 429, 503 hiện có. Phản hồi 200 bổ sung sources do máy chủ lập, gồm loại nguồn, tiêu đề và nội dung hướng dẫn hoặc thời điểm sự kiện. Không đọc dữ liệu tài khoản, đơn hàng hay vé cá nhân.

GET /api/v1/support/chat trả enabled cho Gemini và retrievalEnabled cho tra cứu máy chủ. POST nhận thêm mode. Giá trị retrieval trả nội dung trích xuất ngay tại TicketFlow, gemini giữ mặc định API trước đây và gửi ngữ cảnh tới Google. Trên web, Tra cứu nhanh vẫn là mặc định. Hai chế độ máy chủ tách lịch sử và đều yêu cầu Redis.

Sau khi lọc thông tin riêng tư và giới hạn lượt hỏi, xếp hạng tối đa hai đoạn hướng dẫn và bốn sự kiện. PostgreSQL tìm toàn văn không dấu, ưu tiên tên, nghệ sĩ, địa điểm rồi mô tả. Chỉ chọn sự kiện đã công bố, sắp diễn ra hoặc có ID ngữ cảnh. Đếm ghế sau khi chọn sự kiện. Thời điểm và số ghế phản ánh dữ liệu lúc truy vấn.

Khi không có nguồn, máy chủ yêu cầu làm rõ trước khi gọi mô hình. Danh sách nguồn cho biết dữ liệu được truy xuất. Nó không xác minh từng khẳng định do mô hình sinh. Các trường văn bản do người dùng và ban tổ chức nhập được coi là dữ liệu không tin cậy. Trợ lý không có công cụ thực hiện giao dịch.

Tìm kiếm từ khóa phù hợp danh mục hiện tại, không cần đồng bộ chỉ mục ngoài. Chi phí tính vector tăng theo số sự kiện đủ điều kiện. Khi danh mục lớn cần đo truy vấn trước khi chọn cách lưu chỉ mục. Từ đồng nghĩa ngoài bộ cụm từ và lỗi chính tả có thể không khớp.

Nghiệm thu bằng truy vấn sự kiện ngoài 12 kết quả đầu, tìm theo nghệ sĩ, loại bản nháp, câu hỏi nối tiếp, nguồn hướng dẫn, không có kết quả, bảo vệ dữ liệu, lỗi Gemini và hiển thị nguồn trên web.
