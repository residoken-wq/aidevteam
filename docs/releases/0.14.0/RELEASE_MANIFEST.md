# Release 0.14.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.14.0` | — |
| Thời điểm production dự kiến | Khung `17:00` ngày 27/12/2026, lô đầu tiên trong ngày (0.13.1 **không** deploy ở khung 09:00). Policy 1.0.3: không sớm hơn mốc quá 15 phút | Owner yêu cầu 27/12/2026 (trong phiên): dời các update mới vào bản deploy 17:00. **Thay thế 0.13.1** (#407, chưa từng deploy) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `81e395edc7958abd17807af34528edb9db25519b` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:6ee808f624d06de46943382c170579b9119f1266d8e0e0c4bbcc1b4849a450d9` | build-image run 52055188305 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:7848389bf4d5c914383439bf1bcba90585067300c44816d88fc171cd2a30e594` | build-image run 52055188305 |
| `pipeline_run_id` | `52055188620` (ci) · `52055188305` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `7611f45f93065c1d3666d4061e607499eef4e6a4` (`7611f45`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `7611f45`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Nội dung 0.13.1 (chưa deploy)**: mount thư mục KEK (#401 OPS-18) | `deploy/compose.yaml`: `${PROVIDER_SECRET_KEK_HOST_DIR:-/dev/null}:/run/secrets/kek:ro` cho `api` và `worker`; `host.env.example` thêm biến | Mount có hiệu lực ngay nếu `host.env` đã có `PROVIDER_SECRET_KEK_HOST_DIR`. `db:` secret store **vẫn tắt** tới bước D sau deploy |
| **Nội dung 0.13.1**: đổi `usageMode` trên UI (#402 GEM-5) | Chỉ `org_admin`; `PUT /provider-accounts/:id/usage-mode` bắt buộc step-up passkey; audit `provider.usage_mode_set` | Bật ngay; cần passkey |
| **Nội dung 0.13.1**: script release (#405 OPS-19) | `release.sh`, `release-prepare.sh` nhận diện `GEMINI_CODING_ENABLED` | A2 tự cài |
| **Model theo provider** (#408 GEM-6) | `GET /agent-models` trả thêm `byProvider`; entry `google` chỉ có khi `GEMINI_CODING_ENABLED`; form agent lọc model theo provider account | Bật ngay; Gemini vẫn tắt nên chỉ thấy model Anthropic |
| **Đồng hồ DB thay đồng hồ Node** (#411, #413, #415, #417) | Circuit breaker; hạn runner credential; token embed CSKH; dọn nonce; retention run events/CSKH; approval queue, budget, usage analytics, release calendar, `consent_at`; eligibility / deploy gate / release train / hotfix lấy `now()` của PostgreSQL | Bật ngay. Thay đổi hành vi nhỏ ở biên ngày/tháng và biên TTL (lệch cỡ ms giữa Node và DB trên cùng VPS) |
| **Chặn body không phải JSON** (#418 F05-JSON-ONLY) | `POST/PUT/PATCH/DELETE` có body mà `Content-Type` khác `application/json` → **415**; ngoại lệ duy nhất `POST /auth/active-org` (form chọn org) | Bật ngay. Client ngoài gửi form/`text/plain` lên API sẽ bị 415; client trong repo đều gửi JSON |
| Test, tài liệu, backlog (#398–#400, #403, #404, #406, #407, #409, #410, #412, #414, #416, #419, #420) | Abuse test P10-01D, audit đồng hồ, hồ sơ 0.13.0/0.13.1, backlog | Không ảnh hưởng runtime |

## 3. PR merge từ `7611f45` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #398 | 2026-12-26 | docs(governance,backlog): record Owner decisions D-2026-12-26-01..04; add GEM-5 [DEC-1226] |
| #399 | 2026-12-26 | docs(release): 0.13.0 dossier for the 09:00 train on 2026-12-26 [REL-0130] |
| #400 | 2026-12-26 | docs(release): 0.13.0 post-release report and approval record [REL-0130] |
| #401 | 2026-12-26 | fix(deploy): mount KEK directory into api and worker for db: provider secrets [OPS-18] |
| #402 | 2026-12-26 | feat(api,web): org_admin switches provider account usageMode with passkey step-up [GEM-5] |
| #403 | 2026-12-26 | docs(claude-md,governance): add provider and passkey admin commands; record D-2026-12-26-05..08 [DOC-1226] |
| #404 | 2026-12-26 | docs(operations): GEM-4 E2E checklist and Gate G2 readiness after 0.13.1 [DOC-G2] |
| #405 | 2026-12-26 | fix(deploy,docs): check GEMINI_CODING_ENABLED in release scripts; force-recreate in KEK runbook [OPS-19] |
| #406 | 2026-12-26 | docs(backlog): GEM-5 merged; add OPS-18, OPS-19 |
| #407 | 2026-12-26 | docs(release): 0.13.1 dossier for the 09:00 train on 2026-12-27 [REL-0131] |
| #408 | 2026-12-26 | feat: agent models by provider, filter agent form by provider account [GEM-6] |
| #409 | 2026-12-26 | docs(backlog): GEM-6, SEC-3, GEM-3 merged |
| #410 | 2026-12-26 | test(api): abuse tests for provider account secrets and usage-mode [P10-01D] |
| #411 | 2026-12-26 | fix(api): evaluate circuit breaker against DB clock [FIX-FLAKY-1] |
| #412 | 2026-12-26 | test(api): DB vs Node clock skew audit and reproductions [AUDIT-CLOCK-1] |
| #413 | 2026-12-26 | fix(clock): evaluate credential, support embed and retention clocks in PostgreSQL [FIX-CLOCK-2] |
| #414 | 2026-12-26 | docs(backlog): clock-skew fixes and P10-01D merged |
| #415 | 2026-12-26 | fix(clock): sync display and ticket consent clocks with PostgreSQL now() [FIX-CLOCK-3] |
| #416 | 2026-12-26 | docs(backlog): FIX-CLOCK-3 merged |
| #417 | 2026-12-27 | fix(clock): sync release eligibility, gate, train, and hotfix clocks with PostgreSQL now() [FIX-CLOCK-7] |
| #418 | 2026-12-27 | fix(api): reject non-JSON bodies on write routes with 415 [F05-JSON-ONLY] |
| #419 | 2026-12-27 | docs(backlog): FIX-CLOCK-7 merged, F05-JSON-ONLY PR open |
| #420 | 2026-12-27 | docs(backlog): F05-JSON-ONLY merged |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 52055188620 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 52055188305 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| (không có) | — | — |

Schema giữ ở `0061_provider_usage_mode_google`. A6 phải báo current = expected = `0061`.

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `17:00` ngày 27/12/2026, lô đầu tiên trong ngày (khung 09:00 không deploy). Không có ngoại lệ.
- 0.13.1 (#407) **không deploy**; không dùng lệnh/digest của 0.13.1. Không comment `/approve-production` trên #407.
- Backup DB chạy tự động ở `[4/8]`.

### 6.1 Kiểm tra trước bước 1 (operator, chỉ đọc)

```bash
grep -c '^PROVIDER_SECRET_KEK_HOST_DIR=/etc/aidevteam/kek$' /opt/aidevteam/host.env
sudo stat -c '%u:%g %a %F' /etc/aidevteam/kek /etc/aidevteam/kek/aidev-kek-v1
```

- Dòng 1 phải ra `1`. Nếu ra `0`: vẫn deploy được (compose mount `/dev/null`, store tắt), nhưng bước D sẽ không bật được KEK.
- Dòng 2 phải ra `1000:1000 500 directory` và `1000:1000 400 regular file`.

### 6.2 Biến cấu hình

- **Không** phải thêm biến nào vào `app.env` để deploy.
- `GEMINI_CODING_ENABLED`, `SDK_AGENT_ENABLED` giữ **không đặt**. A5 tự phát hiện cả hai.

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.14.0/manifest.json` |
| `--manifest-sha256` | `a8cda438964e81dc19b0e17b7d0b4fe057bbbb9fcac2c8e023d852f9e0b65013` (blob trong git, LF) |
| `--release-sh-sha256` | `882d900850e1a290efaeea288079d880c72dc0b2ae82a60592634c98abb51f84` (đổi ở #405, không đổi sau đó) |
| `--manifest-digest` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.13.0) |
| `--prev-env` | `/etc/aidevteam/release-0.13.0.env` |
| `--not-before` | `"2026-12-27 16:45"` |
| `--install-changed-scripts` | **Bắt buộc**: `compose.yaml` đổi (#401) so với bản đang cài (0.13.0), A2 dừng nếu thiếu cờ này; bản cũ giữ ở `compose.yaml.before-0.14.0` |
| `--github-user-id` | `228839459` |

Script đổi từ `7611f45`: `compose.yaml`, `host.env.example` (#401), `release.sh`, `release-prepare.sh` (#405). `deploy.sh`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh` không đổi.

Lệnh đầy đủ (user thường, không `sudo`):

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/0.14.0/manifest.json --manifest-sha256 a8cda438964e81dc19b0e17b7d0b4fe057bbbb9fcac2c8e023d852f9e0b65013 --release-sh-sha256 882d900850e1a290efaeea288079d880c72dc0b2ae82a60592634c98abb51f84 --manifest-digest sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007 --expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED --prev-env /etc/aidevteam/release-0.13.0.env --not-before "2026-12-27 16:45" --github-user-id 228839459 --install-changed-scripts
```

Bước 2: Owner comment trên **PR của hồ sơ này**: `/approve-production sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007`.

Bước 3: `/opt/aidevteam/release-run.sh --version 0.14.0 --approval-ref <URL comment bước 2>`.

### 6.4 Sau deploy (operator)

1. Kiểm mount trong container (chỉ liệt kê tên file, không đọc nội dung):
   ```bash
   docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml exec api ls /run/secrets/kek
   ```
   Phải thấy `aidev-kek-v1`.
2. Bước D: thêm `PROVIDER_SECRET_KEK_DIR=/run/secrets/kek` và `PROVIDER_SECRET_KEK_CURRENT=1` vào `/etc/aidevteam/app.env`, rồi `up -d --no-deps --force-recreate api worker`.
3. Bước E: org_admin đặt key Anthropic trên `/provider-accounts` (cần passkey).
4. Smoke F-05 (tuỳ chọn): đổi org trên trang chủ vẫn chạy; đăng xuất vẫn chạy.
5. Comment `/approve-uat sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` → Approval Center thấy biên nhận.

### 6.5 Rollback

Không có migration; rollback app về 0.13.0 không ảnh hưởng schema. Nếu đã làm bước D mà rollback về 0.13.0: compose cũ không mount KEK nên `db:` store tắt lại (fail closed), key đã lưu vẫn còn trong DB.

- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 7611f45f93065c1d3666d4061e607499eef4e6a4 (api: ghcr.io/residoken-wq/aidevteam-api@sha256:c1cff0eaa7758181450b5f053866e644b2aed33acc6c1070034a05461650f48a; web: ghcr.io/residoken-wq/aidevteam-web@sha256:c4dce33b9999ac437a69be030817d9825dfb1ef201d2ec4a50f1d2c451f8f698): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007
```
