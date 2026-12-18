# Release 0.8: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 18/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.3). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API). Claude điền phạm vi, gate và rủi ro. File này không chứa giá trị secret nào.
>
> Yêu cầu của Owner ngày 18/12: "merge #254 khi CI xanh", "gửi runbook deploy version mới".
>
> **0.8 thay thế 0.7.** Release 0.7 (PR #251, digest `sha256:a210f24d…`) **chưa** deploy: không có comment `/approve-production` trên #251 và khung 14:00 đã qua. 0.8 gồm toàn bộ nội dung 0.7, cộng thêm tính năng gắn repo GitHub trên giao diện (#254). **Không** có migration. **Không** đổi cờ nào. Các cờ D-6 đang bật (nấc 1, nấc 2) giữ nguyên.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.8.0` | — |
| Thời điểm production dự kiến | **Đề xuất 19/12/2026, khung 09:00 (+07)**. Deploy được từ 08:45 | Owner chốt ở runbook A0. Policy 1.0.3: tối đa 1 lô/khung, 2 lô/ngày/project |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `7b7bdec441e681f1f61ce010728609582e5c1dff` (`main` sau PR #254) | **FROZEN 18/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0` | build-image run 50255198061 (push `main`, head `7b7bdec`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99` | build-image run 50255198061 |
| Image `notifier`, `worker` | Dùng **cùng image api** (`deploy/compose.yaml`) | Không có image riêng |
| Image runner (`aidevteam-runner`) | **Không** thuộc release này | VPS runner giữ nguyên |
| `pipeline_run_id` | `50255198134` (ci) · `50255198061` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.3"`). Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.6, `83df9e4`, api `sha256:1326968b…`, web `sha256:8162c611…` | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.3** | — |

## 2. Phạm vi: những gì thay đổi so với 0.6

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Gắn repo GitHub trên giao diện** (mới so với 0.7; `apps/api`, `apps/web`, `packages/contracts`, `packages/db`) | Tab GitHub của dự án có khối **Gắn repo** và nút **Gỡ** có xác nhận (#254). Quyền mới `project:repo_link`, **chỉ** `org_admin`. 3 endpoint mới: `GET /projects/:slug/github/linkable-repos`, `POST /projects/:slug/github/repos`, `DELETE /projects/:slug/github/repos/:owner/:name`. Audit `project.repo_linked` / `project.repo_unlinked` | Hoạt động. Người không có quyền thấy "Cần quyền quản trị tổ chức để gắn repo." |
| **Đổi hành vi CLI** `admin repo link` (#254) | Gắn repo đang thuộc **org khác** nay bị từ chối (`repo_linked_other_org`), ở cả API lẫn CLI. Trước đây CLI cho phép | Có hiệu lực khi chạy CLI bằng image 0.8 |
| **Giao diện cho người mới** (chỉ `apps/web`, như 0.7) | Menu chia 3 nhóm Làm việc / Theo dõi / Cấu hình (#240). Trang tổng quan dự án có checklist thiết lập và các tab (#246). Thẻ "Bắt đầu nhanh" 5 bước, mẫu agent, danh sách trống có hướng dẫn (#242). Trang Hướng dẫn sử dụng `/guide` (#245) | Hoạt động |
| **Luồng task** (chỉ `apps/web`) | Tạo task từ mẫu kèm hợp đồng (#241). Trang task 3 bước hợp đồng → worker → lượt chạy (#239). Thẻ Kanban gọn (#248) | Hoạt động. Không đổi API |
| **Worker và lượt chạy** (chỉ `apps/web`) | Trạng thái Online/Offline của worker, hướng dẫn kết nối VPS runner (#244, #249). Trạng thái lượt chạy bằng tiếng Việt kèm lý do lỗi (#243) | Hoạt động. Đọc `GET /agents/monitor` có sẵn |
| **Tài khoản provider** (chỉ `apps/web`) | Giải thích "Tham chiếu secret", chặn phía client khi dán chuỗi trông như secret (#247) | Hoạt động. Kiểm tra phía server không đổi |
| **Script release** | `release.sh` kiểm thêm 3 cờ `CODING_RUNNER_*` (#233) | Có hiệu lực ở C1. Runbook A2 cài lại script |
| **Script VPS runner** | `preflight.sh` chấp nhận URL `/api` công khai (#237) | **Không** cài lên VPS production |
| **Test** | Test cô lập cross-org cho mọi bảng có `org_id` (#234); ma trận quyền và cô lập cho 3 endpoint mới (#254) | Không ảnh hưởng image |
| **Chỉ tài liệu** | Hồ sơ 0.6 (#232, #235), thứ tự cài VPS runner (#236), bằng chứng D-6 nấc 1 (#238), ADR-007 `PROPOSED` (#250), hồ sơ 0.7 (#251) | Không ảnh hưởng image |

**Không đổi:**
- Không có migration; bảng `project_repositories` giữ nguyên cấu trúc.
- `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh`, `collect-evidence.sh` **không đổi** so với 0.6. Từ 0.7 tới 0.8 **không** đổi file nào trong `deploy/` hay `policies/`.
- **Không** cần thêm hay đổi biến nào trong `app.env`.

Cờ đang bật trên production (giữ nguyên, approval này **không** bật thêm cờ nào):

| Cờ | Quyết định |
|---|---|
| `WORKER_API_ENABLED` | D-2026-12-14-02 (nấc 1) |
| `WORKER_API_CODING_ENABLED`, `CLAUDE_MANAGER_ENABLED` | Nấc 2: Owner duyệt trong phiên 14/12 ("dùng repo thật tdcx, duyệt nấc 2"). **Chưa** ghi vào `DECISION_LOG.md` (bản ghi D-2026-12-14-03 đang chờ PR governance) |

Nếu A5 cho thấy cờ bật khác bảng trên thì dừng (runbook A5).

## 3. PR merge từ 0.6 (`83df9e4`) tới `target_sha`

21 PR: #232–#251 và #254 (danh sách trong `manifest.json` → `pull_requests`).

| Nhóm | PR |
|---|---|
| Gắn repo GitHub trên giao diện | #254 (UXR-13) |
| Giao diện cho người mới (UXR) | #239 (UXR-2), #240 (UXR-3), #241 (UXR-4), #242 (UXR-7), #243 (UXR-6), #244 (UXR-5), #245 (UXR-9), #246 (UXR-1), #247 (UXR-11), #248 (UXR-12), #249 (UXR-10) |
| Vận hành, VPS runner | #233 (OPS-11), #236 (DOC-RUNNER-ORDER), #237 (D6-10), #238 (D6-6c nấc 1) |
| Test | #234 (P10-02b) |
| Tài liệu | #232, #235 (hồ sơ 0.6), #250 (ADR-007), #251 (hồ sơ 0.7, không deploy) |

**Cách merge:**
- #232–#249: như ghi ở `docs/releases/0.7/RELEASE_MANIFEST.md` §3.
- #250: tự merge (chỉ thêm ADR `PROPOSED`, đủ điều kiện `SELF_MERGE_POLICY.md`).
- #251: Owner "merge #251 đi" (18/12).
- #254: Owner "merge #254 khi CI xanh" (18/12). PR chạm RBAC nên không tự merge. Head `77e2194` đã chứa `main` mới nhất, đủ 7 check xanh (gồm `ci` có integration PostgreSQL và `e2e`), merge với `--match-head-commit`.
- Code UXR do agy1, agy2 (AI) viết. Claude QA (test, typecheck, `next build`, lint, OpenAPI, gitleaks). Review của Claude/bot **không** phải approval (`CLAUDE.md` §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, integration, backup/restore | 50255198134 | ✅ success, head `7b7bdec` |
| `build-image`: `build (api)`, `build (web)`, `build (runner)`, push GHCR | 50255198061 | ✅ success, head `7b7bdec` |
| `main-guard` | 50255198135 | ✅ success, head `7b7bdec` |
| `e2e` | PR #254, head `77e2194` | ✅ pass |

Ghi chú E2E: push lên `main` không chạy E2E (D-2026-12-04-01). `7b7bdec` là merge commit của #254, hai cha là `63b5d8c` (`main` trước đó) và `77e2194` (head PR đã chạy E2E). `77e2194` đã chứa `63b5d8c`, nên cây mã của `7b7bdec` giống bản đã chạy E2E.

## 5. Migration

**Không có** migration mới. Schema giữ ở `0046` (`workers_remote_coding_type`), như 0.6.

Rollback về 0.6 chỉ cần quay image. Repo gắn bằng giao diện 0.8 nằm trong bảng `project_repositories` có sẵn, nên image 0.6 vẫn đọc được.

## 6. Gate theo policy 1.0.3

| Gate | Bằng chứng cho 0.8 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh, head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge hoặc tự merge đủ điều kiện. Như 0.3–0.7: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` | §4 | ✅ |
| `deploy_dry_run_passed` | Runbook A7 | ⏳ operator |
| `pre_deploy_backup_taken` | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `release_manifest_registered` | Runbook A8: `admin release manifest create conix aidevteam` **trước** B1 | ⏳ operator |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` | UAT trên production sau deploy (runbook E2), rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval`, như 0.4–0.7. Lý do: gate tự động P6-08 cần biên nhận approval trong DB, mà biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`. Cờ này đang tắt vì chưa có kênh thông báo thật (O-08).

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`)

| Trigger | Thay đổi trong 0.8 | Kiểm soát đã có |
|---|---|---|
| `auth_or_authorization` | **#254: quyền mới `project:repo_link`, chỉ `org_admin`**, dùng cho 3 endpoint gắn/gỡ repo; `org_id` lấy từ session. #240: menu ẩn/hiện theo quyền (chỉ hiển thị) | `rbac.test.ts` đối chiếu `rbac.ts` với `RBAC_MATRIX.md`; `authz-matrix.test.ts` và `isolation-cases.ts` phủ 3 endpoint mới (CI integration). agy1 chạy mutation test: cấp quyền cho `maintainer` hay bỏ `.strict()` thì test fail như mong đợi |
| `multi_tenant_isolation` | **#254: chặn gắn repo đang thuộc org khác** (`409 repo_linked_other_org`) ở cả API và CLI, khoá theo repo bằng `pg_advisory_xact_lock`. `linkable-repos` không trả repo đã gắn vào org khác. #234: chỉ thêm test | `project-github.test.ts`, `admin.test.ts` (integration). Mutation test: bỏ kiểm tra cross-org thì test fail. **Rủi ro còn lại:** repo **chưa** gắn vào org nào thì `org_admin` của bất kỳ org nào cũng gắn được (ai gắn trước thì giữ). Hiện chỉ có một org thật |
| `credentials_or_secrets` | #247: form tài khoản provider chặn phía client khi dán chuỗi trông như secret. **Không** đổi cách lưu `secret_ref` | Test vitest, gitleaks sạch |
| `critical_infrastructure` | `release.sh` kiểm thêm 3 cờ `CODING_RUNNER_*` (#233) | `tests/deploy/test_release.sh` trong CI. Runbook A7 dry-run |
| `sensitive_or_production_data`, `destructive_or_incompatible_database_migration`, `payment_or_billing` | Không | — |

Comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục ở bảng trên**, gồm quyền RBAC mới. Approval này **không** bật cờ nào. Nếu Owner đánh giá khác thì không comment, và báo Claude.

**Branch protection (G-04):** vẫn `NOT_ENFORCED`. Bù bằng `main-guard`, chỉ phát hiện sau khi push.

## 7. Kế hoạch rollback

1. **Trước deploy:** `release.sh` backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env` (bản 0.6), rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail):
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Quay về image 0.6 (`83df9e4`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:8162c6116dcaf5f9f6e0de35ab14d8ce86abcba646d7ba4b4bc77175f6fda449`.
4. Không có migration, nên không có gì cần đảo ở DB. **Không** chạy `migrate down`. Repo đã gắn qua giao diện 0.8 vẫn còn sau rollback; gỡ bằng CLI `admin repo unlink` nếu cần.
5. Worker từ xa trên VPS runner không cần làm gì: Worker API của 0.6 và 0.8 giống nhau.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest. Sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Cách kiểm lại: chạy lệnh dưới (cần `pnpm build:packages`; `--out` phải nằm trong repo), rồi so dòng `manifest_digest=`. Claude đã chạy ngày 18/12 và ra đúng digest này.
```bash
pnpm release:dossier --repo residoken-wq/aidevteam --version 0.8.0 --sha 7b7bdec441e681f1f61ce010728609582e5c1dff --prev-sha 83df9e45c9fb3c8a410daaf7fb8131dbc3c55225 --out <thư mục trong repo>
```

Mong đợi: `sha256:e27c513a25ed3ad4e8ea402199a67bdd303a0b3b4ed310d2574a8bd4793ca843`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 50255198061 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Tối đa 1 lô/khung, 2 lô/ngày/project | ⏳ Owner xác nhận ở A0 |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.3 | ✅ |
| G-08 | Cờ trong `app.env` khớp bảng §2 (chỉ cờ nấc 1–2) | ⏳ runbook A5 + `release.sh` |
| G-09 | Manifest đã đăng ký vào `release_manifests` trước khi Owner comment | ⏳ runbook A8 |
| G-10 | Owner duyệt mục rủi ro cao §6.1 (gồm quyền `project:repo_link`) + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-11 | Backup trước deploy có checksum | ⏳ `release.sh` |
| G-12 | Không có lượt chạy `remote_coding` đang `QUEUED`/`RUNNING` lúc C1 | ⏳ runbook A9 |

**Kết luận:** sẵn sàng cho Owner duyệt. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Mới | Bản ghi quyết định nấc 2 (D-2026-12-14-03) chưa có trong `DECISION_LOG.md` |
| Mới | Repo chưa gắn vào org nào thì `org_admin` của bất kỳ org nào cũng gắn được. Cần allowlist repo theo org khi có nhiều khách hàng |
| Mới | Code giao diện do AI viết. Đã qua E2E, nhưng chưa có người dùng mới thật thử trên production |
| Mới | Test PostgreSQL cục bộ không chạy được trên máy điều phối. Test DB chỉ chạy trong CI |

Chi tiết: `docs/governance/RISKS.md`.
