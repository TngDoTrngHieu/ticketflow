# TicketFlow

TicketFlow là hệ thống giữ và mua vé đồng thời. Workspace gồm NestJS API, NestJS worker và React + Vite. Worker hiện khởi tạo application context rồi thoát vì chưa có job. Xem [kế hoạch dự án](TICKETFLOW_PROJECT_PLAN.md) để theo dõi các mốc triển khai.

## Chạy local

Cần Node.js 24.18.0 và pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Mở [React](http://localhost:5173) và kiểm tra [API liveness](http://127.0.0.1:3000/health/live). Vite proxy liveness sang API, mặc định dùng cổng 3000. Có thể copy `.env.example` thành `.env` rồi đổi `API_PORT` khi cần. Khởi động lại dev sau khi đổi env.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm --filter @ticketflow/worker start
```

`pnpm test` build API và worker. Các test kiểm tra HTTP liveness, env validation và worker bootstrap. Xem [ADR modular monolith](docs/adr/0001-modular-monolith.md).

## Chạy Docker Compose

Cần Docker Desktop hoặc Docker Engine với Docker Compose v2 và Linux containers. Sao chép `.env.example` thành `.env` nếu chưa có. Các giá trị mật khẩu trong mẫu chỉ dành cho local. Compose đọc `API_PORT` và `WEB_PORT` để ánh xạ cổng trên host. API luôn nghe trên cổng 3000 trong container. Dừng `pnpm dev` trước khi dùng cùng các cổng.

```sh
docker compose config --quiet
docker compose build api web migrate
docker compose up -d --wait api web postgres redis rabbitmq
docker compose run --rm --no-deps worker
docker compose ps -a
curl http://127.0.0.1:3000/health/live
curl http://127.0.0.1:5173/health/live
curl http://127.0.0.1:5173/health/ready
```

Trên PowerShell, dùng `curl.exe`. Mở [React](http://127.0.0.1:5173). Liveness kiểm tra tiến trình NestJS. Readiness trả HTTP 200 khi PostgreSQL truy vấn được và HTTP 503 khi DB mất kết nối hoặc chưa cấu hình. Worker chạy một lần và thoát mã 0.

Compose đợi PostgreSQL sẵn sàng, chạy `migrate` một lần rồi mới khởi động API. Migration Prisma đầu tiên ghi nhận baseline, các bảng nghiệp vụ sẽ được thêm theo roadmap. Khi đổi tài khoản, mật khẩu hoặc tên PostgreSQL, cập nhật cả `DATABASE_URL` (mã hóa ký tự đặc biệt trong URL). Host `postgres` chỉ dùng bên trong Compose. Khi chạy bên ngoài Compose với DB khác, đặt `DATABASE_URL` trỏ tới host mà API truy cập được. Chỉ API và web mở cổng trên loopback.

Chạy `pnpm test:integration` khi Docker Engine đang hoạt động để kiểm tra Prisma trên DB sạch và các trạng thái HTTP khi DB dừng. Workflow pull request chạy frozen install, lint, typecheck, unit test, build và integration test.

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

## Làm việc với Codex

Xem [cách nạp kỹ năng và MCP theo project](docs/codex-setup.md).
