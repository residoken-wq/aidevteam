# Resilience & Chaos Tests (`tests/resilience/`)

Bộ kiểm thử khả năng chịu lỗi (P10-03) chạy bằng **tiến trình thật** (`node apps/api/dist/main.js`, `node apps/api/dist/worker-main.js`, `node packages/db/dist/admin-cli.js`) trên một cơ sở dữ liệu PostgreSQL riêng có tên kết thúc bằng `_test` (`resilience_p10_03_test`).

## Điều kiện tiên quyết

- PostgreSQL đang chạy tại `127.0.0.1:55432` (hoặc cấu hình qua `PGHOST`, `PGPORT`, `PGUSER`, hoặc `RESILIENCE_DATABASE_URL` có tên DB kết thúc `_test`).
- Các gói và API đã được build:

```bash
pnpm build:packages
pnpm --filter @aidevteam/api build
```

## Chạy bằng một lệnh

```bash
node tests/resilience/run-resilience.mjs
```

Hoặc chạy riêng một số kịch bản (ví dụ kịch bản 4 và 6):

```bash
node tests/resilience/run-resilience.mjs --only 4,6
```

## Các kịch bản được kiểm tra

1. `SIGKILL` tiến trình `main.js` khi run ở `RUNNING` → khởi động lại → `INTERRUPTED` (`interrupted`), tạo đúng 1 retry, không treo `RUNNING`.
2. Hai tiến trình `main.js` dùng chung DB dispatch đồng thời cùng task → đúng 1 `agent_runs` (cả không có key và có `Idempotency-Key`).
3. Retry sống sót qua `SIGKILL`/restart với backoff ~30s (`retry-policy`), thực thi đúng 1 lần; circuit breaker `circuit_open` giữ nguyên.
4. Race `POST /runs/:id/cancel` vs `RunQueue.complete()` qua 20 vòng đồng thời → loại trừ lẫn nhau tuyệt đối, đúng 1 audit.
5. Chạy song song CLI `admin-cli.js release train open` (4 tiến trình) và `release hotfix advance` (2 tiến trình) → 1 train, không nhảy trạng thái sai.
6. Webhook GitHub gửi đồng thời 10 lần cùng `X-GitHub-Delivery` + replay cùng body → 1 lần `202 accepted`, các lần còn lại `200 duplicate`, 1 dòng DB.
7. `pg_terminate_backend` chỉ trên kết nối DB test + làm bão hoà `pg.Pool` → API không crash, `/health/ready` trả `503` rồi tự hồi phục `200`, pool timeout trả `503` + `Retry-After: 5`.
8. Khởi động lại `worker-main.js` → thu hồi lease hết hạn (`lease_expired`) và dọn `worktree_leases`; phần dọn process con/PGID mồ côi hiện `NOT RUN` (do `AGY_REAL_EXECUTION_ALLOWED = false`, chưa spawn tiến trình con worker ngoài trong Release 0.1).

Kết quả chi tiết và giới hạn môi trường được ghi trong [docs/reports/RESILIENCE_REPORT.md](../../docs/reports/RESILIENCE_REPORT.md).
