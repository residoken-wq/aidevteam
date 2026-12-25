# Release 0.12.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.12.0` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 25/12/2026, lô đầu tiên trong ngày (policy 1.0.3: được deploy muộn hơn mốc, không sớm hơn quá 15 phút) | Owner yêu cầu 25/12/2026 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `f48d7e076a93fe1bcd3c25892acd2a26e5d7690f` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:5772dfd98a3c7e42233826ebb7b44837e9b5bd0e6e6f352862542807825c9313` | build-image run 51709187116 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:8d5b565c90ee676294aaeb57343ba16d45a08200dc2e8010695001f3b1f14dbf` | build-image run 51709187116 |
| `pipeline_run_id` | `51709187094` (ci) · `51709187116` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `ae2352ce99cf3785d034423a4377f620badfb15e` (`ae2352c`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:5b050d334753ca1ff0deed258a47bb429d7755fa2f31df6f0b21f56d78db3e18`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:5b538116b51688afc67cbd1f0b13b37df32062ee62edb6bc3dac715e9f8a3b19` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `ae2352c`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Proxy LLM cho `sdk_agent`** (#371, SDK-1) | Migration 0057; endpoint `/llm-proxy/v1/messages`; run token chỉ lưu sha256; cờ `orgs.sdk_agent_enabled` | **TẮT**: `SDK_AGENT_ENABLED` không đặt = `false`; mọi org `sdk_agent_enabled=false` |
| **Duyệt tool + run events** (#376, SDK-2a) | Migration 0058; worker API tool-approvals/events; trang duyệt tool, dòng thời gian agent; lệnh retention `run_events` | Không có run `sdk_agent` nào chạy được khi cờ tắt; trang `/tool-approvals` hiện danh sách rỗng |
| **Chuyển org + dashboard ngân sách** (#372, MO-15) | `/auth/me` trả `memberships`; `GET /budgets`; bộ chọn org (chỉ hiện khi > 1 org); trang `/budgets` chỉ đọc | Bật ngay |
| **Audit cross-org worker API** (#366, G1-T1) | Ghi `worker_api.cross_org_denied` khi runner gọi run/instance của org khác | Bật ngay |
| **CLI operator** (#375 ONB-1, #374 MO-11a) | `admin org onboard-check <org_slug> <github_user_id>` (chỉ đọc, ghi audit); harness `scripts/mo11-e2e.mjs` (chạy tay) | Chỉ khi operator chạy |
| **Runner theo org** (#369 MO-10b, #377 MO-10d) | Script `deploy/runner/`: user Linux riêng theo org, Docker rootless | **Không** cài lên VPS production; áp dụng trên VPS runner theo runbook riêng (chưa làm) |
| Tài liệu, governance, backlog, CI (#362–#365, #367, #368, #370, #373, #378) | Hồ sơ 0.11.0, quyết định G1, D-2026-12-23-05/06, test runner trong CI | Không ảnh hưởng runtime |

- **Không** có cờ tính năng mới được bật. Biến cấu hình mới `SDK_AGENT_*` (mục 6.2) giữ **không đặt**.

## 3. PR merge từ `ae2352c` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #362 | 2026-12-23 | docs(release): 0.11.0 dossier for the 09:00 train on 2026-12-23 [REL-0110] |
| #363 | 2026-12-23 | docs(release): 0.11.0 post-release report and approval record [REL-0110] |
| #364 | 2026-12-23 | docs(backlog,ops): record MO-10 merge and 0.11.0; split MO-08 pre-check [DOC-BL26] |
| #365 | 2026-12-23 | ci: run runner per-org deploy test in the ci job [MO-10c] |
| #366 | 2026-12-23 | test(api,db): close G1 multi-org test gaps; audit cross-org worker API denials [G1-T1] |
| #367 | 2026-12-23 | docs(governance): gate G1 decisions D-2026-12-23-01..03 and G1 evidence [G1-DEC] |
| #368 | 2026-12-23 | docs(governance): record gate G1 sign-off D-2026-12-23-04 [G1-SIGN] |
| #369 | 2026-12-23 | feat(deploy): isolate per-org runner with a dedicated Linux user [MO-10b] |
| #370 | 2026-12-23 | docs(governance,backlog): D-2026-12-23-05 rootless Docker per org; MO-10b, MO-10d [DOC-D1223] |
| #371 | 2026-12-24 | feat(api,db): LLM proxy, sdk_agent run tokens and per-request budget [SDK-1] |
| #372 | 2026-12-24 | feat(api,web): org switcher and read-only per-org budget dashboard [MO-15] |
| #373 | 2026-12-24 | docs(governance,backlog): D-2026-12-23-06 SDK-1 choices; SDK-1, SDK-2 [DOC-D1223] |
| #374 | 2026-12-24 | feat(scripts): MO-11 E2E operator harness and runbook [MO-11a] |
| #375 | 2026-12-25 | feat(db): read-only org onboard-check admin command [ONB-1] |
| #376 | 2026-12-25 | feat: tool approvals, run events and agent timeline [SDK-2a] |
| #377 | 2026-12-25 | feat(deploy): per-org rootless Docker on the runner VPS [MO-10d] |
| #378 | 2026-12-25 | docs(backlog): add MO-10e systemd resource limits task [MO-10e] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 51709187094 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 51709187116 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0057_sdk_agent_llm_proxy` | `workers.type` thêm `sdk_agent`; `orgs.sdk_agent_enabled` (mặc định `false`), `orgs.sdk_agent_run_budget_usd_micros` (NULL = từ chối); `provider_usage.purpose` thêm `sdk_agent` + cột `run_id` NULL; UNIQUE `(id, org_id)` trên `worker_instances`; bảng `run_llm_tokens`; trigger thu hồi token khi run rời `RUNNING` | Thêm / nới CHECK |
| `0058_run_tool_approvals_events` | `agent_runs.awaiting_approval_since` NULL; bảng `run_tool_approvals`, `run_events` (append-only, trigger chặn UPDATE/DELETE/TRUNCATE trừ job retention); trigger hết hạn approval khi run rời `RUNNING` | Thêm |

Cả 2 migration có `down`; CI chạy `up → down → up` và test riêng (`run-tool-approvals-events-migration.test.ts`, test SDK-1). CHECK mới của `workers.type` và `provider_usage.purpose` là tập cha của CHECK cũ (0046, 0028). Trên production **không** chạy `migrate down` (mục 7).

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 25/12/2026, lô đầu tiên trong ngày (deploy muộn hơn mốc được phép). Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]` trước khi migrate.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

### 6.1 Kiểm tra dữ liệu production **trước bước 1** (operator, chỉ SELECT)

Kết quả phải là `0`. Khác `0` thì **dừng release**, báo Claude/Owner, không tự sửa dữ liệu:

```sql
-- provider_usage.purpose ngoài danh sách cho phép (0057 tạo lại CHECK)
SELECT count(*) FROM provider_usage
 WHERE purpose NOT IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review');
-- workers.type ngoài danh sách cho phép (0057 tạo lại CHECK)
SELECT count(*) FROM workers WHERE type NOT IN ('mock', 'remote_coding');
```

### 6.2 Biến cấu hình `app.env`

- **Không** phải thêm biến nào. Giữ nguyên 3 biến của 0.11.0 (`GITHUB_APP_INSTALLATION_ORG`, `DEFAULT_BUDGET_ORG`, `WORKER_API_LEGACY_TOKEN_ORG`).
- **Không** đặt `SDK_AGENT_ENABLED`, `SDK_AGENT_MODEL_ALLOWLIST`, `SDK_AGENT_MAX_TOKENS_CEILING`, `SDK_AGENT_UPSTREAM_URL`. Không đặt = proxy tắt, mọi request bị từ chối (fail closed). Bật cần Owner duyệt riêng (ADR-013 §2.1).
- Lưu ý: danh sách cờ mà `release-prepare.sh` kiểm ở A5 **chưa có** `SDK_AGENT_ENABLED`, nên script không tự phát hiện nếu biến này bị đặt. Operator kiểm bằng tay: `grep -c '^SDK_AGENT_ENABLED=' /etc/aidevteam/app.env` phải là `0` (lệnh chỉ đếm, không in giá trị). Bổ sung cờ vào script là task riêng (chạm `deploy/`, Owner duyệt).

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.12/manifest.json` |
| `--manifest-sha256` | `9d63b874c21a9ea778fbe75eef91314aa125b88d5265ba2ac6f8ede3f42523b8` (blob trong git, LF) |
| `--release-sh-sha256` | `5a149ee0541f37da373e20d37aa1410428602c8adb39f8153ec99c2d4f4c2dfb` (không đổi so với 0.11.0) |
| `--manifest-digest` | `sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.11.0) |
| `--prev-env` | `/etc/aidevteam/release-0.11.0.env` |
| `--not-before` | `"2026-12-25 08:45"` |

Script deploy ở A2 (`deploy.sh`, `compose.yaml`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh`, `release.sh`) **không** đổi từ `ae2352c`; chỉ `deploy/runner/` đổi (không cài lên VPS production).

### 6.4 Sau deploy (operator)

1. Đăng nhập web: bộ chọn org chỉ hiện khi user có > 1 org; trang `/budgets` hiển thị hạn mức org hiện tại.
2. `DATABASE_URL=… pnpm --filter @aidevteam/db admin org onboard-check <org_slug> <github_user_id> --default-org <org_slug>`: kết quả tham khảo (org mặc định chỉ WARN, không chặn).
3. Kiểm proxy tắt: `curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/llm-proxy/v1/messages` → `404` (cờ tắt thì middleware proxy chuyển tiếp, không route nào khớp; `UNVERIFIED` trên production).
4. Comment `/approve-uat sha256:<digest>` → Approval Center thấy biên nhận.

### 6.5 Rollback app nhưng giữ migration

Dự kiến bản 0.11.0 chạy được trên schema 0058 vì 0057/0058 chỉ thêm bảng/cột NULL hoặc có mặc định và nới CHECK (`UNVERIFIED`: chưa chạy thử 0.11.0 trên schema 0058). Trigger mới chỉ tác động bảng `run_llm_tokens`/`run_tool_approvals` (rỗng khi cờ tắt). Không chạy `migrate down`.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về ae2352ce99cf3785d034423a4377f620badfb15e (api: ghcr.io/residoken-wq/aidevteam-api@sha256:5b050d334753ca1ff0deed258a47bb429d7755fa2f31df6f0b21f56d78db3e18; web: ghcr.io/residoken-wq/aidevteam-web@sha256:5b538116b51688afc67cbd1f0b13b37df32062ee62edb6bc3dac715e9f8a3b19): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:00dd4dd7214d43a8c8d41f344966f4e5cf29251346cda242ea9f1e9445c2570e
```
