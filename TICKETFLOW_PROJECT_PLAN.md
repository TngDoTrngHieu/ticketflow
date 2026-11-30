# TicketFlow — High-Concurrency Ticket Booking System

Kế hoạch triển khai từ repository trống đến bản demo có thể tái lập. Đối tượng sử dụng là bạn và AI coding agent làm theo từng pull request. Các ngưỡng tải trong tài liệu là mục tiêu thử nghiệm. Trạng thái benchmark hiện tại là **chưa đo**.

## 1. Mục tiêu portfolio và phạm vi

CV hiện tại có **Learning English Platform** với Spring Boot, React, MySQL, tích hợp Gemini, MoMo và lưu trữ cloud. **Smart Hotel Management System** đã thể hiện nghiệp vụ đặt chỗ, REST API, RBAC và làm việc nhóm. Chứng chỉ **AWS Certified Cloud Practitioner** tạo nền tảng cho phần triển khai AWS. TicketFlow giữ React quen thuộc, bổ sung backend Node.js và tập trung vào bằng chứng về transaction, concurrency, thông điệp bất đồng bộ, kiểm thử và vận hành.

| Phạm vi | Nội dung |
| --- | --- |
| MVP | Sự kiện có một suất diễn và ghế đánh số. Khách xem lịch, đăng ký, đăng nhập, chọn 1–4 ghế, giữ ghế, thanh toán giả lập, xem vé và thông báo trong ứng dụng. Admin tạo địa điểm, ghế, sự kiện nháp và mở bán. |
| MVP vận hành | Race tests trên PostgreSQL thật, worker thu hồi ghế, idempotency, transactional outbox, RabbitMQ, Redis, Docker Compose, CI/CD, dashboard và bản staging AWS. |
| Nâng cao | Nhiều suất diễn, khách tự hủy sau thanh toán theo chính sách, payment sandbox bên thứ ba và đối soát, phòng chờ ảo, cập nhật ghế qua SSE, vé QR và check-in, quota theo đợt, nhiều replica và dịch vụ managed. Chọn dựa trên số đo và nhu cầu demo. |

- **Vai trò** — khách ẩn danh đọc dữ liệu công khai, buyer thao tác tài nguyên của mình, admin quản lý catalog. Tạo admin qua seed/CLI riêng có kiểm soát.
- **Vòng đời sự kiện** — `DRAFT → PUBLISHED`. Chỉ giữ ghế trong khoảng `[saleStartsAt, saleEndsAt)`. Sau khi publish, khóa cấu hình ghế, giá và thời gian trong MVP. Hold hợp lệ đã tạo vẫn thanh toán được đến hạn riêng, tối đa bằng `startsAt`.
- **Vòng đời đặt chỗ** — `HELD → CONFIRMED | EXPIRED | CANCELLED`. Hold mặc định 5 phút, toàn bộ ghế trong một yêu cầu cùng thành công hoặc cùng rollback. Hủy trước hạn trả ghế. Thanh toán thành công sinh một booking và một vé cho mỗi ghế.
- **Thanh toán demo** — provider mô phỏng thành công, thất bại, chậm và gửi lại callback. Chỉ dùng dữ liệu giả lập. Vé là mã tham chiếu để xem trong tài khoản.
- **Tiêu chí bắt buộc** — không bán trùng ghế, không bán vượt tồn, callback trùng không tạo thêm vé, lỗi RabbitMQ không làm mất nghiệp vụ đã commit, Redis mất dữ liệu không làm sai tồn kho. Mọi build phải chạy lại được từ commit và lockfile đã công bố.

## 2. Stack và kiến trúc

| Thành phần | Quyết định |
| --- | --- |
| Backend | Node.js LTS, TypeScript strict, NestJS, Prisma và SQL tham số hóa cho locking. Pin phiên bản runtime, package manager và image khi scaffold. |
| Frontend | React + TypeScript + Vite, TanStack Query, seat grid dùng bàn phím được. Deploy cùng origin với API qua reverse proxy. |
| Dữ liệu | PostgreSQL giữ toàn bộ trạng thái nghiệp vụ. Redis cache catalog công khai và rate limit phân tán. Đọc seat map từ PostgreSQL trong MVP. |
| Messaging | **RabbitMQ** phục vụ xử lý thông báo theo hàng đợi, routing, publisher confirm, manual ack và hàng đợi lỗi. Kafka phù hợp hơn nếu cần log sự kiện giữ lâu và replay cho nhiều nhóm consumer độc lập. MVP chỉ cần giao việc có retry và kiểm soát việc xử lý. [RabbitMQ confirms](https://www.rabbitmq.com/docs/confirms) · [Apache Kafka introduction](https://kafka.apache.org/intro/) |
| Dev và vận hành | pnpm workspace, Docker/Compose, GitHub Actions, Jest, Supertest, Testcontainers, Playwright, k6, Prometheus, Grafana và logs JSON. |

```mermaid
flowchart LR
    Browser["React"] --> Proxy["Reverse proxy HTTPS"]
    Proxy --> API["NestJS API · modular monolith"]
    API --> PG[("PostgreSQL")]
    API --> R[("Redis")]
    API --> SIM["Payment simulator · chỉ local/staging demo"]
    SIM -->|signed callback| API
    W["NestJS worker · cùng repository và domain code"] --> PG
    W -->|outbox publish| MQ["RabbitMQ"]
    MQ -->|delivery| W
    P["Prometheus"] -. scrape .-> API
    P -. scrape .-> W
    P --> G["Grafana"]
```

- `Auth/Users` sở hữu đăng nhập, session và role. `Catalog` sở hữu venue, mẫu ghế và sự kiện. `Inventory/Reservations` sở hữu ghế theo sự kiện và giữ ghế. `Payments/Bookings` phối hợp xác nhận, vé và đối soát. `Messaging/Notifications` quản lý outbox, consumer và thông báo.
- API là modular monolith với một PostgreSQL. Worker chạy entrypoint riêng để sweep, reconcile, relay và consume. Các use case dùng chung domain code. Public service của module nhận transaction context khi một use case cần commit xuyên module.
- Khởi đầu với một API và một worker. Kiểm thử chạy hai replica để chứng minh khóa nằm ở database. Chỉ cân nhắc tách service khi có yêu cầu độc lập về tải, deploy hoặc quyền sở hữu và đã biết cách giữ invariant khi mất transaction chung.
- Redis chỉ cache danh sách/chi tiết sự kiện công khai với TTL ngắn. Sau commit, invalidate theo khả năng kết nối, TTL giới hạn stale data. Cache miss chạy DB với timeout và pool giới hạn. Rate limit đường tạo hold/checkout và auth trả `503` khi Redis mất kết nối sau khi bật lớp bảo vệ. Webhook dùng chữ ký và giới hạn ở proxy, đọc booking vẫn có thể phục vụ nếu DB khỏe.

## 3. Schema PostgreSQL

PK mặc định UUID. Thời gian dùng `timestamptz` UTC. Tiền dùng `bigint` theo đơn vị nhỏ nhất và truyền qua JSON bằng chuỗi. MVP dùng VND, giá dương do server xác định. Mọi FK dùng `RESTRICT` với lịch sử đặt vé. Migration SQL bổ sung check và partial index mà Prisma schema chưa biểu đạt.

| Bảng | Cột và ràng buộc cần có |
| --- | --- |
| `users` | `id, email_normalized UNIQUE, password_hash, role, created_at`. Role mặc định BUYER. |
| `refresh_sessions` | `id, user_id FK, family_id, token_hash UNIQUE, expires_at, consumed_at, revoked_at`. Index `(family_id)`. |
| `venues` / `venue_seats` | Venue có `name`. Seat có `venue_id, section, row_label, seat_number`. Unique nhãn theo venue, unique `(venue_id,id)` để làm FK ghép. |
| `events` | `id, venue_id, title, status, sale_starts_at, sale_ends_at, starts_at, price_minor, currency, created_by`. Check `sale_starts_at < sale_ends_at <= starts_at`. Unique `(id,venue_id)`, index `(status,starts_at,id)`. |
| `event_seats` | PK `(event_id,seat_id)`. `venue_id, status, reservation_id NULL`. FK ghép sang event và venue seat bảo đảm cùng venue. FK `(event_id,reservation_id)` sang reservation. Check chỉ `HELD` có `reservation_id`. Trạng thái `AVAILABLE, HELD, SOLD`. |
| `reservations` | `id, event_id, user_id, status, expires_at, total_minor, currency, created_at`. Unique `(event_id,id)`. Partial index `(expires_at,id) WHERE status='HELD'`, index `(user_id,created_at,id)`. |
| `reservation_items` | PK `(reservation_id,seat_id)`. `event_id, price_minor`. FK ghép `(event_id,reservation_id)` và `(event_id,seat_id)`. Unique `(event_id,reservation_id,seat_id)` để kiểm tra liên kết khi phát vé. |
| `payments` | `id, reservation_id UNIQUE, provider, provider_ref, status, amount_minor, currency, review_required, created_at`. Unique `(provider,provider_ref)`. Trạng thái `PENDING, FAILED, SUCCEEDED, REFUNDED`. Một payment cho một hold. |
| `payment_webhook_events` | PK `(provider,provider_event_id)`. `payment_id NULL, payload_hash, disposition, received_at`. Lưu kết quả xử lý và hash, tránh lưu payload nhạy cảm. |
| `payment_refunds` | `id, payment_id UNIQUE, amount_minor, reason, status, created_at`. MVP ghi hoàn tiền giả lập trong transaction. |
| `bookings` / `tickets` | Booking có `reservation_id UNIQUE, payment_id UNIQUE, event_id, created_at`; FK ghép với reservation và FK ghép `(payment_id,reservation_id)` sang payments có UNIQUE tương ứng. Vé có `booking_id,event_id,reservation_id,seat_id,code UNIQUE`; FK ghép sang line item và `(booking_id,event_id,reservation_id)` sang booking có UNIQUE tương ứng, UNIQUE `(event_id,seat_id)`. Chủ sở hữu lấy qua reservation. |
| `idempotency_keys` | PK `(user_id,operation,key)`. `request_hash, status_code, response_json, expires_at`. Index `(expires_at)` để dọn. Snapshot giới hạn dung lượng và loại bỏ token. |
| `outbox_events` | `id, event_type, aggregate_id, schema_version, payload, occurred_at, available_at, attempts, lease_token, lease_until, published_at, last_error`. Partial index `(available_at,id) WHERE published_at IS NULL`. |
| `processed_messages` / `notifications` | PK `(consumer_name,message_id)` cho dedup. Notification có `id,user_id,event_id,booking_id,kind,created_at`, UNIQUE `(user_id,booking_id,kind)`. Index `(user_id,created_at,id)`. |
| `simulator_results` | `provider_ref PK, provider_event_id UNIQUE, result, delay_seconds, amount_minor, currency, occurred_at, next_delivery_at, delivered_at`. Lưu `delay_seconds` để kiểm tra replay cùng input. Index `(next_delivery_at) WHERE delivered_at IS NULL` hỗ trợ worker retry độc lập với trình duyệt. |

Publish tạo đúng một `event_seats` cho mỗi ghế của venue trong cùng transaction với đổi trạng thái. Trong MVP, mỗi event tối đa 2.000 ghế để seat map trả một snapshot có giới hạn. Đây là giới hạn sản phẩm. Seed có hai buyer, một admin, sự kiện mẫu và ghế riêng cho các bài test. Chỉ seed dữ liệu phá hủy được trên DB local/test.

## 4. Concurrency, expiry, payment và outbox

### 4.1 Các invariant cần chứng minh

1. Một `(event_id,seat_id)` chỉ có một dòng tồn kho. Một ghế `HELD` thuộc đúng một reservation và item tương ứng. `SOLD` có đúng một ticket sau commit. Dòng AVAILABLE không có chủ.
2. `CONFIRMED` đi cùng đúng một booking, payment `SUCCEEDED`, đủ ticket và outbox `booking.confirmed.v1`. Reservation ở trạng thái cuối chỉ được đọc lại.
3. Thanh toán chỉ thắng nếu khóa được reservation và ghế hợp lệ rồi kiểm tra `clock_timestamp() < expires_at`. Tại đúng hạn, expiry thắng. Timestamp do provider gửi chỉ phục vụ audit.
4. Tổng tiền là tổng giá chụp lúc giữ ghế. Callback phải khớp reference, số tiền, tiền tệ và quy tắc đổi trạng thái. Duplicate delivery luôn dùng cùng kết quả nghiệp vụ đã lưu.
5. Worker lặp lại sau lỗi hoặc restart vẫn hội tụ. Cache, HTTP timeout và message trùng có thể ảnh hưởng độ trễ, nhưng DB luôn giữ các invariant.

### 4.2 Giữ ghế, hủy và hết hạn

- **Giữ ghế** — validate 1–4 seat ID khác nhau. Tạo hoặc chiếm idempotency key trong transaction. Lấy khóa `FOR UPDATE` trên đúng các dòng `event_seats` theo thứ tự `seat_id` tăng dần. Đọc lại trạng thái và kiểm tra cửa sổ bán bằng giờ PostgreSQL sau khi lấy khóa. Thiếu ghế hoặc ghế đã có chủ thì trả lỗi toàn bộ. Tạo reservation/items, chuyển tất cả ghế sang HELD, lưu response idempotency và commit. Cài `lock_timeout` ngắn và transaction timeout. Dùng `SKIP LOCKED` cho hàng đợi công việc, thao tác chọn ghế cụ thể dùng khóa bình thường. [PostgreSQL SELECT locking](https://www.postgresql.org/docs/current/sql-select.html) · [PostgreSQL isolation](https://www.postgresql.org/docs/18/transaction-iso.html)
- **Thứ tự khóa** — luồng sửa reservation có sẵn lấy reservation trước, sau đó ghế theo `seat_id`, rồi payment nếu cần. Tạo hold chỉ khóa ghế đã tồn tại trước khi insert reservation mới. Mọi kiểm tra deadline quyết định trạng thái dùng giờ DB sau khi đã lấy các khóa cần thiết. Các khóa chỉ giữ trong transaction ngắn, mọi I/O bên ngoài thực hiện ngoài transaction. Retry toàn transaction với jitter và số lần giới hạn cho deadlock hoặc serialization failure. Trả `503 RETRYABLE_BUSY` khi hết ngân sách retry.
- **Sweeper** — poll mỗi 2 giây theo cấu hình. Mỗi transaction claim một reservation đến hạn bằng `ORDER BY expires_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`, khóa ghế, kiểm tra lại giờ và trạng thái, rồi chuyển EXPIRED và release đúng các ghế vẫn do reservation đó giữ. Worker lặp có giới hạn mỗi tick, có thể chạy nhiều replica. Ghế quá hạn vẫn hiện HELD tới khi release commit. API trả `expiresAt` và `serverTime` để UI ngừng checkout đúng hạn; database quyết định kết quả cuối. Admin theo dõi độ trễ giải phóng sau khi worker phục hồi.
- **Hủy** — khóa như sweeper. Nếu đã quá hạn, thực hiện EXPIRED rồi trả `409 HOLD_EXPIRED` sau commit. Hold đã CANCELLED trả lại cùng trạng thái; CONFIRMED trả `409 RESERVATION_FINALIZED`. Payment đang chờ có thể xác nhận ở provider sau hủy và sẽ được xử lý như thanh toán muộn.
- **Idempotency HTTP** — bắt buộc header ở tạo hold và checkout. Hash từ body đã validate, ID path và operation, chuẩn hóa thứ tự seat IDs. PostgreSQL unique serialize request cùng key. Request trùng key và hash nhận lại status/body ban đầu, kể cả response tạo hold đã hết hạn nên UI đọc lại resource. Khác hash trả `409 IDEMPOTENCY_KEY_REUSED`. Lưu kết quả thành công khi commit, lỗi validation hoặc rollback cho phép thử lại. Giữ key ít nhất 24 giờ sau khi commit, tài liệu client công bố rõ thời hạn. Dọn theo batch nhỏ.

### 4.3 Thanh toán giả lập và callback

1. Checkout khóa reservation và các ghế liên quan theo thứ tự đã quy định, dùng giờ DB để kiểm tra hạn. Với hold hợp lệ, tạo một payment PENDING có `providerRef` ổn định do server sinh, hoặc trả payment hiện có nếu đang PENDING. Một checkout đồng thời khác key vẫn nhận cùng payment nhờ khóa và unique. Payment FAILED buộc hủy hold và tạo hold mới để dùng payment mới. Khởi tạo checkout demo là thao tác DB nội bộ, nên không có cửa sổ gọi provider bên ngoài trước commit.
2. Buyer gửi kết quả giả lập qua endpoint demo thuộc đúng payment của mình, chỉ bật ở local/staging demo. Simulator lưu đúng một kết quả theo providerRef. Worker gửi callback có event ID ổn định, HMAC trên raw body và timestamp của lần gửi, retry với chữ ký mới cho cùng payload khi timeout/5xx. Staging demo phải có dữ liệu và secrets riêng.
3. Callback xác thực chữ ký và timestamp trước parse nghiệp vụ. Trong transaction, insert event theo unique `(provider,eventId)`, replay cùng hash trả outcome cũ, khác hash trả `409 EVENT_ID_COLLISION` và phát cảnh báo. Với event mới, khóa reservation → ghế → payment, kiểm tra lại reference, amount và currency. Sai dữ liệu hoặc ref lạ ghi outcome `REVIEW` và trả 200 sau commit. Nếu đã xác định payment, bật `review_required`. Lỗi DB retryable trả 503 để provider gửi lại.
4. Success khi hold hợp lệ tạo booking, tickets, chuyển ghế SOLD, reservation CONFIRMED và payment SUCCEEDED, ghi outbox trong một transaction. Success khi hold đã hủy hoặc quá hạn chuyển payment sang REFUNDED và ghi một bản hoàn tiền giả lập bằng unique payment ID. Nếu thấy HELD quá hạn, đồng thời expire và release bằng cùng transaction. Success hợp lệ với event ID mới sau SUCCEEDED/REFUNDED là no-op. FAILED chỉ chuyển từ PENDING và giữ ghế đến khi hủy hoặc hết hạn. Success sau FAILED, hoặc failure sau SUCCEEDED/REFUNDED, được đưa vào REVIEW. Simulator chỉ sinh một kết quả nghiệp vụ cuối cho mỗi payment.
5. Reconciliation job quét kết quả simulator chưa được giao hoặc payment PENDING quá thời gian dự kiến. Nếu simulator đã có kết quả, gửi lại theo cùng event ID. Nếu chưa có kết quả, giữ trạng thái PENDING và hiển thị trạng thái hold riêng, ghi cảnh báo khi backlog vượt ngưỡng. Chuyển sang provider thật ở advanced cần intent idempotency key ổn định, đối soát nguồn dữ liệu provider và refund saga với `REFUND_PENDING`, retry cùng refund key và xác nhận hoàn tiền từ provider.

### 4.4 Transactional outbox và thay đổi phía consumer

- **Relay** — claim batch đến hạn bằng `FOR UPDATE SKIP LOCKED`, commit lease có token và thời hạn, publish ngoài transaction. Dùng exchange `ticketflow.events`, routing key `booking.confirmed.v1`, durable queue `notifications.v1`, persistent message với `messageId=outbox.id`, payload versioned chỉ có IDs cần thiết. Dùng confirm channel với `mandatory`, liên kết return với publish tương ứng. Chỉ cập nhật `published_at` khi được confirm và không bị return, có điều kiện lease token vẫn khớp. Nack, timeout, channel mất hoặc unroutable dùng exponential backoff có jitter, lưu lỗi đã lọc và cảnh báo. Lease hết hạn cho phép claim lại. [RabbitMQ publishers](https://www.rabbitmq.com/docs/publishers)
- **Consumer** — trong một transaction insert dedup key và notification, sau commit mới ack. Delivery lặp nhận duplicate key và ack. Payload lỗi vĩnh viễn đưa DLQ. Lỗi tạm chuyển sang retry queue theo bậc delay, giữ nguyên message ID và tăng attempt, chỉ ack bản gốc sau confirm và kiểm tra routing. Nếu chưa thể đưa vào retry/DLQ, tạm ngừng consumer theo backoff rồi nhận lại bản gốc. Giới hạn retry trước DLQ. Retry queue phải có cơ chế chuyển trả an toàn, ví dụ quorum queue với at-least-once dead-lettering đã kiểm thử. Crash giữa republish và ack có thể tạo bản sao, dedup vẫn áp dụng.
- **Vận hành** — broker ngừng hoạt động làm backlog tăng nhưng API xác nhận được nếu DB khỏe. Re-drive có kiểm soát từ DLQ sau sửa lỗi, giữ nguyên ID, kiểm tra dedup trước. Retention dedup phải phủ toàn bộ cửa sổ retry/re-drive. MVP thông báo trong app nên side effect và dedup chung một transaction. Email bên ngoài cần idempotency riêng của provider.

## 5. API contract v1

Base `/api/v1`. JSON camelCase, ID UUID, timestamp ISO 8601 UTC, tiền là chuỗi số nguyên VND. Buyer/Admin gửi `Authorization: Bearer <accessToken>`. Mọi list có `?limit=20&cursor=...` tối đa 100, trả `{items:[],nextCursor:null}` hoặc cursor opaque theo sort key và ID ổn định. Seat map trả snapshot giới hạn 2.000 ghế. Xuất OpenAPI, kiểm tra response thực tế theo schema trong CI.

| Endpoint | Quyền | Request | Response thành công và lỗi riêng |
| --- | --- | --- | --- |
| `POST /auth/register` | Public | `{email,password}` | 201 User, 409 EMAIL_IN_USE |
| `POST /auth/login` | Public | `{email,password}` | 200 Auth + refresh cookie, 401 INVALID_CREDENTIALS |
| `POST /auth/refresh` | Cookie | Cookie và Origin | 200 Auth + cookie mới, 401 SESSION_INVALID |
| `POST /auth/logout` | Cookie | Cookie và Origin | 204, revoke family và xóa cookie |
| `GET /me` | Buyer/Admin | — | 200 User |
| `GET /events` | Public | Cursor, limit | 200 Page<Event> chỉ PUBLISHED |
| `GET /events/{eventId}` | Public | — | 200 Event PUBLISHED hoặc 404 |
| `GET /events/{eventId}/seats` | Public | — | 200 `{eventId,serverTime,items:Seat[]}`, 404 nếu event chưa public |
| `POST /admin/venues` | Admin | `{name}` | 201 Venue |
| `POST /admin/venues/{venueId}/seats` | Admin | `{items:[{section,rowLabel,seatNumber}]}`, 1–100 phần tử | 201 `{items:VenueSeat[]}`, 404, 409 DUPLICATE_SEAT |
| `POST /admin/events` | Admin | `{venueId,title,saleStartsAt,saleEndsAt,startsAt,priceMinor,currency}` | 201 Event DRAFT, 404 venue |
| `GET /admin/events/{eventId}` | Admin | — | 200 Event hoặc 404 |
| `POST /admin/events/{eventId}/publish` | Admin | — | 200 Event, replay trả event hiện có, 409 EVENT_NOT_PUBLISHABLE nếu số ghế ngoài 1–2.000 |
| `POST /events/{eventId}/reservations` | Buyer | `{seatIds:[uuid,...]}` + `Idempotency-Key` | 201 Reservation + Location, 404 event/ghế, 409 SEAT_UNAVAILABLE hoặc SALE_CLOSED |
| `GET /reservations/{reservationId}` | Owner | — | 200 Reservation hoặc 404 |
| `POST /reservations/{reservationId}/cancel` | Owner | — | 200 Reservation, 409 HOLD_EXPIRED hoặc RESERVATION_FINALIZED |
| `POST /reservations/{reservationId}/checkout` | Owner | Body rỗng + `Idempotency-Key` | 200 Payment, 409 HOLD_EXPIRED, RESERVATION_FINALIZED hoặc PAYMENT_FAILED |
| `GET /payments/{paymentId}` | Owner | — | 200 Payment hoặc 404 |
| `POST /demo/payments/{paymentId}/result` | Owner + demo flag | `{result:"SUCCEEDED"\|"FAILED",delaySeconds?:0..600}` | 202 `{eventId}`, replay cùng input trả ID cũ, 409 RESULT_ALREADY_SET nếu đổi input, 404 khi flag tắt |
| `POST /payments/webhooks/simulator` | Chữ ký | `X-Sim-Timestamp`, `X-Sim-Signature`, JSON theo mẫu | 200 `{disposition}` sau commit, 400 INVALID_PAYLOAD, 401 INVALID_SIGNATURE, 409 EVENT_ID_COLLISION, 503 nếu có thể retry |
| `GET /me/bookings` | Buyer | Cursor, limit | 200 Page<Booking> |
| `GET /bookings/{bookingId}` | Owner | — | 200 Booking hoặc 404 |
| `GET /me/notifications` | Buyer | Cursor, limit | 200 Page<Notification> |

`User={id,email,role}`, `Auth={accessToken,expiresIn,user}` với expiresIn tính bằng giây. `Venue={id,name}`, `VenueSeat={id,section,rowLabel,seatNumber}`, `Event={id,venueId,title,status,saleStartsAt,saleEndsAt,startsAt,priceMinor,currency}`. `Seat` mở rộng `VenueSeat` với `status,heldUntil` (nullable), ẩn chủ hold. `Payment={id,reservationId,status,amountMinor,currency}`. `Booking={id,eventId,reservationId,createdAt,tickets:[{id,seatId,code}]}`. `Notification={id,eventId,bookingId,kind,createdAt}`. `disposition` thuộc `CONFIRMED,REFUNDED,FAILED_RECORDED,NOOP,REVIEW`.

```http
POST /api/v1/events/{eventId}/reservations
Authorization: Bearer <accessToken>
Idempotency-Key: 9318f527-e8b0-4e6a-ba38-19a9a6d349f3
Content-Type: application/json

{"seatIds":["<seatA>","<seatB>"]}
```

```json
{
  "id": "<reservationId>",
  "eventId": "<eventId>",
  "status": "HELD",
  "seatIds": ["<seatA>", "<seatB>"],
  "expiresAt": "2030-05-20T12:05:00Z",
  "serverTime": "2030-05-20T12:00:00Z",
  "totalMinor": "1200000",
  "currency": "VND",
  "bookingId": null
}
```

GET reservation trả cùng shape với `serverTime` mới và `bookingId` sau khi confirm. Callback mẫu dùng placeholder cho ID.

```json
{
  "eventId": "<providerEventId>",
  "providerRef": "<stableProviderRef>",
  "status": "SUCCEEDED",
  "amountMinor": "1200000",
  "currency": "VND",
  "occurredAt": "2030-05-20T12:01:30Z"
}
```

Lỗi dùng `application/problem+json`. Trả `400 VALIDATION_ERROR` cho DTO/header thiếu, `401 UNAUTHENTICATED`, `403 FORBIDDEN` khi sai role/Origin, `404 NOT_FOUND` nếu tài nguyên không có hoặc sai owner, `409 IDEMPOTENCY_KEY_REUSED` khi đổi payload cùng key, `429 RATE_LIMITED` với `Retry-After`, `503 RETRYABLE_BUSY | DEPENDENCY_UNAVAILABLE`, `500 INTERNAL_ERROR`. Response có thể thêm `fieldErrors` khi validate.

```json
{
  "type": "urn:ticketflow:problem:seat-unavailable",
  "title": "Selected seats are no longer available",
  "status": 409,
  "code": "SEAT_UNAVAILABLE",
  "requestId": "<requestId>"
}
```

## 6. Security và frontend

- Argon2id cho mật khẩu. JWT ngắn hạn, gợi ý 10–15 phút, verify thuật toán cố định, issuer, audience và expiry. React lưu access token trong memory. Refresh token opaque, hash tại DB, cookie HttpOnly, Secure trên HTTPS, SameSite=Lax, path `/api/v1/auth`. Rotate/revoke trong transaction, phát hiện reuse thì revoke family. Client gom concurrent refresh trong một tab và phối hợp giữa tab hoặc yêu cầu đăng nhập lại nếu session bị revoke. Logout revoke family, access token cũ tự hết hạn.
- Register luôn tạo BUYER. Scope booking, hold và payment bằng user ID trong query. DTO whitelist, reject field thừa, giới hạn kích thước request và độ dài header. Câu SQL tham số hóa. Dùng cùng origin, HTTPS và security headers. Kiểm tra Origin cho refresh/logout. Proxy chỉ nhận forwarded IP từ nguồn đã cấu hình.
- HMAC-SHA256 trên `timestamp + "." + rawBody`, so constant-time sau kiểm tra độ dài và chặn chữ ký quá cửa sổ 5 phút theo cấu hình. Secrets riêng theo môi trường và có quy trình rotation. Redact cookie, token, mật khẩu, raw webhook. Kiểm thử cả trường hợp body bị đổi giữa ký và gửi.
- Redis rate limit atomic có TTL cho login theo IP/tài khoản và hold/checkout theo buyer. Proxy giới hạn webhook và body size. Dashboard, DB, Redis và broker management chỉ truy cập qua mạng riêng hoặc đường quản trị có xác thực.
- React có danh sách sự kiện, seat grid dùng bàn phím, countdown tính từ `serverTime`, checkout mô phỏng, booking, thông báo và admin forms. Sau 409 fetch lại ghế. Khi pending poll có giới hạn, cho phép đọc lại sau timeout. Retry cùng thao tác dùng cùng key, khi buyer đổi ghế thì dùng key mới. Sau FAILED hướng dẫn hủy rồi giữ lại. Có loading, empty và thông báo lỗi tiếng Việt.

## 7. Kiểm thử, benchmark và observability

| Tầng | Kiểm thử cần chạy |
| --- | --- |
| Unit Jest | State transitions, tiền bigint, canonical hash, deadline boundary, mapping lỗi, chữ ký và redaction. |
| Integration Testcontainers | PostgreSQL migration sạch và upgrade, locking, constraints, idempotency, Redis outage, RabbitMQ confirm/return/retry/DLQ và dedup. |
| Supertest HTTP | Contract OpenAPI, validation, auth/RBAC, owner isolation, bộ luồng giữ → checkout → webhook → booking và các mã lỗi. |
| Race và fault | Dùng hai kết nối DB độc lập và barrier. Tranh một ghế, bộ ghế chồng nhau, callback đợi lock vượt deadline, callback vs sweep/cancel, crash sau commit trước trả HTTP, crash sau broker confirm trước mark, broker xuống rồi phục hồi. |
| Playwright | Admin publish, buyer chọn ghế/mua/xem vé, hai buyer thấy kết quả conflict, countdown hết hạn, reload khi payment pending. |

**Kịch bản k6 và ngưỡng thử nghiệm**. Chạy local/staging do bạn kiểm soát, với dữ liệu test riêng và các tham số có thể lặp lại.

| Kịch bản | Thiết lập ban đầu |
| --- | --- |
| Hot seat | 50 VU, mỗi VU user và key riêng, cùng tranh 1 ghế. Mục tiêu đúng một 201 và còn lại 409 khi tắt throttle trong môi trường test. |
| Catalog | Warm-up 1 phút, 30 iterations/s trong 5 phút, một GET mỗi iteration. Ngưỡng minh họa p95 < 300 ms, unexpected errors < 1%, dropped iterations = 0. |
| Mixed booking | 10 iterations/s trong 3 phút, cả ghế nóng và ghế rải đều, dataset đủ tồn hoặc khai báo thời điểm cạn. Mục tiêu p95 hold < 500 ms, unexpected errors < 1%, dropped iterations = 0. |
| Spike và recovery | Tăng arrival rate theo bậc, theo dõi pool, lock wait, 429/503 và backlog. Đo với quota staging và nếu cần đo raw service thì ghi rõ cấu hình riêng. |

Hậu kiểm SQL đối chiếu SOLD với ticket, booking với đúng số reservation items, payment và outbox, notification trùng và expiry lag. Lưu SHA, image, vCPU/RAM, topology, pool size, seed, VU, thời gian warm-up, offered/achieved rate, p50/p95/p99, lỗi, dropped iterations và raw output. Phân loại 409 nghiệp vụ, 429 throttle, 503 backpressure và 5xx bất ngờ riêng. Tách iterations/s khỏi requests/s khi một iteration có nhiều request. Chạy lại ít nhất ba lần cùng cấu hình nếu dùng kết quả cho portfolio. Báo kết quả thật và điều kiện đo. [k6 arrival rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/) · [k6 dropped iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/)

- **Logs** — JSON với request ID, operation, latency, status, reservation ID/outbox ID khi cần truy vết. Truyền correlation ID vào event metadata. Tránh dùng các ID này làm metric label.
- **Metrics** — HTTP duration/count theo route template, pool wait, lock timeout, hold/conflict/expired, expiry lag, duplicate/review webhook, outbox pending/oldest age/retry, queue depth/DLQ, Redis hit/miss, thời gian từ commit đến notification.
- **Dashboard và alerts** — lưu cấu hình Prometheus/Grafana vào Git. Ngưỡng staging gợi ý DLQ > 0, outbox cũ nhất > 60 giây trong 5 phút, expiry lag > 10 giây trong 2 phút. Runbook đối chiếu worker heartbeat, broker/binding, lock wait và DB trước khi re-drive.
- **Health** — `/health/live` kiểm tra tiến trình, `/health/ready` API dựa trên PostgreSQL với timeout, báo Redis/RabbitMQ degraded riêng. Worker báo heartbeat từng loop và metrics nội bộ. Broker down vẫn chạy sweeper.

## 8. Repository, quy ước và agent workflow

```text
ticketflow/
├── AGENTS.md
├── README.md
├── TICKETFLOW_PROJECT_PLAN.md
├── apps/
│   ├── api/src/modules/{auth,users,catalog,inventory,reservations,payments,bookings,notifications}/
│   ├── web/src/{features,api,components,routes}/
│   └── worker/src/{expiry,payments,outbox,notifications}/
├── packages/
│   ├── core/                  # use cases và state transitions chia sẻ giữa API/worker
│   ├── database/prisma/       # schema, migrations, seed
│   └── contracts/            # OpenAPI bản lưu và client types được generate
├── infra/{docker,proxy,prometheus,grafana}/
├── tests/{integration,e2e,race,load}/
├── docs/{adr,tasks,runbooks,benchmarks}/
├── .agents/{skills,rules,workflows}/
├── .github/workflows/
├── compose.yaml
├── .env.example
└── pnpm-workspace.yaml
```

Controller chỉ nhận DTO, authorize và gọi use case. Use case sở hữu transaction boundary. Repository nhận transaction client khi được gọi trong transaction. Module gọi public interface của nhau, kiểm tra vòng phụ thuộc. TypeScript strict, đặt tên theo nghiệp vụ, có formatter/lint dùng chung, tránh `any`, truyền time và random qua interface tại nơi cần test. Transaction retry phải chạy lại toàn use case và giữ nguyên idempotency key. Mọi thay đổi API cập nhật OpenAPI, client types và tests. Migration chạy sạch và upgrade từ phiên bản trước, ưu tiên expand → migrate dữ liệu → contract trong nhiều bản phát hành. ADR ghi quyết định đổi locking, deadline, queue hoặc trạng thái.

### Kỹ năng hướng dẫn AI coding agent

Mỗi `SKILL.md` trong `.agents/skills/<name>/` mô tả trigger, input, checklist, lệnh test và output bàn giao. `AGENTS.md` chỉ định đường dẫn để agent đọc theo task. Nếu công cụ không tự khám phá các file này, đọc thủ công theo chỉ dẫn.

| Skill | Khi dùng | Kết quả cần có |
| --- | --- | --- |
| `nest-module` | Thêm use case/controller | DTO, auth boundary, service/module test |
| `postgres-concurrency` | Sửa inventory/transaction/schema | Invariant, thứ tự khóa, migration và race test |
| `api-contract` | Thêm/sửa endpoint | OpenAPI, generated types, match lỗi và contract test |
| `reliable-messaging` | Sửa callback, outbox, worker | Replay/failure matrix, dedup proof, retry/DLQ test |
| `security-review` | Auth, webhook, ownership, deploy | Scope quyền, redaction, secret handling và negative tests |
| `test-and-benchmark` | Race, integration và k6 | Fixture, lệnh chạy, raw results và điều kiện đo |
| `git-delivery` | Kết thúc task | Diff nhỏ, Conventional Commit, PR checklist và test evidence |
| `task-self-review` | Trước khi đóng hoặc chuyển task | Một vòng review thay đổi, bằng chứng theo từng tiêu chí và kết luận Sẵn sàng hoặc Chưa sẵn sàng |

Chỉ bắt đầu task kế tiếp sau khi `$task-self-review` xác nhận mọi tiêu chí nghiệm thu và kiểm tra bắt buộc của task hiện tại đã đạt.

**Quy tắc workflow**. Agent đọc `AGENTS.md`, kế hoạch, file task, ADR liên quan và `git status`. Chọn đúng một task đã đủ dependency. Liệt kê invariant và acceptance trước khi sửa. Viết thay đổi nhỏ, chạy test mục tiêu rồi quality gate của repo. Nếu sửa contract/schema trong phạm vi task, cập nhật migration/spec/ADR và nêu tác động trong PR. Trả danh sách file, test đã chạy với kết quả thật, điểm chưa xác minh và việc còn lại. Giữ nguyên thay đổi sẵn có của người dùng. Chỉ commit/push khi được giao, không force push, không thay secrets, không chạy migration phá hủy trên dữ liệu thật. Copy rule bắt buộc vào `AGENTS.md`, checklist theo loại task vào `.agents/rules/` và quy trình mở/kết thúc task vào `.agents/workflows/`.

## 9. Docker, CI/CD và deploy

1. **Local** — cài Git, Docker với Compose và Node/pnpm theo phiên bản pin. Copy `.env.example` thành `.env`. Định nghĩa `DATABASE_URL`, `REDIS_URL`, `AMQP_URL`, `APP_ORIGIN`, `JWT_SIGNING_KEY`, `SIM_WEBHOOK_SECRET`, `DEMO_PAYMENTS_ENABLED`. Chỉ đưa mẫu placeholder vào Git. Sau khi có seed ở TASK-006, dùng `pnpm install --frozen-lockfile`, `docker compose up -d postgres redis rabbitmq`, `pnpm db:migrate:deploy`, `pnpm db:seed`, `pnpm dev`. Compose hỗ trợ `docker compose up --build` từ TASK-002, thêm migration one-shot ở TASK-003 và chạy seed riêng.
2. **Image** — multi-stage, build artifacts copy vào runtime non-root, pin base image, từng service có healthcheck, graceful shutdown dừng nhận request/job mới rồi hoàn tất hoặc để lease hết hạn, pool đóng an toàn. Đồng nhất image API/worker theo SHA, entrypoint khác nhau. Web build thành assets tĩnh. Volume riêng và mạng nội bộ cho hạ tầng.
3. **CI mỗi PR** — frozen install, lint, typecheck, unit, migrate trên Testcontainers, integration/race, OpenAPI diff, build, smoke Docker và Playwright theo milestone. Upload report khi fail. Bảo vệ `main` bằng required checks, PR và squash merge với thông điệp Conventional Commit. k6 dài chạy manual trên môi trường riêng. CI chặn secret leak và scan image khi phát hành.
4. **CD staging trên AWS** — phương án portfolio một EC2 chạy Compose và HTTPS reverse proxy. PostgreSQL, Redis, RabbitMQ có volume riêng và port không publish công khai. Dùng registry GHCR, deploy bằng image digest, AWS IAM OIDC từ GitHub Actions và Systems Manager cho rollout. Lấy secrets từ Parameter Store SecureString hoặc Secrets Manager với quyền tối thiểu. HTTPS bên ngoài, Set-Cookie Secure, demo payments có script seed tài khoản giả và dữ liệu riêng. Thiết lập budget, ghi giới hạn một host và lưu restore runbook. Nâng cấp managed DB/broker hoặc nhiều AZ theo nhu cầu.
5. **Release và rollback** — merge `main` build/push image gắn SHA và lưu digest. Environment staging deploy tuần tự. Backup trước migration có rủi ro, chạy migration job riêng và dừng rollout nếu lỗi. Smoke HTTPS, health, một luồng hold–pay–booking trên fixture dành riêng và kiểm tra worker. Nếu binary lỗi, revert về digest trước khi schema tương thích. Nếu schema không tương thích, ưu tiên forward fix hoặc restore có xác minh và quyết định chấp nhận mất dữ liệu. Kiểm thử backup restore vào DB khác và ghi RPO/RTO quan sát được nếu đã đo.

## 10. Roadmap và lệnh Git theo task

Mỗi task là một PR độc lập. Khởi tạo remote có sẵn `main` và pull về trước TASK-001, chẳng hạn tạo repo với README rồi clone. Với từng task, chạy ba lệnh đầu để bắt đầu, thực hiện nội dung và test, dùng `git status` cùng `git diff` kiểm tra phạm vi, sau đó stage các file của task, commit và push bằng ba lệnh cuối. `git add -p` dùng cho file đã theo dõi. Trước commit, thêm file mới bằng `git add -- <đường-dẫn-file-mới>` và kiểm tra `git diff --cached`. Mở PR vào `main` trên GitHub, đính kèm acceptance và đầu ra test, chờ CI rồi squash merge. Có thể giữ nhánh `develop` nếu repo đã dùng Git Flow, khi đó đổi base cho toàn bộ chuỗi.

TASK-001 tạo script `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`. Các task tương ứng bổ sung `pnpm test:integration`, `pnpm test:e2e`, `pnpm test:race`, `pnpm test:web`, `pnpm openapi:check` và `pnpm db:migrate:deploy`. Danh sách test ở từng task bổ sung cho CI đang có.

| Mốc | Task | Bản demo cuối mốc |
| --- | --- | --- |
| Nền tảng | 001–005 | API, Compose, DB, CI và auth |
| Nghiệp vụ đặt vé | 006–011 | Catalog, giữ ghế, expiry và thanh toán đã có race tests |
| Tích hợp sản phẩm | 012–014 | Notification tin cậy, Redis và React |
| Vận hành và portfolio | 015–018 | Dashboard, benchmark tái lập, staging và hồ sơ dự án |

### TASK-001 · Scaffold workspace và quy ước

- **Phụ thuộc** — Remote có nhánh main.
- **Acceptance** — Tạo NestJS API, bootstrap worker, React Vite, workspace, env schema, AGENTS.md, ADR modular monolith, /health/live. Clone sạch cài và build được.
- **Test** — pnpm lint, pnpm typecheck, pnpm test, pnpm build và smoke GET /health/live.

```bash
git switch main
git pull --ff-only origin main
git switch -c chore/project-init

git add -p
git commit -m "chore(repo): initialize TicketFlow workspace"
git push -u origin chore/project-init
```

### TASK-002 · Docker dev stack

- **Phụ thuộc** — TASK-001 đã merge.
- **Acceptance** — Compose chạy API/web/worker và PostgreSQL, Redis, RabbitMQ. Có healthcheck, volumes, .env.example và config tách theo môi trường.
- **Test** — docker compose config, build, up, health, restart và xác minh volume giữ dữ liệu.

```bash
git switch main
git pull --ff-only origin main
git switch -c chore/docker-setup

git add -p
git commit -m "chore(docker): add reproducible local stack"
git push -u origin chore/docker-setup
```

### TASK-003 · PostgreSQL và CI nền tảng

- **Phụ thuộc** — TASK-002 đã merge.
- **Acceptance** — Thiết lập Prisma, Testcontainers và workflow PR. Triển khai migration theo từng module từ task sau, chốt liveness/readiness DB.
- **Test** — Migrate từ DB trống, kiểm tra readiness khi DB down, CI chạy install/lint/typecheck/unit/build/integration.

```bash
git switch main
git pull --ff-only origin main
git switch -c ci/database-foundation

git add -p
git commit -m "ci(db): validate PostgreSQL migrations and builds"
git push -u origin ci/database-foundation
```

### TASK-004 · Auth và session

- **Phụ thuộc** — TASK-003 đã merge.
- **Acceptance** — Thêm users/refresh_sessions, register, login, refresh, logout và /me. Rotate cookie, revoke khi reuse.
- **Test** — Supertest cho register/login, password sai, refresh replay, hai lần refresh đồng thời, Origin sai và logout.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/auth-sessions

git add -p
git commit -m "feat(auth): implement login and refresh rotation"
git push -u origin feat/auth-sessions
```

### TASK-005 · RBAC và ownership

- **Phụ thuộc** — TASK-004 đã merge.
- **Acceptance** — Admin seed riêng, guards và chính sách owner tái sử dụng. API tài nguyên ở task sau áp dụng owner trong query.
- **Test** — Test public, thiếu JWT, role mismatch và đảm bảo register không nhận role admin.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/user-rbac

git add -p
git commit -m "feat(auth): enforce roles and ownership checks"
git push -u origin feat/user-rbac
```

### TASK-006 · Venue, sự kiện và inventory

- **Phụ thuộc** — TASK-005 đã merge.
- **Acceptance** — Thêm venue/seat/event admin APIs và public events/seat map. Publish khóa event trước khi snapshot và tạo inventory cùng commit. Đồng bộ thao tác chỉnh mẫu và snapshot bằng khóa venue nếu có thêm ghế đồng thời.
- **Test** — Test draft ẩn, publish rỗng, hai publish cùng lúc, FK cùng venue, publish rollback và dữ liệu map không lộ người giữ.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/event-inventory

git add -p
git commit -m "feat(catalog): publish events and snapshot seat inventory"
git push -u origin feat/event-inventory
```

### TASK-007 · Giữ ghế transactional và HTTP idempotency

- **Phụ thuộc** — TASK-006 đã merge.
- **Acceptance** — Tạo schema reservations/items/idempotency, endpoint create/get. Commit theo lock ordering, đúng TTL và giới hạn 1–4 ghế.
- **Test** — Race 50 request một ghế, bộ ghế chồng nhau, khác event, retry cùng key/hash, timeout sau commit và khác owner.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/reservation-concurrency

git add -p
git commit -m "feat(reservations): add atomic idempotent seat holds"
git push -u origin feat/reservation-concurrency
```

### TASK-008 · Hủy và sweeper

- **Phụ thuộc** — TASK-007 đã merge.
- **Acceptance** — Thêm cancel và worker chạy lặp. Hai sweeper không release hai lần, worker restart bắt kịp backlog.
- **Test** — Test đúng hạn, cancel lặp, worker chết giữa transaction, hết hạn rồi khách khác giữ lại, lock contention.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/reservation-expiry

git add -p
git commit -m "feat(reservations): expire and release seats safely"
git push -u origin feat/reservation-expiry
```

### TASK-009 · Checkout và simulator

- **Phụ thuộc** — TASK-008 đã merge.
- **Acceptance** — Thêm payments, simulator_results, checkout/read/result. Worker lên lịch gửi signed callback. Kiểm tra hợp đồng callback bằng HTTP fixture ở task này, handler nghiệp vụ hoàn thành tại TASK-010.
- **Test** — Test hai checkout khác key cùng payment, replay kết quả, wrong owner, flag off, chữ ký và delivery retry cùng event ID.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/payment-simulator

git add -p
git commit -m "feat(payments): create idempotent demo checkout"
git push -u origin feat/payment-simulator
```

### TASK-010 · Callback idempotent, booking, vé và outbox write

- **Phụ thuộc** — TASK-009 đã merge.
- **Acceptance** — Callback validate/dedup, phát vé hoặc ghi refund giả lập. Thêm booking GET/list, reconciliation và outbox insert cùng commit. Demo mua vé chạy được từ task này.
- **Test** — Test callback duplicate/collision, mismatch amount, payment vs expiry khi đợi lock, late refund một lần, rollback thử lỗi ghi outbox.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/payment-confirmation

git add -p
git commit -m "feat(payments): finalize bookings and write outbox atomically"
git push -u origin feat/payment-confirmation
```

### TASK-011 · Khóa chất lượng nghiệp vụ

- **Phụ thuộc** — TASK-010 đã merge.
- **Acceptance** — Chốt OpenAPI và generated client types. Tự động kiểm tra các invariant hậu kiểm và CI với hai API/worker instance khi phù hợp.
- **Test** — pnpm test:race, pnpm test:e2e, pnpm openapi:check. Test lỗi HTTP, payment replays và hai client độc lập.

```bash
git switch main
git pull --ff-only origin main
git switch -c test/booking-contract-races

git add -p
git commit -m "test(booking): verify contracts and cross-process races"
git push -u origin test/booking-contract-races
```

### TASK-012 · RabbitMQ relay và consumer

- **Phụ thuộc** — TASK-011 đã merge.
- **Acceptance** — Claim lease, confirm với mandatory, manual ack, bounded retry và DLQ. Endpoint list thông báo hiển thị đúng một lần.
- **Test** — Broker down/recovery, unroutable, lease hết hạn, crash sau confirm trước mark, crash sau consumer commit trước ack, lỗi retry → DLQ.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/reliable-notifications

git add -p
git commit -m "feat(messaging): publish outbox and deduplicate notifications"
git push -u origin feat/reliable-notifications
```

### TASK-013 · Redis cache và rate limit

- **Phụ thuộc** — TASK-012 đã merge.
- **Acceptance** — Cache catalog có TTL/invalidation, Redis limiter atomic, outage policy và proxy guard cho webhook.
- **Test** — Test hit/miss, TTL, 429 + Retry-After, degrade 503 ở đường bảo vệ và seat/booking đọc từ DB.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/redis-cache-throttle

git add -p
git commit -m "feat(redis): cache catalog and throttle booking writes"
git push -u origin feat/redis-cache-throttle
```

### TASK-014 · React end-to-end

- **Phụ thuộc** — TASK-013 đã merge.
- **Acceptance** — React buyer/admin theo mục 6, client theo OpenAPI, countdown, retry có key, error states và keyboard navigation.
- **Test** — pnpm test:web. Playwright happy path, buyer khác tranh ghế, hết hạn, reload khi pending và sai role.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/web-booking-flow

git add -p
git commit -m "feat(web): deliver buyer and admin booking flows"
git push -u origin feat/web-booking-flow
```

### TASK-015 · Observability và runbook

- **Phụ thuộc** — TASK-014 đã merge.
- **Acceptance** — Logs JSON, metrics và dashboard ingest được. Runbook cho lock/expiry lag, Redis/broker và DLQ.
- **Test** — Trigger cảnh báo bằng outage kiểm soát, đối chiếu metrics với DB, xác nhận logs redact và dashboard truy vết được.

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/observability

git add -p
git commit -m "feat(ops): add metrics dashboards and incident runbooks"
git push -u origin feat/observability
```

### TASK-016 · Benchmark có thể chạy lại

- **Phụ thuộc** — TASK-015 đã merge.
- **Acceptance** — Tạo fixtures, suites k6 và truy vấn hậu kiểm. Lưu raw reports, setup và kết quả thật khi chạy.
- **Test** — Smoke k6, chạy hot seat và mixed, đối chiếu invariant, ghi rõ ngưỡng nào pass/fail.

```bash
git switch main
git pull --ff-only origin main
git switch -c test/load-benchmark

git add -p
git commit -m "test(load): add reproducible k6 scenarios"
git push -u origin test/load-benchmark
```

### TASK-017 · CD và AWS staging

- **Phụ thuộc** — TASK-016 đã merge.
- **Acceptance** — Pipeline build image trên main, deploy digest, migration one-shot, HTTPS, smoke, backup/restore và rollback theo mục 9.
- **Test** — Chạy workflow staging, kiểm thử restore trên DB riêng, rollback thử image tương thích và kiểm tra mạng riêng.

```bash
git switch main
git pull --ff-only origin main
git switch -c ci/aws-staging

git add -p
git commit -m "ci(deploy): release immutable images to AWS staging"
git push -u origin ci/aws-staging
```

### TASK-018 · README, demo và CV evidence

- **Phụ thuộc** — TASK-017 đã merge.
- **Acceptance** — README start-to-demo, ADR, video/GIF ngắn, links tới test/load reports, cảnh báo giới hạn staging và CV bullets dựa trên bằng chứng.
- **Test** — Một người khác clone và theo README đến booking. Đối chiếu mọi claim với commit, test hoặc report.

```bash
git switch main
git pull --ff-only origin main
git switch -c docs/portfolio-evidence

git add -p
git commit -m "docs(portfolio): publish demo and engineering evidence"
git push -u origin docs/portfolio-evidence
```

## 11. Definition of Done và hồ sơ ứng tuyển

- Acceptance được chứng minh bằng test hoặc hướng dẫn tái lập, CI xanh, diff và migration/spec được review. PR ghi tác động đến dữ liệu, xử lý timeout/retry và điều kiện rollback khi có liên quan.
- README có kiến trúc, prerequisites, lệnh chạy, seed, API docs, bản đồ schema, sơ đồ hold–confirm–expire, cách test race, cách chạy k6, runbook và các quyết định trong `docs/adr/`. Nêu rõ demo sử dụng thanh toán mô phỏng.
- Demo 2–3 phút với hai tài khoản tranh một ghế, giữ ghế khác đến hết hạn, gửi lại callback, xem đúng một booking/notification. Trong local tạm dừng broker rồi bật lại để quay cảnh backlog rút đi. Kèm permalink đến test race, outbox migration, dashboard, PR mẫu và workflow xanh.
- Lưu kết quả ở `docs/benchmarks/<run-id>/` với cấu hình, script, kết quả thô, SQL hậu kiểm và giới hạn. Khi chưa chạy, README ghi **Benchmark chưa đo**. Sau khi chạy, chỉ trích số đã đo kèm topology và loại workload. Chỉ ghi AWS deploy sau khi staging thực sự chạy.

**CV bullets tiếng Anh**. Chọn 2–3 dòng tương ứng với phần đã triển khai và có bằng chứng.

- Built TicketFlow with NestJS, React, and PostgreSQL, using database transactions and row-level locks to protect seat reservations under concurrent requests.
- Implemented expiring holds and idempotent payment callbacks, and verified duplicate delivery and payment-versus-expiry races with PostgreSQL integration tests.
- Delivered booking notifications through a transactional outbox and RabbitMQ, with retry, dead-letter handling, and consumer deduplication.
- Containerized the application with Docker and deployed a staging environment on AWS through GitHub Actions.
- Measured [workload] at [achieved rate] with [p95 latency] and [unexpected error rate] on [environment], verifying [invariant] against persisted data.

Dòng cuối là mẫu điền từ report thật. Khi phỏng vấn, đi theo một race cụ thể từ thứ tự khóa và ràng buộc DB đến test và log. Với notification, giải thích điều xảy ra nếu process chết sau broker confirm và trước khi đánh dấu outbox.
