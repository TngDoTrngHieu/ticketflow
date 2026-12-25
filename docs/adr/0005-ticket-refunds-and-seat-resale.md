# ADR 0005 · Hoàn tiền vé và mở lại ghế

Hủy vé đã thanh toán là hoàn tiền theo từng vé với số tiền từ dòng ghế trong reservation. TicketFlow giữ lịch sử đơn, thanh toán ban đầu và vé đã hủy. Báo cáo doanh thu trừ số tiền đã hoàn, còn số vé bán chỉ tính vé còn hiệu lực.

Thanh toán giả lập hoàn tiền trong PostgreSQL. Với MoMo và VNPAY, admin bắt đầu hoàn tiền để tạm khóa check-in, thực hiện hoàn tiền ở cổng thanh toán, rồi ghi mã giao dịch hoàn tiền đã thành công. Trong lúc chờ, ghế vẫn ở trạng thái đã bán. Admin chỉ dừng yêu cầu đang chờ nếu cổng chưa hoàn tiền.

Hủy vé và check-in dùng cùng khóa hàng vé. Vé đã check-in không thể hủy. Khi xác nhận hoàn tiền, hệ thống ghi một dòng hoàn tiền cho vé, vô hiệu hóa QR và trả ghế về trạng thái còn trống trong cùng transaction. Chỉ mục duy nhất theo sự kiện và ghế chỉ áp dụng với vé còn hiệu lực, vì vậy có thể bán lại đúng ghế và giữ các vé cũ để đối soát.

Xóa ghế ở sơ đồ địa điểm dùng cùng khóa hàng địa điểm với thao tác thêm ghế và công bố. Ghế đã nằm trong sơ đồ của một sự kiện công bố được giữ lại theo khóa ngoại.
