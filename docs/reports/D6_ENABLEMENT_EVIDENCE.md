# Bằng chứng bật D-6 theo nấc (D6-6c)

> Theo `docs/operations/D6_ENABLEMENT.md` mục 6. Không ghi secret, hash token, IP của VPS runner, domain Control Center hay tên repo sản phẩm (repo public, R-28, D-2026-12-12-16). Domain ghi là `<domain>`.
> Mọi lệnh trên VPS do Owner (operator) chạy tay; Claude chỉ soạn lệnh và đối chiếu output Owner dán vào phiên. Claude không truy cập VPS.

## Nấc 0 → cài đặt VPS runner (14/12/2026)

VPS runner: Ubuntu (phiên bản `CHƯA CẤU HÌNH`), hostname nội bộ không ghi. Làm theo `docs/operations/RUNNER_ISOLATION.md` §3 (thứ tự sau PR #236).

| Bước | Kết quả | Nguồn |
|---|---|---|
| 1. gVisor `runsc`, `git`, `acl` | Cài từ apt repo gVisor | Owner dán output |
| 2. `daemon.json`: `userns-remap: default` + runtime `runsc` | `docker info`: `Runtimes: io.containerd.runc.v2 runc runsc`, security options có `userns`; `/etc/subuid`: `dockremap:100000:65536` | Owner dán output |
| 3. Firewall container (`deploy/runner-firewall.sh`) | `UNVERIFIED` (chưa thấy output dry-run/apply) | — |
| 4. `docker login ghcr.io` bằng PAT `read:packages` riêng (D-2026-12-12-17) | `Login Succeeded` (Owner xác nhận) | Owner |
| 5. `install-remote-worker.sh` với image api 0.6.0 `sha256:1326968b…5e06` | `Installed (service NOT started)`; user `aidevrunner` (nhóm `docker`); `/etc/aidevteam-runner` `750 root:aidevrunner`; env `640 root:aidevrunner`; `current → releases/1326968bc5ef`; service `disabled`/`inactive` | Owner dán output |
| 6. Firewall egress host (`host-egress-firewall.sh`) | Allowlist 134 dòng `tcp 443` (1 Control Center + dải IPv4 `git` của GitHub meta); resolver `127.0.0.53` nên không có dòng DNS. `aidevrunner` → `https://<domain>/api/health/live` = `200`; → `https://example.com` = `000` (bị từ chối sau 31 ms) | Owner dán output |
| 7. `netfilter-persistent save` | `UNVERIFIED` (chưa xác nhận) | — |
| 8. Token, `remote-worker.env`, preflight | Token tạo bằng `openssl rand` trên VPS, không hiển thị; `WORKER_LABEL=soc-1`, publish/sandbox `false`, `CODING_TEST_NETWORK=none`, `CODING_TEST_USERNS_UID_BASE` để trống (điền `100000` khi bật nấc 3). `preflight.sh --control-center-url https://<domain>/api`: **17 passed, 0 failed, 1 warning** (`--test-image` chưa truyền), `PREFLIGHT PASS` | Owner dán output |

Ghi chú: lần preflight đầu FAIL vì `CODING_TEST_USERNS_UID_BASE` đã điền khi sandbox còn tắt (Claude hướng dẫn sai); để trống thì PASS.

## Nấc 1 — Worker API (14/12/2026, D-2026-12-14-02)

- Người duyệt: Owner `residoken-wq` (GitHub user ID `228839459`), duyệt trong phiên. Người bật: Owner (operator).
- Production (`/etc/aidevteam/app.env`, đã sao lưu trước khi sửa): `WORKER_API_ENABLED=true`, `WORKER_API_TOKEN_SHA256` đúng định dạng 64 hex (`HASH_OK`). Không bật `WORKER_API_CODING_ENABLED`, `WORKER_API_PUBLISH_ENABLED`. Tạo lại container `api` (image 0.6.0 giữ nguyên).
- Kiểm trên production:
  - `GET http://127.0.0.1:3001/health/live` → `200`;
  - `POST http://127.0.0.1:3001/worker-api/v1/instances` không token → `401` (trước khi bật: `404`).
- VPS runner: `systemctl enable --now aidevteam-remote-worker`. Log:
  - `Worker instance registered: e61ee736-7f5b-4b47-8ca2-52765c28029d (remote:soc-1)`
  - `remote worker started: instance=e61ee736-… label=soc-1 concurrency=1 publish=false tests=off`
  - không có `worker_api_401_…`.
- Heartbeat (`SELECT label, last_heartbeat_at, stopped_at FROM worker_instances WHERE label LIKE 'remote:%'`, chạy hai lần):
  - `remote:soc-1 | 2026-12-14 09:42:24.976553+00 | (null)`
  - `remote:soc-1 | 2026-12-14 09:43:04.97401+00 | (null)`
- Chưa có worker `remote_coding`, chưa có run nào. Audit `worker_api.*`, chi phí: chưa phát sinh (không có run).
- Đường lui: `systemctl stop aidevteam-remote-worker` trên VPS runner; khôi phục `app.env` từ bản sao lưu và tạo lại container `api`. **Chưa thử.**

## Còn mở trước nấc 2 và nấc 3

- Bước 3 (firewall container) và bước 7 (lưu luật qua reboot): cần output để xác nhận.
- Nấc 2 cần Owner duyệt riêng, cần `CLAUDE_MANAGER_ENABLED=true` và GitHub App trên production (`D6_ENABLEMENT.md` nấc 2).
- Nấc 3 cần bước 3 xong, `CODING_TEST_USERNS_UID_BASE=100000`, `preflight.sh --test-image …` PASS.
- Đường proxy `/api/worker-api/**` qua domain công khai với bearer token: worker đã đăng ký và heartbeat qua `https://<domain>/api`, tức là đường này hoạt động cho claim/heartbeat. Các endpoint có body lớn (`propose-patch`) chưa kiểm (`UNVERIFIED`).
