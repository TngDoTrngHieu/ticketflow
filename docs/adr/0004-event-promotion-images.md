# ADR 0004 · Ảnh giới thiệu sự kiện

Catalog lưu mô tả và tối đa năm ảnh giới thiệu trong PostgreSQL. Bản demo giới hạn mỗi ảnh ở 2 MiB và chấp nhận JPEG, PNG, WebP theo định dạng phát hiện từ dữ liệu ảnh. API ảnh trả nội dung dưới kiểu MIME đã xác minh. Trang chủ dùng ảnh đầu tiên làm ảnh bìa.

Thêm, xóa ảnh và công bố sự kiện dùng cùng khóa bản ghi sự kiện. Chỉ admin được sửa hoặc tải ảnh của bản nháp. Sau khi công bố, ảnh ở đường dẫn công khai của đúng sự kiện. Hash nội dung trong phạm vi sự kiện ngăn một đợt tải lại tạo ảnh trùng.

Giữ ảnh trong PostgreSQL giúp backup cùng dữ liệu sự kiện cho bản demo, với kích thước được giới hạn tại proxy, API và cơ sở dữ liệu. Có thể đổi sang object storage khi dung lượng hoặc lưu lượng phân phối ảnh vượt phạm vi demo.

Admin có thể bổ sung mô tả và danh sách ca sĩ sau khi công bố. API cập nhật riêng hai trường giới thiệu và làm mới cache công khai. Quy tắc chỉnh sửa ảnh và cấu hình bán vé tiếp tục áp dụng cho các API hiện có. Bot chỉ đọc danh sách ca sĩ từ dữ liệu sự kiện đã công bố.
