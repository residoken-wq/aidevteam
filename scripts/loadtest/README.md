# Load Test Suite (P7-08)

Bộ script kiểm thử tải cục bộ cho các endpoint đọc chính của Control Center API (`apps/api`).

## Quy tắc an toàn

- **Chỉ chạy cục bộ** với `http://127.0.0.1` hoặc `http://localhost` và PostgreSQL có tên database kết thúc bằng `_test`.
- **Không** chạy vào VPS, staging hay domain thật — `run.mjs` và `seed-volume.mjs` từ chối mọi host/DB vi phạm.
- **Không** tạo thêm dependency ngoài (`fetch` + `performance.now()` tích hợp sẵn của Node 24).
- Token session giả được tạo tạm trong bộ nhớ (`randomBytes(32)`), chỉ lưu SHA-256 vào bảng `sessions`, không in hay ghi ra file, và bị thu hồi khi kết thúc.

## Khối lượng dữ liệu seed (`seed-volume.mjs`)

- **3 org** (`loadtest-org-1`, `loadtest-org-2`, `loadtest-org-3`)
- **20 project / org** (60 project)
- **10,000 task / org** (30,000 task; trạng thái trải đều theo state machine hợp lệ)
- **100,000 `agent_runs`** (50,000 ở `loadtest-org-1`, 25,000 ở mỗi org còn lại, trải đều 30 ngày)
- **2,000 `audit_events` / org** (6,000 tổng)
- **100 `release_manifests`, 100 `release_trains`, 200 `release_approvals`, 6 `hotfixes` / org**
- **1,000 `provider_usage` / org** trong tháng hiện tại (`Asia/Ho_Chi_Minh`)

## Cách chạy cục bộ

1. Build packages & API:
   ```bash
   pnpm build:packages
   pnpm --filter @aidevteam/api build
   ```

2. Seed dữ liệu khối lượng lớn vào PostgreSQL `_test` (cảnh báo: mặc định `DROP SCHEMA public CASCADE` rồi migrate lại DB `_test`; dùng `--no-reset` để giữ dữ liệu):
   ```powershell
   $env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
   node scripts/loadtest/seed-volume.mjs
   ```

3. Khởi động API đã build ở cổng 3001 (dùng biến môi trường giả):
   ```powershell
   $env:PORT = "3001"
   $env:DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
   $env:PUBLIC_BASE_URL = "http://127.0.0.1:3001"
   $env:GITHUB_OAUTH_CLIENT_ID = "Iv1.loadtestfake00"
   $env:GITHUB_OAUTH_CLIENT_SECRET = "<fake-oauth-client-secret-20plus-chars>"
   $env:TRUSTED_PROXY_IPS = "127.0.0.1"
   node apps/api/dist/main.js
   ```

4. Chạy benchmark (ở cửa sổ terminal khác):
   ```powershell
   $env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:55432/aidevteam_test"
   pnpm loadtest -- --base-url http://127.0.0.1:3001 --requests 200 --warmup 20 --concurrency 1,10,50 --out ../loadtest-out
   ```
   Lưu ý:
   - Truyền cờ sau `--` (`pnpm loadtest -- --requests 200`) hoặc chạy thẳng `node scripts/loadtest/run.mjs ...`.
   - Đặt `--out` ở thư mục **ngoài repo** để không commit nhầm file kết quả.
   - Độ trễ p50/p95/p99 tính trên **mọi** request đã đo, kể cả request lỗi (HTTP non-2xx, timeout). Khi có lỗi, xem cột lỗi trước khi so sánh độ trễ.

5. Chạy unit test cho script:
   ```bash
   pnpm test:scripts
   ```
