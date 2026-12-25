# ADR 0002 · Cổng thanh toán sandbox

Checkout dùng một payment intent cho mỗi lượt giữ ghế. Một intent giữ nguyên provider và reference khi retry. PostgreSQL lưu intent trước khi gọi sandbox bên ngoài transaction. MoMo nhận cùng `orderId` và `requestId` cho các lần thử. VNPAY dùng reference ổn định để ký URL cho ngân hàng NCB.

Trang quay lại chỉ mở sự kiện và đọc trạng thái. Backend xác nhận chữ ký IPN, reference, merchant, số tiền và trạng thái trước khi phát vé. Việc dedup IPN, chuyển trạng thái ghế, tạo vé và ghi outbox cùng commit trong transaction hiện có. Luồng gọi simulator được giới hạn vào payment của simulator.

Với MoMo Sandbox trên máy cá nhân, `MOMO_LOCAL_QUERY=true` cho phép dùng origin loopback khi thiếu địa chỉ IPN công khai. Worker `sandbox-worker momo` gửi yêu cầu có chữ ký tới `https://test-payment.momo.vn/v2/gateway/api/query` qua HTTPS. Worker tra cứu các đơn MoMo đang chờ trong một giờ đầu, nghỉ 5 giây giữa các lượt và thử lại khi lỗi. Kết quả thành công phải khớp merchant, orderId, requestId của lần tra cứu, số tiền, mã kết quả 0 và transId dương. Worker và IPN cùng dùng định danh giao dịch và transaction xử lý kết quả để chống phát vé trùng. Yêu cầu mạng chạy ngoài transaction. Khi worker dừng quá một giờ cần đối soát thủ công.

Khi sandbox báo thành công sau khi lượt giữ hết hiệu lực, ghi `REFUND_PENDING` và đánh dấu đối soát thủ công. Nhân viên đối soát hoàn tiền trên sandbox. TicketFlow chỉ tự ghi hoàn tiền giả lập cho provider simulator.

Với VNPAY NCB, `VNPAY_LOCAL_QUERY=true` cho phép checkout trên loopback khi không có IPN công khai. Tiến trình riêng `sandbox-worker vnpay` gọi QueryDr cho đơn chờ trong một giờ đầu, cách mỗi lượt 15 giây. Thời gian giao dịch là thời điểm tạo payment theo GMT+7. Mỗi lần hỏi có mã yêu cầu mới. Chỉ xử lý phản hồi ký hợp lệ, đúng merchant, đơn, số tiền nhân 100, loại thanh toán 01 và ngân hàng NCB. Mã phản hồi 00 xác nhận truy vấn thành công. Trạng thái giao dịch 00 mới cho phép phát vé, 02 ghi thất bại. QueryDr và IPN dùng chung định danh sự kiện, khóa và kiểm tra hạn giữ ghế.
