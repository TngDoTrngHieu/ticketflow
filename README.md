# TicketFlow

TicketFlow là hệ thống giữ và mua vé đồng thời. Workspace gồm NestJS API, NestJS worker và React + Vite. Worker chạy định kỳ để giải phóng ghế đã hết hạn giữ.

[Video demo 10 giây](media/ticketflow-demo.webm) · [Test tích hợp](apps/api/test/integration) · [Kết quả k6](tests/load/reports) · [CI](https://github.com/TngDoTrngHieu/ticketflow/actions/workflows/ci.yml)

## Từ clone đến một booking

Cần Git, Node.js 24.18.0, pnpm 11.25.0 và Docker với Linux containers. Chạy các lệnh sau trong repo mới clone.

```sh
git clone https://github.com/TngDoTrngHieu/ticketflow.git
cd ticketflow
pnpm install --frozen-lockfile
pnpm --filter @ticketflow/web exec playwright install --only-shell chromium
pnpm test:web --grep "buyer retries the same hold"
```

Test tự tạo dữ liệu và database tạm. Chromium đăng nhập, chọn ghế, thử lại lượt giữ với cùng idempotency key, thanh toán mô phỏng, rồi xác nhận mã vé và thông báo. Thêm `--headed` vào lệnh cuối để xem trình duyệt chạy. Để tự dùng giao diện và dữ liệu riêng, xem [Chạy Docker Compose](#chạy-docker-compose) và [Tạo tài khoản admin](#tạo-tài-khoản-admin).

## Thiết kế hệ thống

```mermaid
flowchart LR
  Buyer["Buyer / Admin"] --> Web["React"]
  Web --> API["NestJS API"]
  API --> PG[("PostgreSQL")]
  API --> Redis[("Redis cache / quota")]
  Worker["NestJS worker"] --> PG
  Worker --> MQ["RabbitMQ"]
  MQ --> Worker
  Worker -->|"callback simulator"| API
```

| Quyết định | Lý do và đánh đổi |
| --- | --- |
| Modular monolith với một API và một worker | Catalog, auth, inventory và payment tách module. Giữ transaction nghiệp vụ trong một PostgreSQL giúp bảo toàn invariant và giảm chi phí triển khai. |
| PostgreSQL quản lý tồn ghế | Reserve khóa các ghế theo thứ tự ổn định, xác nhận tất cả trong một transaction, trả 409 khi ghế bận. Ràng buộc `UNIQUE(event_id, seat_id)` trên tickets chặn vé trùng. Redis phục vụ cache và quota. |
| Expiry và callback dùng trạng thái do database quyết định | Worker sweeper giải phóng ghế hết hạn. Callback giữ khóa khi quyết định bán hay ghi hoàn tiền mô phỏng. Cùng idempotency key hoặc webhook event ID có thể retry an toàn. |
| Transactional outbox và RabbitMQ | Booking, vé và sự kiện outbox commit cùng nhau. Publisher confirms và consumer dedup hỗ trợ gửi lại. DLQ lưu các bản lỗi sau các lượt retry. |

| Bảng chính | Quan hệ |
| --- | --- |
| `users`, `refresh_sessions` | Tài khoản và phiên có thể thu hồi. |
| `venues`, `venue_seats`, `events`, `event_seats` | Publish snapshot tồn ghế theo sự kiện. |
| `reservations`, `reservation_items`, `idempotency_keys` | Hold nhiều ghế, deadline và kết quả retry. |
| `payments`, `payment_webhook_events`, `bookings`, `tickets` | Settlement, dedup callback và phát hành vé. |
| `outbox_events`, `processed_messages`, `notifications` | Relay có retry và thông báo booking chống trùng. |

```mermaid
stateDiagram-v2
  [*] --> HELD: Tất cả ghế còn trống
  HELD --> CONFIRMED: Callback thành công trong hạn
  HELD --> EXPIRED: Qua deadline
  HELD --> CANCELLED: Buyer hủy
  CONFIRMED --> [*]: Ghi vé và outbox
  EXPIRED --> [*]: Ghế được giải phóng
  CANCELLED --> [*]: Ghế được giải phóng
```

## Chạy local

Cần Node.js 24.18.0 và pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Mở [React](http://127.0.0.1:5173) và kiểm tra [API liveness](http://127.0.0.1:3000/health/live). Vite chuyển tiếp các request API và health đến cổng 3000 mặc định. Có thể copy `.env.example` thành `.env` rồi đổi `API_PORT` khi cần. Khởi động lại dev sau khi đổi env.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` build API và worker. Các test kiểm tra HTTP liveness, env validation và worker bootstrap.

## Chạy Docker Compose

Cần Docker Desktop hoặc Docker Engine với Docker Compose v2 và Linux containers. Sao chép `.env.example` thành `.env` nếu chưa có. Các giá trị mật khẩu trong mẫu chỉ dành cho local. Compose đọc `API_PORT` và `WEB_PORT` để ánh xạ cổng trên host. API luôn nghe trên cổng 3000 trong container. Dừng `pnpm dev` trước khi dùng cùng các cổng.

```sh
docker compose config --quiet
docker compose build api web migrate
docker compose up -d --wait api worker web postgres redis rabbitmq
docker compose ps -a
curl http://127.0.0.1:3000/health/live
curl http://127.0.0.1:5173/health/live
curl http://127.0.0.1:5173/health/ready
```

Trên PowerShell, dùng `curl.exe`. Mở [React](http://127.0.0.1:5173). Liveness kiểm tra tiến trình NestJS. Readiness trả HTTP 200 khi PostgreSQL truy vấn được và HTTP 503 khi DB mất kết nối hoặc chưa cấu hình. Worker bắt đầu sau khi migration thành công. Đặt `RESERVATION_SWEEP_INTERVAL_MS` để đổi chu kỳ mặc định 2 giây.

Compose đợi PostgreSQL sẵn sàng, chạy `migrate` một lần rồi mới khởi động API. Migration Prisma đầu tiên ghi nhận baseline, các bảng nghiệp vụ sẽ được thêm theo roadmap. Khi đổi tài khoản, mật khẩu hoặc tên PostgreSQL, cập nhật cả `DATABASE_URL` (mã hóa ký tự đặc biệt trong URL). Host `postgres` chỉ dùng bên trong Compose. Khi chạy bên ngoài Compose với DB khác, đặt `DATABASE_URL` trỏ tới host mà API truy cập được. Chỉ API và web mở cổng trên loopback.

Chạy `pnpm test:integration` khi Docker Engine đang hoạt động để kiểm tra Prisma trên DB sạch và các trạng thái HTTP khi DB dừng. Workflow pull request chạy frozen install, lint, typecheck, unit test, build và integration test.

Dùng `pnpm test:race` để chạy các kịch bản tranh ghế, deadline và nhiều API/worker. `pnpm test:e2e` chạy bộ luồng HTTP mua vé và hậu kiểm invariant PostgreSQL. Khi sửa contract trong `packages/contracts`, chạy `pnpm openapi:generate` rồi `pnpm openapi:check`. CI kiểm tra các kiểu React đã sinh và đối chiếu phản hồi HTTP mẫu với schema.

### Đặt vé trên giao diện

TicketFlow dùng [Astryx](https://astryx.atmeta.com/). Khi catalog chưa có dữ liệu, trang hiển thị sự kiện mẫu có nhãn xem trước. Để thử luồng đặt vé thật trên stack local, bật `DEMO_PAYMENTS_ENABLED=true`, cấu hình `SIM_WEBHOOK_SECRET`, rồi tạo tài khoản admin theo hướng dẫn bên dưới. Trong mục **Quản trị**, tạo địa điểm, thêm ghế và công bố một sự kiện có khung giờ bán đang mở.

Đăng ký tài khoản buyer, mở sự kiện, chọn tối đa 4 ghế rồi giữ ghế. Chọn **Thanh toán** và một kết quả giả lập. Bạn có thể tải lại trang sự kiện trong lúc chờ xác nhận. Mục **Vé của tôi** hiển thị mã vé và thông báo đã nhận. Dùng phím mũi tên để chuyển ghế và phím Space để chọn.

```sh
pnpm --filter @ticketflow/web exec playwright install --only-shell chromium
pnpm test:web
pnpm --filter @ticketflow/web exec astryx doctor --built dist
```

Playwright khởi tạo PostgreSQL, RabbitMQ và worker riêng qua Docker. Lệnh Astryx kiểm tra thư mục `dist` sau `pnpm build`.

### Đăng nhập và phiên

- Trong `.env`, đặt `APP_ORIGIN` trùng với URL web đang mở. Tạo khóa bằng `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` và lưu kết quả vào `AUTH_JWT_SECRET`. Khi thiếu khóa, các endpoint auth trả HTTP 503.
- `POST /api/v1/auth/register` và `POST /api/v1/auth/login` nhận JSON với `email` và `password`. Đăng ký yêu cầu ít nhất 12 ký tự. `GET /api/v1/me` nhận access token qua header Bearer.
- `POST /api/v1/auth/refresh` và `POST /api/v1/auth/logout` kiểm tra cookie và header `Origin`. Access token có hạn 15 phút, refresh family có hạn tối đa 7 ngày. Gửi lại refresh token đã dùng sẽ thu hồi cả family.
- Xem [OpenAPI cho auth](packages/contracts/auth.openapi.yaml). Test tích hợp bao gồm refresh đồng thời, token bị gửi lại và kiểm tra Origin.

### Tạo tài khoản admin

Chạy migration trước. Đặt `TICKETFLOW_ADMIN_EMAIL` và `TICKETFLOW_ADMIN_PASSWORD` trong môi trường của terminal. Sau đó chạy `pnpm --filter @ticketflow/api auth:seed-admin` khi `DATABASE_URL` trỏ tới PostgreSQL máy chạy lệnh có thể kết nối. Với Docker Compose, dùng lệnh sau để chuyển hai biến vào container API:

```sh
docker compose exec -T -e TICKETFLOW_ADMIN_EMAIL -e TICKETFLOW_ADMIN_PASSWORD api node apps/api/dist/modules/auth/admin.seed.js
```

Chạy lại với email admin cũ sẽ giữ nguyên mật khẩu. Email của buyer không thể được nâng quyền qua lệnh này. Các route admin dùng guard kiểm tra role hiện tại trong database. Các truy vấn tài nguyên riêng tư lấy ID chủ sở hữu từ người dùng đã xác thực.

### Sự kiện và sơ đồ ghế

Admin thêm địa điểm và ghế, tạo sự kiện nháp rồi mở bán. Khi mở bán, PostgreSQL lưu trạng thái sự kiện và chụp danh sách ghế trong cùng một transaction. Khách truy cập công khai chỉ thấy sự kiện đã mở bán. Xem [OpenAPI cho catalog](packages/contracts/catalog.openapi.json).

Buyer gửi `POST /api/v1/events/{eventId}/reservations` với 1 đến 4 ID ghế và header `Idempotency-Key`. Toàn bộ ghế được giữ hoặc toàn bộ yêu cầu thất bại. Retry cùng key và cùng danh sách ghế trả lại phản hồi gốc trong 24 giờ. Đọc `GET /api/v1/reservations/{reservationId}` để lấy trạng thái và giờ hiện tại.

Chủ lượt giữ gửi `POST /api/v1/reservations/{reservationId}/cancel` để giải phóng ghế. Gửi lại khi đã hủy vẫn trả `200`. Nếu đã đến hạn, API giải phóng ghế và trả `409 HOLD_EXPIRED`. Worker dùng khóa PostgreSQL để nhiều tiến trình có thể xử lý lượt giữ hết hạn đồng thời.

### Checkout giả lập

Gửi `POST /api/v1/reservations/{reservationId}/checkout` với header `Idempotency-Key` và body rỗng. Mỗi lượt giữ có một payment. Dùng `GET /api/v1/payments/{paymentId}` để đọc trạng thái mới nhất.

### RAG cục bộ cho Chat hỗ trợ

Trên Windows với Docker Desktop, từ thư mục gốc đã cấu hình `.env` cho TicketFlow, chạy:

```powershell
./infra/prepare-rag.ps1
docker compose -f compose.yaml -f compose.rag-api.yaml up -d --build api web
```

Script tải và kiểm tra SHA-256 của hai model Qwen3 (khoảng 2 GB) ở thư mục bên cạnh repo và khởi động llama.cpp trên CPU. Nếu chạy API trực tiếp trên máy host, đặt `RAG_EMBEDDING_URL=http://127.0.0.1:18401` và `RAG_GENERATOR_URL=http://127.0.0.1:18402` cùng URL PostgreSQL và Redis của môi trường đó. Với Compose, file bổ sung kết nối API với mạng model trực tiếp.

Mở **Chat hỗ trợ → AI cục bộ**. Thử “Đến cửa tôi phải trình gì cho nhân viên?” và “Tôi có thể đặt năm chỗ ngồi cùng lúc không?”. Mở nguồn để kiểm tra. Khi không dùng nữa, dừng mô hình bằng `docker compose -f compose.rag.yaml stop`. Xem [thiết kế](docs/adr/0008-local-rag.md) và [đánh giá thật](docs/benchmarks/rag-local/README.md).

### Tra cứu nguồn và Gemini trong bot hỗ trợ

Trong **Chat hỗ trợ**, **Tra cứu nhanh** là mặc định. Khi API có `REDIS_URL` và PostgreSQL như trong Compose, chọn **Tra cứu nguồn** để tra cứu ngay trên TicketFlow, không cần khóa Gemini. Thử hỏi “Cách hoàn tiền?”, “Sự kiện sắp tới” hoặc nhập tên nghệ sĩ không dấu. Bấm **Xem nguồn tra cứu** dưới câu trả lời để đối chiếu hướng dẫn hoặc thông tin sự kiện.

**Gemini** dùng cùng bước truy xuất rồi tổng hợp câu trả lời từ tối đa hai hướng dẫn tiếng Việt và bốn sự kiện đã công bố. Nguồn hiển thị do backend lập. Khi không có nguồn phù hợp, hệ thống hỏi lại trước khi gọi Google. Tìm kiếm và xếp hạng theo từ khóa, có thể bỏ sót từ đồng nghĩa. Xem [ADR 0007](docs/adr/0007-support-rag.md).

Để thêm hướng dẫn, chỉnh các đoạn `title`, `phrases`, `detail` trong `apps/api/src/modules/support/retrieval.ts`, bổ sung test ở `apps/api/test/support-chat.test.cjs` và build lại API. Dữ liệu sự kiện lấy trực tiếp từ PostgreSQL ở mỗi lượt hỏi.

Đặt `GEMINI_API_KEY` trong tệp `.env` cục bộ của Docker Compose và chạy lại dịch vụ API. Backend cũng đọc được Docker secret tại `/run/secrets/ticketflow_gemini_api_key`. `GEMINI_SUPPORT_MODEL` mặc định là `gemini-3.5-flash-lite`. Chế độ Gemini dùng Redis để giới hạn lượt hỏi. Khi thiếu cấu hình hoặc API Gemini gián đoạn, khách vẫn dùng được **Tra cứu nhanh**. Khi khách bật **Gemini**, TicketFlow gửi câu hỏi, tối đa bốn lượt gần nhất trong chế độ Gemini và dữ liệu sự kiện công khai tới Google.

### MoMo và NCB trên sandbox

**VNPAY NCB trên máy cá nhân.** Dùng mã website sandbox đã được VNPAY duyệt và khóa tương ứng trong `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET`. Đặt `APP_ORIGIN` trùng địa chỉ web loopback, `VNPAY_LOCAL_QUERY=true`, `DEMO_PAYMENTS_ENABLED=false`. Chạy `docker compose --profile vnpay-local up -d --build`. Khi dùng cả MoMo, bật thêm `MOMO_LOCAL_QUERY=true` và dùng cả hai profile qua `docker compose --profile momo-local --profile vnpay-local up -d --build`.

Chọn **NCB qua VNPAY sandbox** sau khi giữ ghế. Worker `vnpay-query` tra cứu qua [QueryDr](https://sandbox.vnpayment.vn/apis/docs/truy-van-hoan-tien/querydr%26refund.html) trong giờ đầu, nghỉ 15 giây giữa các lượt. Để trống `PAYMENT_SANDBOX_CALLBACK_ORIGIN` nếu chỉ dùng tra cứu cục bộ. Khi dùng IPN công khai, cấu hình HTTPS như hướng dẫn bên dưới. Nếu thấy “The terminal (website) not approved”, kiểm tra trạng thái mã website trên tài khoản sandbox trước khi bật lại.

**Gọi trực tiếp MoMo Sandbox trên máy cá nhân.** Trong `.env` cục bộ, đặt `APP_ORIGIN` đúng địa chỉ web dùng `127.0.0.1` hoặc `localhost`, điền ba khóa MoMo Sandbox, đặt `DEMO_PAYMENTS_ENABLED=false` và `MOMO_LOCAL_QUERY=true`. Để trống `PAYMENT_SANDBOX_CALLBACK_ORIGIN` khi không có HTTPS công khai. Khởi chạy `docker compose --profile momo-local up -d --build` trên bộ Docker Compose của dự án. Kiểm tra `docker compose --profile momo-local ps` để chắc chắn `momo-query` đang chạy.

Người mua chọn ghế, bấm **Giữ ghế** rồi **Thanh toán bằng MoMo** và quét QR bằng [MoMo Test](https://developers.momo.vn/v3/docs/payment/onboarding/test-instructions/). Nếu lượt giữ đã chọn phương thức cũ, hãy hủy và giữ lại ghế. API gọi [captureWallet](https://developers.momo.vn/v3/docs/payment/api/wallet/onetime/) và chuyển trình duyệt đến trang của MoMo. Tiến trình riêng gọi [API tra cứu](https://developers.momo.vn/v3/docs/payment/api/payment-api/query/) cho đơn chờ trong một giờ đầu. Nếu tiến trình dừng quá lâu, kiểm tra giao dịch trên sandbox và đối soát thủ công. Hoàn tất trước hạn giữ ghế để được phát vé.

Chạy `pnpm test:web` với Docker để kiểm tra cả hai luồng trên máy cá nhân. Playwright dùng trang thanh toán giả lập và khóa thử. NestJS và PostgreSQL xử lý đơn thật trong cơ sở dữ liệu tạm. Bài kiểm thử xác nhận trang quay lại chỉ giữ tham số `event`, vé chỉ xuất hiện sau IPN hợp lệ và hai IPN MoMo đồng thời không phát thêm vé. Để kiểm tra với cổng sandbox bên ngoài, cấu hình như sau.

- Đặt `PAYMENT_SANDBOX_CALLBACK_ORIGIN` thành origin HTTPS có thể nhận callback từ bên ngoài. Chuyển tiếp hai endpoint IPN đến API. Giữ `APP_ORIGIN` là origin web mà trình duyệt người mua có thể mở sau thanh toán.
- Điền `MOMO_PARTNER_CODE`, `MOMO_ACCESS_KEY` và `MOMO_SECRET_KEY` của một merchant MoMo Sandbox. Chuyển tiếp `POST /api/v1/payments/webhooks/momo` từ origin HTTPS đến API. Callback hợp lệ được trả `204`; việc MoMo gửi lại cùng callback chỉ phát vé một lần. Dùng ứng dụng và tài khoản MoMo Test.
- Điền `VNPAY_TMN_CODE` và `VNPAY_HASH_SECRET` của một merchant VNPAY Sandbox. Đăng ký IPN `GET /api/v1/payments/webhooks/vnpay` tại merchant. Checkout chọn ngân hàng `NCB` và dùng [thẻ test do VNPAY công bố](https://sandbox.vnpayment.vn/apis/docs/gioi-thieu/).
- TicketFlow tự tạo `vnp_ReturnUrl` từ `APP_ORIGIN` và mã sự kiện, rồi hiển thị trạng thái do API xác nhận. URL IPN đăng ký với VNPAY cần ghép `PAYMENT_SANDBOX_CALLBACK_ORIGIN` với `/api/v1/payments/webhooks/vnpay` để VNPAY có thể gọi từ máy chủ của họ. Nếu cổng sandbox báo website chưa được phê duyệt, kiểm tra trạng thái website trong tài khoản merchant trước khi bật VNPAY cho người mua.
- Chạy `pnpm db:migrate:deploy` trước khi cập nhật API. Giữ ghế bằng tài khoản buyer rồi chọn phương thức đã cấu hình. Backend xác nhận qua IPN hợp lệ hoặc tra cứu trực tiếp cổng thanh toán khi bật chế độ cục bộ. Giao dịch sandbox thành công sau khi ghế hết hạn được đánh dấu đối soát thủ công.

Mã tích hợp test được cấp qua [MoMo for Business](https://developers.momo.vn/v3/vi/docs/payment/onboarding/merchant-profile/) và [đăng ký merchant VNPAY Sandbox](https://sandbox.vnpayment.vn/devreg). Với kết nối trực tiếp NCB, đăng ký ứng dụng và yêu cầu NCB cấp quyền cho sản phẩm thanh toán dành cho merchant. Cần tài liệu API khởi tạo, xác thực thông báo giao dịch và bộ dữ liệu kiểm thử do NCB cấp. [Hướng dẫn NCB Developer](https://develop.ncb-bank.vn/vi/bat-dau)

### Vé QR và check-in

Sau khi đặt vé thành công, người mua mở **Vé của tôi → Hiện mã QR**. Admin chọn địa điểm trong **Quản trị**, mở **Sự kiện**, rồi bấm **Check-in** cạnh sự kiện đã công bố. Có thể quét bằng camera, chọn ảnh mã QR hoặc nhập mã vé. Camera cần HTTPS hoặc truy cập qua loopback và quyền camera của trình duyệt. Một vé chỉ ghi nhận một lần vào cửa cho đúng sự kiện.

### Giới thiệu sự kiện

Trong **Quản trị**, điền mô tả khi tạo hoặc sửa bản nháp. Sau khi lưu bản nháp, bấm **Chọn ảnh sự kiện** để tải tối đa năm ảnh JPEG, PNG hoặc WebP, mỗi ảnh tối đa 2 MiB. Ảnh đầu tiên làm ảnh bìa. Khi công bố, trang chủ hiển thị ảnh bìa cùng mô tả và trang chi tiết cho phép xem cả thư viện ảnh.

### Báo cáo bán vé

Mở **Quản trị → Báo cáo bán vé** để xem số vé đã bán, sức chứa, tỷ lệ lấp đầy, số vé đã check-in và doanh thu theo sự kiện. Có thể lọc theo tên sự kiện hoặc địa điểm. Tổng hợp áp dụng cho toàn bộ kết quả tìm kiếm. Doanh thu là tổng thanh toán của đơn đã xác nhận, bao gồm đơn giả lập.

Endpoint `POST /api/v1/demo/payments/{paymentId}/result` cần `DEMO_PAYMENTS_ENABLED=true`. Gửi `{"result":"SUCCEEDED","delaySeconds":0}` hoặc `FAILED`. Cấu hình cùng `SIM_WEBHOOK_SECRET` dài ít nhất 32 ký tự trên API và worker. Worker giữ nguyên event ID và raw body khi retry, ký HMAC-SHA256 dạng hex trên `timestamp + "." + rawBody`. Khi chạy Compose, callback mặc định trỏ đến API nội bộ. Khi chạy API và worker ngoài Compose, đặt `SIM_WEBHOOK_URL=http://127.0.0.1:3000/api/v1/payments/webhooks/simulator`.

Sau callback thành công trong hạn, đọc `GET /api/v1/me/bookings` hoặc `GET /api/v1/bookings/{bookingId}` để lấy vé. Nếu hold đã hết hạn hoặc bị hủy, payment thành `REFUNDED` và hệ thống ghi một bản hoàn tiền giả lập. Worker tiếp tục gửi kết quả chưa được nhận và cảnh báo khi payment chờ hơn 10 phút mà simulator chưa có kết quả.

### Thông báo booking

Đặt `AMQP_URL` cho worker để gửi thông báo qua RabbitMQ. Khi đổi thông tin đăng nhập RabbitMQ trong Compose, cập nhật và URL-encode chúng trong `AMQP_URL`. Buyer đọc `GET /api/v1/me/notifications` với `limit` và `cursor` tùy chọn.

Booking vẫn được ghi khi broker gián đoạn. Worker gửi lại các bản ghi outbox chưa được xác nhận. Consumer dùng message ID để tránh tạo thông báo trùng, thử lại lỗi tạm qua ba quorum queue có TTL và đưa bản lỗi cuối đến `notifications.v1.dlq`. Khi đưa bản đã sửa từ DLQ về lại, giữ nguyên message ID và đặt lại attempt. [RabbitMQ publisher confirms](https://www.rabbitmq.com/docs/4.2/confirms) · [RabbitMQ quorum queues](https://www.rabbitmq.com/docs/4.2/quorum-queues)

### Redis và giới hạn request

Khi có `REDIS_URL`, API cache danh sách và chi tiết sự kiện công khai trong 15 giây. Publish làm mới cache ngay sau commit. Nếu Redis gián đoạn, catalog đọc PostgreSQL. Seat map, reservation, payment và booking đọc PostgreSQL trong mọi trường hợp.

Mỗi tài khoản được thử đăng nhập 5 lần/phút và mỗi IP 30 lần/phút. Mỗi buyer được tạo hold 12 lần và checkout 10 lần trong các cửa sổ 10 giây. Khi hết quota, API trả `429` và `Retry-After` theo giây. Nếu đã cấu hình Redis nhưng kết nối lỗi, ba thao tác được giới hạn trả `503`. Có thể bỏ trống `REDIS_URL` khi chạy API riêng cho phát triển.

Compose đặt `TRUST_PROXY_HOPS=1` cho Nginx và bind cổng API trên loopback. Giữ giá trị mặc định `0` khi API nhận request trực tiếp. Nginx thay `X-Forwarded-For` bằng địa chỉ thực của kết nối và giới hạn tốc độ cùng kích thước body cho webhook simulator. [Redis INCR](https://redis.io/docs/latest/commands/incr/) · [Nginx limit_req](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html)

### Kiểm tra restart và lưu dữ liệu

Chạy trên stack local. Các lệnh sau tạo một marker riêng trong từng dịch vụ. PostgreSQL dùng tài khoản và tên DB mặc định trong `.env.example`.

```sh
docker compose exec -T postgres psql -U ticketflow -d ticketflow -v ON_ERROR_STOP=1 -c "CREATE TABLE IF NOT EXISTS task002_smoke (id integer PRIMARY KEY); INSERT INTO task002_smoke VALUES (1) ON CONFLICT DO NOTHING;"
docker compose exec -T redis redis-cli SET ticketflow:task002:smoke ok
docker compose exec -T redis redis-cli SAVE
docker compose exec -T rabbitmq rabbitmqctl add_vhost task002-smoke
docker compose restart api web postgres redis rabbitmq
docker compose up -d --wait api web postgres redis rabbitmq
docker compose down
docker compose up -d --wait api web postgres redis rabbitmq
docker compose exec -T postgres psql -U ticketflow -d ticketflow -c "SELECT id FROM task002_smoke;"
docker compose exec -T redis redis-cli GET ticketflow:task002:smoke
docker compose exec -T rabbitmq rabbitmqctl list_vhosts name
```

Sau khi các container được tạo lại, kỳ vọng PostgreSQL trả `1`, Redis trả `ok` và RabbitMQ vẫn liệt kê `task002-smoke`. Chạy lại hai lệnh HTTP liveness. Dừng stack bằng `docker compose down` để giữ volumes.

### Observability và xử lý sự cố

Đặt `GRAFANA_ADMIN_PASSWORD` trong terminal rồi chạy:

```sh
docker compose -f compose.yaml -f compose.observability.yaml up --build -d --wait
docker compose logs api worker
```

Mở [TicketFlow Operations](http://127.0.0.1:3030/d/ticketflow-ops) với user `admin` của Grafana. [Prometheus Alerts](http://127.0.0.1:9090/alerts) hiển thị cảnh báo đang chờ và đang kích hoạt. API và worker chỉ bật scrape trong overlay; các cổng quản trị bind loopback. Nhật ký HTTP dùng `X-Request-Id` và tên route đã chuẩn hóa, chỉ ghi phương thức, mã phản hồi và thời gian. Không bật debug logging của proxy hoặc broker cho dữ liệu khách hàng.

| Tín hiệu | Kiểm tra và khôi phục |
| --- | --- |
| Lock timeout hoặc pool p95 tăng | Đọc `pg_stat_activity` và `pg_blocking_pids(pid)`, đối chiếu tần suất hold và lock timeout. Client retry bằng cùng idempotency key. |
| Expiry chậm | Kiểm tra heartbeat `expiry`, logs worker và số reservation `HELD` đã đến hạn. Khôi phục kết nối DB hoặc worker và quan sát backlog giảm. |
| PostgreSQL không sẵn sàng | So sánh trạng thái `/health/ready` với `pg_isready` và logs của PostgreSQL. Giữ nguyên volumes khi restart. |
| Redis mất kết nối | Kiểm tra `redis-cli ping`, catalog fallback và kết quả rate limit. Khôi phục Redis, sau đó thử lại request bị từ chối. |
| RabbitMQ ngắt hoặc outbox chậm | Kiểm tra broker và `published_at IS NULL` trong `outbox_events`. Khôi phục broker và xác nhận outbox tự thoát backlog. |
| DLQ có bản ghi | Kiểm tra metadata attempt và failure, sửa nguyên nhân rồi gửi lại từng message hợp lệ với message ID cũ và attempt 0. |

Chỉ trên môi trường local dùng cho kiểm thử, dừng PostgreSQL bằng `docker compose stop postgres`. Chờ lần scrape tiếp theo, kiểm tra `TicketFlowPostgresDown`, sau đó khởi động lại bằng `docker compose start postgres`. Kiểm tra metrics, trạng thái alert và readiness quay về bình thường.

### Benchmark k6

Docker Compose tạo một project, database và volume tạm cho mỗi lần chạy. K6 gửi traffic trong mạng Docker; stack này không publish cổng. Runner seed một sự kiện, 2.000 ghế và 2.000 buyer để giữ quota Redis trong bài đo. Mỗi lượt chạy tự dọn stack tạm sau khi lưu các báo cáo.

```sh
pnpm bench:load smoke
pnpm bench:load hot
pnpm bench:load mixed
pnpm bench:load catalog
pnpm bench:load spike
```

Smoke giữ ghế, thanh toán mô phỏng và hậu kiểm một vé cùng một thông báo. Hot tạo một đợt 50 buyer tranh cùng ghế, kỳ vọng một HTTP 201 và 49 `SEAT_UNAVAILABLE`. Mixed chạy 10 iterations/s trong 3 phút, dùng ghế nóng mỗi lượt thứ năm và checkout một phần lượt giữ thành công. Catalog warm-up 1 phút rồi đo 30 iterations/s trong 5 phút. Spike tăng đến 80 iterations/s rồi giảm để quan sát khả năng phục hồi.

Kết quả ở `artifacts/load/`, hoặc chỉ định thư mục qua đối số thứ hai. Mỗi thư mục chứa `setup.json`, `k6-summary.json` và `sql-verification.json`. Đọc riêng `iterations.rate` và `http_reqs.rate`. `seat_conflicts` là xung đột dự kiến; `throttled`, `backpressure` và `unexpected_errors` báo lỗi riêng. Dùng cùng Docker resources và chạy ít nhất ba lần trước khi trích một con số vào CV.

**Lần chạy local ngày 30/11/2026.** Smoke tạo một booking, một vé và một thông báo. Hot trả một 201 và 49 xung đột ghế. Mixed chạy 1.801 iterations với 1.981 HTTP requests, 360 xung đột dự kiến, 0 lỗi ngoài kỳ vọng và 0 dropped iterations. PostgreSQL xác nhận 90 booking, 90 vé, 90 thông báo và không có vi phạm trong truy vấn hậu kiểm. p95 của request giữ ghế là 9,72 ms trong lần chạy này. Đây là số liệu của một lần đo Docker local. [Smoke](tests/load/reports/local-smoke) · [Hot](tests/load/reports/local-hot) · [Mixed](tests/load/reports/local-mixed)

### Staging AWS

[Release and stage](.github/workflows/release.yml) build ba target `backend`, `migrate`, `web` trên `main`, đẩy lên GHCR và lưu bundle có ba image digest. API và worker dùng chung backend digest. Bước AWS chỉ chạy khi biến repository `TICKETFLOW_STAGING_ENABLED=true`. Workflow staging tuần tự qua AWS OIDC và Systems Manager. Caddy cấp chứng chỉ HTTPS; chỉ cổng 80 và 443 được publish. API, worker, PostgreSQL, Redis và RabbitMQ hoạt động trong mạng Compose.

Chuẩn bị lần deploy đầu tiên theo các bước sau.

1. Chuẩn bị một EC2 Linux amd64 có Docker Compose v2.24.4 trở lên, AWS CLI, SSM Agent và `flock`. Trỏ DNS đến host, cho phép cổng 80/443 trong security group và quản trị qua SSM. Cấu hình `docker login ghcr.io` cho user root với quyền kéo package nếu repository private.
2. Tạo GitHub environment `staging` chỉ cho `main`. IAM trust cho `token.actions.githubusercontent.com:aud=sts.amazonaws.com` và `sub=repo:OWNER/REPO:environment:staging`. Deploy role chỉ cần ghi prefix S3 `releases/`, gửi `AWS-RunShellScript` đến EC2 đã chọn và đọc trạng thái command. Instance role cần SSM Agent, đọc prefix đó và giải mã đúng SecureString. Đặt budget và mã hóa bucket release.
3. Tạo Parameter Store SecureString dạng dotenv từ `.env.example`, thay toàn bộ khóa/mật khẩu mẫu. Đặt `STAGING_SITE` bằng hostname, `APP_ORIGIN=https://<hostname>`, bật `DEMO_PAYMENTS_ENABLED=true`, và giữ URL PostgreSQL, Redis, RabbitMQ theo tên service nội bộ. Đặt `STAGING_SEED_ADMIN=true`, `TICKETFLOW_ADMIN_EMAIL` và `TICKETFLOW_ADMIN_PASSWORD` để cấp một admin staging dành riêng cho smoke. Lệnh seed chạy lặp lại vẫn giữ mật khẩu cũ.
4. Trong environment `staging`, đặt `STAGING_ROLE_ARN`, `STAGING_AWS_REGION`, `STAGING_BUCKET`, `STAGING_INSTANCE_ID`, `STAGING_ENV_PARAMETER`, `STAGING_URL` và `STAGING_SMOKE_ADMIN_EMAIL`. Lưu mật khẩu đã cấp ở `STAGING_SMOKE_ADMIN_PASSWORD` dạng GitHub environment secret. Bật biến repository rồi chạy workflow từ `main`.

Workflow khóa rollout trên host, kiểm tra digest, sao lưu PostgreSQL, chạy migration một lần rồi khởi động application. Smoke dùng dữ liệu tổng hợp riêng, kiểm tra HTTPS, cookie Secure, hold, thanh toán mô phỏng, vé và thông báo. Staging dành riêng cho demo trên một EC2; triển khai có thể gián đoạn ngắn và nhiều lần smoke sẽ để lại dữ liệu tổng hợp. Dùng volume backup bền vững và lịch copy mã hóa ra ngoài host trước khi duy trì staging lâu dài. [AWS Systems Manager Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command.html) · [Caddy Automatic HTTPS](https://caddyserver.com/docs/automatic-https)

```bash
# Trên staging qua phiên SSM, điền thư mục bundle release đã xác minh.
state=/opt/ticketflow
release="$state/releases/<commit-sha>"
"$release/db-maintenance.sh" backup "$release" "$state"
"$release/db-maintenance.sh" verify-restore "$release" "$state" "$state/backups/<dump-file>"
"$state/releases/<previous-sha>/deploy.sh" "$state/releases/<previous-sha>" "$state" rollback-compatible
```

`verify-restore` khôi phục vào một database tạm riêng, đọc số migration, booking, vé và thông báo rồi dọn database đó. Chỉ dùng `rollback-compatible` sau khi đã kiểm tra binary cũ tương thích schema mới. Trường hợp khác cần forward fix hoặc quy trình restore có chấp nhận mất dữ liệu.

Đã kiểm tra bằng registry và TLS cục bộ trước khi cấu hình AWS. Kết quả đó chỉ xác minh Compose, migration, smoke, backup/restore và rollback tương thích trên stack thử nghiệm. Chưa đo RPO/RTO và chưa xác minh deploy đến tài khoản AWS thật.

## Bằng chứng cho CV

- **Concurrency.** Bài test hot seat chạy 50 buyer với cùng một ghế. PostgreSQL xác nhận đúng một reservation giữ ghế. [k6 hot seat](tests/load/reports/local-hot) · [Race tests](apps/api/test/integration/reservations.test.cjs)
- **Giao dịch và phục hồi.** Playwright đi qua retry sau mất phản hồi, reload đang thanh toán, nhận vé và thông báo. Bản chạy thử staging đã sao lưu, khôi phục vào database riêng và rollback theo digest. [Test trình duyệt](apps/web/test/booking.spec.mjs) · [Script triển khai](infra/staging)
- **Quan sát vận hành.** Prometheus/Grafana theo dõi HTTP, pool wait, expiry, outbox và RabbitMQ. Kiểm thử local chủ động dừng PostgreSQL để xác nhận alert bật rồi tự tắt sau phục hồi. [Alert rules](infra/prometheus/alerts.yml) · [Dashboard](infra/grafana/dashboards/ticketflow.json)

Các bullet tiếng Anh có thể dùng trong CV.

- Built TicketFlow, a NestJS and React ticket booking system with atomic PostgreSQL reservations, idempotent checkout, and a reservation expiry worker.
- Implemented a transactional outbox with RabbitMQ publisher confirms, consumer deduplication, retry queues, and a dead-letter queue.
- Verified the single-winner seat invariant with 50 concurrent buyers and exercised booking, ticket issuance, and notifications with Playwright and k6.
