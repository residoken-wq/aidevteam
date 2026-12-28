# Đánh giá Release Candidate 0.14.0 (Production 27/12/2026)

> **Kết luận:** **`CHỜ OWNER`**
>
> Tài liệu này tổng hợp bằng chứng kỹ thuật và vận hành cho bản **0.14.0** (nối tiếp `0.13.0`, thay thế `0.13.1` chưa từng deploy) theo khung [`docs/operations/RC_EVALUATION.md`](../operations/RC_EVALUATION.md). Tài liệu chỉ phản ánh dữ liệu có nguồn trong repo; hạng mục chưa có bằng chứng giữ nguyên `UNVERIFIED`. **Tài liệu này không phải approval và không thay thế quyết định của Owner (`228839459`).**

---

## 1. Thông tin định danh bản 0.14.0

| Trường | Giá trị | Nguồn |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | [`docs/releases/0.14.0/RELEASE_MANIFEST.md`](../releases/0.14.0/RELEASE_MANIFEST.md) §1 |
| Phiên bản | `0.14.0` (thay thế `0.13.1`, PR #407 chưa từng deploy) | `0.14.0/RELEASE_MANIFEST.md` §1; [`docs/releases/0.13.1/RELEASE_MANIFEST.md`](../releases/0.13.1/RELEASE_MANIFEST.md) |
| Repo | `residoken-wq/aidevteam` | `0.14.0/RELEASE_MANIFEST.md` §1 |
| `target_sha` | `81e395edc7958abd17807af34528edb9db25519b` | `0.14.0/RELEASE_MANIFEST.md` §1 |
| Image `api` | `ghcr.io/residoken-wq/aidevteam-api@sha256:6ee808f624d06de46943382c170579b9119f1266d8e0e0c4bbcc1b4849a450d9` | `0.14.0/RELEASE_MANIFEST.md` §1 |
| Image `web` | `ghcr.io/residoken-wq/aidevteam-web@sha256:7848389bf4d5c914383439bf1bcba90585067300c44816d88fc171cd2a30e594` | `0.14.0/RELEASE_MANIFEST.md` §1 |
| `pipeline_run_id` | `52055188620` (`ci`) · `52055188305` (`build-image`) | `0.14.0/RELEASE_MANIFEST.md` §1, §4 |
| `release_manifest_digest` | `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007` (PR #421, head `4dd404465ab7e766e64d4f4aa9a7d41c5cbb25d9`) | [`docs/releases/0.14.0/POST_RELEASE_REPORT.md`](../releases/0.14.0/POST_RELEASE_REPORT.md) §1 |
| Bản trước (để rollback) | `0.13.0` (`7611f45f93065c1d3666d4061e607499eef4e6a4`) | `0.14.0/RELEASE_MANIFEST.md` §1; [`docs/releases/0.13/RELEASE_MANIFEST.md`](../releases/0.13/RELEASE_MANIFEST.md) §1 |
| Policy áp dụng | Release Policy `v1.0.3` (`policy_loaded version=1.0.3`) | `0.14.0/RELEASE_MANIFEST.md` §1; `0.14.0/POST_RELEASE_REPORT.md` §3 |
| Migration | Không có (schema giữ ở `0061_provider_usage_mode_google` từ `0.13.0`) | `0.14.0/RELEASE_MANIFEST.md` §5; `0.14.0/POST_RELEASE_REPORT.md` §5 |
| Thời điểm deploy production | Khung `17:00` ngày `27/12/2026`, deploy lúc `2026-12-27T10:04:16Z` (`17:04` giờ VN) | `0.14.0/POST_RELEASE_REPORT.md` §1 |
| Người duyệt (GitHub ID) | `228839459` (Owner) | [`docs/releases/0.14.0/APPROVAL_RECORD.md`](../releases/0.14.0/APPROVAL_RECORD.md) §2 |

### Phạm vi thay đổi chính từ `0.13.0` (`7611f45`) sang `0.14.0` (`81e395e`)

- **Nội dung `0.13.1` gộp vào `0.14.0`:** Mount thư mục KEK vào `api` và `worker` trong `deploy/compose.yaml` (`#401` `OPS-18`), đổi `usageMode` trên UI với step-up passkey (`#402` `GEM-5`), cập nhật script release kiểm tra `GEMINI_CODING_ENABLED` (`#405` `OPS-19`).
- **Model theo provider (`#408` `GEM-6`):** `GET /agent-models` trả thêm `byProvider`; `GEMINI_CODING_ENABLED` giữ tắt nên chỉ hiển thị model Anthropic.
- **Đồng bộ đồng hồ DB thay đồng hồ Node (`#411`, `#413`, `#415`, `#417`):** Chuyển 11 điểm (circuit breaker, hạn runner credential, support embed, retention, release eligibility/gate/train/hotfix, hiển thị) sang dùng `now()` của PostgreSQL.
- **Chặn body không phải JSON (`#418` `F05-JSON-ONLY`):** Từ chối body không phải `application/json` trên `POST/PUT/PATCH/DELETE` bằng HTTP `415` (giữ allowlist tường minh `POST /auth/active-org`).

---

## 2. Bảng đánh giá theo 7 tiêu chí (`RC_EVALUATION.md`)

| # | Tiêu chí | Bằng chứng đối chiếu trong repo | Kết quả |
|---|---|---|---|
| 1 | **CI xanh trên đúng SHA** | - Workflow `ci` (run `52055188620`) và `build-image` (`build (api)`, `build (web)`, run `52055188305`) trên `target_sha` `81e395edc7958abd17807af34528edb9db25519b` đều `completed / success` (đối chiếu GitHub API ngày 28/12/2026 trong `0.14.0/RELEASE_MANIFEST.md` §4, `0.14.0/POST_RELEASE_REPORT.md` §1, `0.14.0/APPROVAL_RECORD.md` §1).<br>- Ruleset `main-protection` đã bật trên `main` (`KI-001` PR #320).<br>- Output riêng của `pnpm release:dossier`, `pnpm ruleset:evidence`, `pnpm audit --audit-level high`, `gitleaks` trên `81e395e` không lưu kèm trong hồ sơ `0.14.0`. | **PASS** (CI & build-image trên `81e395e`)<br>`UNVERIFIED` (output dossier / ruleset / audit riêng) |
| 2 | **E2E** | - Hồ sơ `0.14.0` chỉ ghi nhận run `ci` (`52055188620`) và `build-image` (`52055188305`), không có `run_id` hay log chạy riêng của job `e2e` hoặc `tests/e2e/run-local.sh` trên `81e395e`. | `UNVERIFIED` |
| 3 | **Smoke staging** *(và hậu kiểm production / UAT)* | - **Staging:** Không có log chạy `deploy/smoke.sh` trên staging hay `bash tests/deploy/test_smoke.sh` trong hồ sơ `0.14.0`.<br>- **Production:** `smoke_result: PASS` (public smoke bị bỏ qua theo `KI-009`); D1–D5 OK (`api`/`notifier`/`web`/`worker` chạy, image `0.14.0`, `policy_loaded version=1.0.3`, health `200`, gateway CSKH `404`, `worker-api` `401`, schema `0061`, 3 worker từ xa heartbeat lại).<br>- **Sau bước D (bật KEK `db:` secret store):** Mount `/run/secrets/kek/aidev-kek-v1` OK, log khởi động có `policy_loaded version=1.0.3` và route `PUT/DELETE …/secret`, không có lỗi KEK; `curl /health/ready` sau bước D chưa dán kết quả.<br>- **UAT (bước E):** Owner (`228839459`) comment `/approve-uat` lúc `2026-12-27T10:04:29Z` (trước bước D–E) và xác nhận trong phiên 28/12/2026 là UAT đạt sau bước D–E (đã đặt key `anthropic` trên `/provider-accounts`, UI chỉ hiện hint đã che); checklist UAT chi tiết chưa có. | Staging: `UNVERIFIED`<br>Production smoke: **PASS** *(bỏ qua public smoke)*<br>`curl /health/ready` sau bước D & checklist UAT chi tiết: `UNVERIFIED` |
| 4 | **Known issues mức Cao còn mở** | - Đối chiếu [`docs/reports/KNOWN_ISSUES.md`](KNOWN_ISSUES.md): còn **2** mục mức **Cao** đang mở là `KI-010` (backup ngoài VPS `age` + Google Drive chưa cài đặt/diễn tập) và `KI-014` (điều khoản `agy` headless/tự động hoá `UNVERIFIED`, điều khoản Gemini `GEM-0` đang kiểm tra với `GEMINI_CODING_ENABLED` tắt, rủi ro PAT `read:packages` và 2FA Owner chưa xác minh qua API).<br>- `KI-001` (Cao) đã đóng ở PR #320; `KI-017` đã hạ xuống Thấp (`D-2026-12-21-08`, sửa `FIX-FLAKY-1` #411). | **Còn 2 KI mức Cao mở** (`KI-010`, `KI-014`) |
| 5 | **Kết quả go/no-go evaluator** | - Gate lúc deploy (`P6-08`) chạy ở chế độ `manual`; `RELEASE_APPROVAL_VERIFY_ENABLED` và `admin release gate` tự động vẫn tắt (`0.14.0/POST_RELEASE_REPORT.md` §4, `KI-007`).<br>- Bước 1 (`release-prepare.sh` A1–A9) đã đăng ký manifest đúng digest `sha256:d8685cf33a81b4bb484b780a9fc055ebb2117ab453cf492269b2757bc73e7007`.<br>- Comment trên PR #421 của Owner (`228839459`): `/approve-production` (`2026-12-27T10:01:09Z`) và `/approve-uat` (`2026-12-27T10:04:29Z`) đều `RECORDED`, digest khớp head `4dd4044`, trong TTL 120 phút.<br>- Không có log chạy `evaluateGoNoGo`, `admin release eligibility`, hay `admin release gate`; `0.14.0/APPROVAL_RECORD.md` và `0.14.0/POST_RELEASE_REPORT.md` vẫn ở trạng thái `DRAFT — CHỜ OWNER XÁC NHẬN` (`recorded_at` và người vận hành ghi `UNVERIFIED`). | `UNVERIFIED` *(gate chạy `manual`; chưa chạy evaluator tự động)* |
| 6 | **Rollback plan đã thử** | - `manifest.json` và `0.14.0/RELEASE_MANIFEST.md` §7 có `rollback_plan` đầy đủ (backup DB trước deploy, tự quay về `release.prev.env` nếu health check fail, rollback chủ động về `0.13.0` `7611f45f93065c1d3666d4061e607499eef4e6a4`, không chạy `migrate down` trên production).<br>- Backup trước deploy đã thực hiện: `aidevteam-20261227T100340Z.dump`, sha256 `0d08578d9225a16c00996f9e47fbb6890b7043f37b9768cd2956c20dc59df7e9` (`0.14.0/POST_RELEASE_REPORT.md` §5).<br>- Không có bằng chứng chạy thử rollback thực tế cho `0.14.0`, không có log `tests/deploy/test_deploy.sh`, `tests/deploy/test_release.sh`, `tests/backup/test_backup_restore.sh` trên `81e395e`; bản sao backup ngoài VPS chưa có (`KI-010`). | Kế hoạch & backup trước deploy: **Có**<br>Diễn tập rollback / restore trên `0.14.0`: `UNVERIFIED` |
| 7 | **Monitoring sẵn sàng** | - Hồ sơ `0.14.0` không có bằng chứng chạy `collect-evidence.sh`, `test_collect_evidence.sh`, `pnpm release:postmortem` hay đối chiếu checklist `POST_RELEASE_MONITORING.md` (`T+0`, `T+1h`, `T+24h`, `T+7 ngày`).<br>- `notifier` email vẫn ở chế độ tắt (`KI-018`); 2/4 ngưỡng `RUN_ALERT_*` và ngân sách hiệu năng chưa cấu hình (`KI-019`). | `UNVERIFIED` |

### Bằng chứng kiểm thử bảo mật liên quan đến phạm vi `0.14.0`

- Theo [`docs/reports/ABUSE_TEST_REPORT.md`](ABUSE_TEST_REPORT.md) (mục `P10-01D`):
  - `abuse-provider-secrets.test.ts`: **11/11 PASS**, `0` `it.fails` (bao gồm sửa lỗi `F-05` qua `F05-JSON-ONLY` PR #418, từ chối body non-JSON trên route ghi với `415` và giữ allowlist `POST /auth/active-org`).
  - `json-content-type.test.ts`: **5/5 PASS**.
  - Đã thực hiện kiểm tra ngược (8 mutation checks) cho các chốt bảo mật `provider-accounts` và step-up passkey, tất cả đều `FAIL` khi gỡ chốt và đã khôi phục.

---

## 3. Rủi ro còn mở (Known Issues liên quan)

Nguồn: [`docs/reports/KNOWN_ISSUES.md`](KNOWN_ISSUES.md) và [`docs/reports/LESSONS_LEARNED.md`](LESSONS_LEARNED.md). *(Mọi mức ảnh hưởng ghi `ĐỀ XUẤT` là theo `KNOWN_ISSUES.md`, trừ các mục Owner đã duyệt.)*

| Mức độ | ID | Tóm tắt rủi ro còn mở | Workaround / Ghi chú hiện tại |
|---|---|---|---|
| **Cao** *(Owner duyệt)* | `KI-010` | Backup ngoài VPS (`age` + Google Drive) chưa cài đặt/diễn tập; dựng VPS mới và giải mã `.dump.age` vẫn `UNVERIFIED`. | Cron backup cục bộ trên VPS giữ 14 bản; có backup trước deploy `0.14.0` (`aidevteam-20261227T100340Z.dump`). |
| **Cao** *(Owner duyệt)* | `KI-014` | Điều khoản `agy` headless/tự động hoá `UNVERIFIED`; điều khoản Gemini (`GEM-0`) đang kiểm tra; rủi ro PAT `read:packages` và 2FA Owner chưa xác minh qua API. | Không đưa `agy` lên server; giữ `GEMINI_CODING_ENABLED` tắt; tách PAT riêng cho production và runner. |
| `ĐỀ XUẤT: Trung bình` | `KI-006` | Deploy tay bằng `release.sh --manual-approval` không dùng `release_trains` trong DB nên không tự chặn ngoại lệ số lô/khung. | Policy `1.0.3` (`09:00`/`17:00`, dung sai sớm 15 phút) đã có hiệu lực; kiểm tra thủ công khi lập hồ sơ. |
| `ĐỀ XUẤT: Trung bình` | `KI-007` | `RELEASE_APPROVAL_VERIFY_ENABLED` và `admin release gate` vẫn tắt (`manual`); `APPROVAL_RECORD.md` từ `0.5` đến `0.14.0` vẫn ở trạng thái `DRAFT`. | Đăng ký `manifest.json` vào `release_manifests` ở bước A8 trước khi duyệt; đối chiếu GitHub API trước bước 3. |
| `ĐỀ XUẤT: Trung bình` | `KI-011` | Phiên bản PostgreSQL production chưa ghi vào `ENVIRONMENT_INVENTORY.md`; chưa tách role DB migrate vs ứng dụng; chưa kiểm chứng cron backup tự động trên VPS. | Duy trì backup trước/sau migrate; RPO 24h / RTO 4h đã chốt (`D-2026-12-21-07`). |
| `ĐỀ XUẤT: Trung bình` | `KI-012` | Cài đặt Docker rootless theo org, gVisor + `--network none` relay và `CODING_RUNNER_*` / `SDK_AGENT_ENABLED` vẫn tắt và `UNVERIFIED` trên VPS runner thật. | Chạy `remote_coding` nấc 1–2 (3 worker heartbeat lại sau deploy `0.14.0`); giữ tắt các cờ runner nâng cao. |
| `ĐỀ XUẤT: Trung bình` | `KI-015` | Repo `public`; cấu hình secret scanning/push protection + fork PR approval còn `UNVERIFIED` qua API. | `gitleaks` chạy trong CI; workflow dùng `pull_request`; cấm đưa secret và dữ liệu thật vào repo. |
| `ĐỀ XUẤT: Trung bình` | `KI-018` | `notifier` email/SMTP trên VPS chưa cấu hình (`notifier idle`); `SUPPORT_GATEWAY_ENABLED` vẫn tắt (`404` ở `0.14.0`). | Fail closed khi chưa cấu hình SMTP và HMAC secret production. |
| `ĐỀ XUẤT: Trung bình` | `KI-019` | Còn 2/4 ngưỡng `RUN_ALERT_*` (`RUN_ALERT_QUEUE_WAIT_P95_MS`, `RUN_ALERT_RUNNING_UNCONFIRMED`), ngân sách `P8-03B` và ngân sách hiệu năng chưa cấu hình. | Hệ thống fail closed (`not_configured` / tắt mặc định). |
| `ĐỀ XUẤT: Trung bình` | `KI-024` | 33 ca UAT `0.9.0` chưa chạy trên production (29/33 ca đã có test tự động trên CI). | Theo dõi lỗi phát sinh; test tự động không thay chữ ký UAT. |
| **Thấp** *(Owner duyệt)* | `KI-017` | Theo dõi thời gian chạy test migration và E2E (`FIX-FLAKY-1` PR #411 đã lên `0.14.0`). | Theo dõi qua `FLAKY_TESTS.md`. |
| `ĐỀ XUẤT: Thấp` | `KI-009` | VPS không tự gọi được domain công khai (hairpin NAT timeout). | Dùng `--skip-public-smoke` trên VPS và kiểm tra domain từ máy ngoài VPS. |
| `ĐỀ XUẤT: Thấp` | `KI-013` | Khả năng image cũ (`0.13.0`) chạy trên schema `0061` mới chỉ kiểm tĩnh (`OPS-17`), chưa chạy thử Docker thật. | Migration `0.14.0` không đổi schema (giữ `0061`); không chạy `migrate down`. |
| `ĐỀ XUẤT: Thấp` | `KI-023` | Hồ sơ sau release `0.5`–`0.14.0` còn `DRAFT`; riêng `0.14.0` thiếu checklist UAT chi tiết và `curl /health/ready` sau bước D. | Chờ Owner rà soát và xác nhận các bản ghi `DRAFT`. |
| `ĐỀ XUẤT: Thấp` | `KI-029` | Lệnh `docker compose … --env-file /opt/aidevteam/release.env` trong `KEK_ROTATION.md` và §6.4 chưa ghi `sudo`, trong khi `release.env` chỉ `root` đọc được. | Operator thêm `sudo` khi chạy trên VPS; cập nhật tài liệu ở PR vận hành sau. |

---

## 4. Khuyến nghị cho release sau

1. **Cập nhật tài liệu vận hành KEK (`KI-029`):** Bổ sung `sudo` vào các lệnh `docker compose --env-file /opt/aidevteam/release.env` trong `docs/operations/KEK_ROTATION.md` và mẫu mục §6.4 của hồ sơ release (`0.14.0/POST_RELEASE_REPORT.md` §6, `LESSONS_LEARNED.md` §1.16).
2. **Chuẩn hoá thứ tự `/approve-uat` và hậu kiểm sau cấu hình:** Chỉ gửi `/approve-uat` sau khi hoàn tất cả các bước hậu kiểm cấu hình sau deploy (như bước D–E), đồng thời lưu và dán kết quả `curl /health/ready` sau khi recreate container cùng checklist UAT chi tiết (`LESSONS_LEARNED.md` §1.16).
3. **Hoàn tất hồ sơ `0.14.0` và kiểm tra backup:** Chờ Owner xác nhận `0.14.0/POST_RELEASE_REPORT.md` và `0.14.0/APPROVAL_RECORD.md` (hiện đang `DRAFT`), bổ sung `curl /health/ready` sau bước D, kiểm tra tình trạng file backup `aidevteam-20261227T100340Z.dump` trên VPS và ưu tiên triển khai backup ngoài VPS (`KI-010`).
4. **Giảm phụ thuộc thao tác tay và thu hẹp `UNVERIFIED`:** Lập kế hoạch bật `RELEASE_APPROVAL_VERIFY_ENABLED` / `admin release gate` (`KI-007`), cấu hình `notifier` email (`KI-018`) và 2 ngưỡng `RUN_ALERT_*` còn lại (`KI-019`); lưu kèm bằng chứng `e2e`, `release:dossier`, `ruleset:evidence` và kiểm thử rollback/restore trong hồ sơ RC các bản sau.
5. **Phạm vi bản kế tiếp:** Gom các PR đã merge sau `81e395e` (`#422`, `#423`, `#425`, `#427`, `#428` và các PR sau) vào đợt release tiếp theo (`0.14.0/POST_RELEASE_REPORT.md` §6).

---

## 5. Kết luận & Mục Owner cần kiểm tra

- **Trạng thái đánh giá:** **`CHỜ OWNER`** *(Không ghi quyết định go/no-go thay Owner; theo `docs/operations/RC_EVALUATION.md` §3, chỉ **Owner** (`228839459`) quyết định và xác nhận).*
- [ ] Xác nhận `0.14.0/APPROVAL_RECORD.md`, `0.14.0/POST_RELEASE_REPORT.md` và các mục còn `UNVERIFIED` (`curl /health/ready` sau bước D, checklist UAT chi tiết, `recorded_at` / người vận hành ghi).
- [ ] Xác nhận tình trạng file backup `aidevteam-20261227T100340Z.dump` trên VPS và lộ trình xử lý 2 Known Issues mức Cao còn mở (`KI-010`, `KI-014`).
