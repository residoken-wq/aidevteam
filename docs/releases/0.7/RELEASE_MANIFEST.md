# Release 0.7: Release manifest

> **SUPERSEDED (18/12/2026):** Release 0.7 không deploy. Thay bằng Release 0.8 (`docs/releases/0.8/`). Không làm theo runbook này.

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 18/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.3). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API). Claude điền phạm vi, gate và rủi ro. File này không chứa giá trị secret nào.
>
> Yêu cầu của Owner ngày 18/12: "merge #240, #247, chuẩn bị release 0.7", "release 0.7 lúc 14:00 hôm nay".
>
> Mục tiêu: đưa giao diện mới cho người mới dùng (đợt UXR) lên production. **Không** có migration. **Không** đổi cờ nào. Các cờ D-6 đang bật (nấc 1, nấc 2) giữ nguyên.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.7.0` | — |
| Thời điểm production dự kiến | **18/12/2026, khung 14:00 (+07)**. Deploy được từ 13:45 (sớm tối đa 15 phút) | Owner chốt 18/12. Policy 1.0.3: tối đa 1 lô/khung, 2 lô/ngày/project |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `ac63f5f1c2eb6d6ee9696df4df598c1a67515c3e` (`main` sau PR #240) | **FROZEN 18/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:7ef990c21ebdf338b9dbe9610a087f8005621ab6f429a9e5f2224204d91b2a3a` | build-image run 50218738878 (push `main`, head `ac63f5f`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:66ab8f89890e3511b73e9fc9c5ba4d333b0bb7612356c986cc9c0afc38d5ccaa` | build-image run 50218738878 |
| Image `notifier`, `worker` | Dùng **cùng image api** (`deploy/compose.yaml`) | Không có image riêng |
| Image runner (`aidevteam-runner`) | **Không** thuộc release này | VPS runner giữ nguyên |
| `pipeline_run_id` | `50218738677` (ci) · `50218738878` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:a210f24dc8f15048b75302b49a227cd9f9c4aaf48bdd867a7c65b3d47cee7206` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.3"`). Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.6, `83df9e4`, api `sha256:1326968b…`, web `sha256:8162c611…` | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.3** | — |

## 2. Phạm vi: những gì thay đổi so với 0.6

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Giao diện cho người mới** (chỉ `apps/web`) | Menu chia 3 nhóm Làm việc / Theo dõi / Cấu hình (#240). Trang tổng quan dự án có checklist thiết lập và các tab (#246). Thẻ "Bắt đầu nhanh" 5 bước, mẫu agent, danh sách trống có hướng dẫn (#242). Trang Hướng dẫn sử dụng `/guide` (#245) | Hoạt động |
| **Luồng task** (chỉ `apps/web`) | Tạo task từ mẫu kèm hợp đồng, sao chép/dán hợp đồng (#241). Trang task có 3 bước hợp đồng → worker → lượt chạy, form hợp đồng có cấu trúc (#239). Thẻ Kanban gọn, mỗi thẻ một nút chính (#248) | Hoạt động. **Không** đổi API: vẫn gọi các endpoint cũ |
| **Worker và lượt chạy** (chỉ `apps/web`) | Trạng thái Online/Offline của worker, hướng dẫn kết nối VPS runner có nút sao chép (#244, #249). Trạng thái lượt chạy bằng tiếng Việt kèm lý do lỗi (#243) | Hoạt động. Trạng thái worker đọc `GET /agents/monitor` có sẵn, cần quyền `agent:read` |
| **Tài khoản provider** (chỉ `apps/web`) | Giải thích "Tham chiếu secret", chặn phía client khi dán chuỗi trông như secret, hướng dẫn gắn agent (#247) | Hoạt động. Kiểm tra phía server không đổi |
| **Script release** | `release.sh` kiểm thêm 3 cờ `CODING_RUNNER_*` (#233) | Có hiệu lực ở lần chạy C1. Runbook A2 cài lại script |
| **Script VPS runner** | `preflight.sh` chấp nhận URL `/api` công khai (#237) | **Không** cài lên VPS production |
| **Test** | Mở rộng test cô lập cross-org cho mọi bảng có `org_id` (#234) | Không ảnh hưởng image |
| **Chỉ tài liệu** | Hồ sơ 0.6 (#232, #235), thứ tự cài VPS runner (#236), bằng chứng D-6 nấc 1 (#238) | Không ảnh hưởng image |

**Không đổi:**
- `apps/api` chỉ đổi file test (#234). Không đổi code chạy của api, `worker`, `notifier`.
- `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh`, `collect-evidence.sh` **không đổi** so với 0.6.
- **Không** cần thêm hay đổi biến nào trong `app.env`.

Cờ đang bật trên production (giữ nguyên, approval này **không** bật thêm cờ nào):

| Cờ | Quyết định |
|---|---|
| `WORKER_API_ENABLED` | D-2026-12-14-02 (nấc 1) |
| `WORKER_API_CODING_ENABLED`, `CLAUDE_MANAGER_ENABLED` | Nấc 2: Owner duyệt trong phiên 14/12 ("dùng repo thật tdcx, duyệt nấc 2"). **Chưa** ghi vào `DECISION_LOG.md` (bản ghi D-2026-12-14-03 đang chờ PR governance) |

Nếu A5 cho thấy cờ bật khác bảng trên thì dừng (runbook A5).

## 3. PR merge từ 0.6 (`83df9e4`) tới `target_sha`

18 PR, #232–#249 (danh sách trong `manifest.json` → `pull_requests`).

| Nhóm | PR |
|---|---|
| Giao diện cho người mới (UXR) | #239 (UXR-2), #240 (UXR-3), #241 (UXR-4), #242 (UXR-7), #243 (UXR-6), #244 (UXR-5), #245 (UXR-9), #246 (UXR-1), #247 (UXR-11), #248 (UXR-12), #249 (UXR-10) |
| Vận hành, VPS runner | #233 (OPS-11), #236 (DOC-RUNNER-ORDER), #237 (D6-10), #238 (D6-6c nấc 1) |
| Test | #234 (P10-02b) |
| Hồ sơ 0.6 | #232, #235 |

**Cách merge:**
- **Tự merge** theo `SELF_MERGE_POLICY.md` (D-2026-12-04-05), chỉ chạm `apps/web` và test e2e: #241, #242, #243, #244, #245, #246, #248, #249. Mỗi PR có mục "Tự merge: đủ điều kiện" kèm danh sách file.
- **Owner đồng ý trong phiên:**
  - #232–#238 (14/12): ví dụ "merge #233, #234, #235 khi CI xanh", "merge #236 khi CI xanh", "merge D6-10 khi CI xanh", "merge #238 khi CI xanh". Chi tiết trong mô tả từng PR;
  - "merge #239 khi CI xanh" (17/12);
  - "merge #240, #247" (18/12). #240 đổi menu theo quyền, #247 chạm phần hiển thị `secret_ref`, nên không tự merge.
- Cách merge chung: ghép `main` mới nhất vào head, chờ mọi check xanh trên head đó, rồi merge với `--match-head-commit`.
- Code UXR do agy1, agy2 (AI) viết. Claude QA (test, typecheck, `next build`, lint, gitleaks) và sửa thêm ở một số PR. Review của Claude/bot **không** phải approval (`CLAUDE.md` §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, integration, backup/restore | 50218738677 | ✅ success, head `ac63f5f` |
| `build-image`: `build (api)`, `build (web)`, `build (runner)`, push GHCR | 50218738878 | ✅ success, head `ac63f5f` |
| `main-guard` | 50218738898 | ✅ success, head `ac63f5f` |
| `e2e` | PR #240, head `befb1a0` | ✅ pass |

Ghi chú E2E:
- Push lên `main` không chạy E2E (D-2026-12-04-01).
- `ac63f5f` là merge commit của PR #240, với hai cha `851148c` (`main` sau #247) và `befb1a0` (head PR đã chạy E2E).
- Claude đã kiểm `git diff befb1a0 ac63f5f` rỗng: cây mã giống hệt bản đã chạy E2E.

## 5. Migration

**Không có** migration mới. Schema giữ ở `0046` (`workers_remote_coding_type`), như 0.6.

Rollback về 0.6 chỉ cần quay image. Không có ràng buộc dữ liệu: image 0.6 đã biết loại worker `remote_coding`.

## 6. Gate theo policy 1.0.3

| Gate | Bằng chứng cho 0.7 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh, head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge hoặc tự merge đủ điều kiện. Như 0.3–0.6: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` | §4 | ✅ |
| `deploy_dry_run_passed` | Runbook A7 | ⏳ operator |
| `pre_deploy_backup_taken` | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `release_manifest_registered` | Runbook A8: `admin release manifest create conix aidevteam` **trước** B1 | ⏳ operator |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` | UAT trên production sau deploy (runbook E2), rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval`, như 0.4–0.6. Lý do: gate tự động P6-08 cần biên nhận approval trong DB, mà biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`. Cờ này đang tắt vì chưa có kênh thông báo thật (O-08).

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`)

| Trigger | Thay đổi trong 0.7 | Kiểm soát đã có |
|---|---|---|
| `credentials_or_secrets` | #247: form tài khoản provider chặn phía client khi dán chuỗi trông như secret, thêm giải thích. **Không** đổi cách lưu: vẫn chỉ lưu `secret_ref`, server vẫn kiểm `SecretRefSchema` | Test vitest cho hàm phát hiện, giá trị test dựng lúc chạy (không có literal giống secret). Gitleaks sạch |
| `auth_or_authorization` | #240: menu ẩn hoặc hiện theo quyền (`/inbox` theo `approval:read`). Chỉ là hiển thị; API vẫn kiểm RBAC phía server | Test `nav.test.ts`, `shell-client.test.ts`. Không đổi RBAC |
| `critical_infrastructure` | `release.sh` kiểm thêm 3 cờ `CODING_RUNNER_*` (#233) | `tests/deploy/test_release.sh` trong CI. Runbook A7 dry-run |
| `multi_tenant_isolation` | Chỉ thêm test (#234) | — |
| `sensitive_or_production_data`, `destructive_or_incompatible_database_migration`, `payment_or_billing` | Không | — |

Comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục ở bảng trên**. Approval này **không** bật cờ nào. Nếu Owner đánh giá khác thì không comment, và báo Claude.

**Branch protection (G-04):** vẫn `NOT_ENFORCED` như 0.6. Bù bằng `main-guard`, chỉ phát hiện sau khi push.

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
4. Không có migration, nên không có gì cần đảo ở DB. **Không** chạy `migrate down`.
5. Worker từ xa trên VPS runner không cần làm gì: Worker API của 0.6 và 0.7 giống nhau.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest. Sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Cách kiểm lại: chạy lệnh dưới (cần `pnpm build:packages`; `--out` phải nằm trong repo), rồi so dòng `manifest_digest=`. Claude đã chạy ngày 18/12 và ra đúng digest này.
```bash
pnpm release:dossier --repo residoken-wq/aidevteam --version 0.7.0 --sha ac63f5f1c2eb6d6ee9696df4df598c1a67515c3e --prev-sha 83df9e45c9fb3c8a410daaf7fb8131dbc3c55225 --out <thư mục trong repo>
```

Mong đợi: `sha256:a210f24dc8f15048b75302b49a227cd9f9c4aaf48bdd867a7c65b3d47cee7206`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 50218738878 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Tối đa 1 lô/khung, 2 lô/ngày/project | ✅ Claude chưa thấy lô nào ngày 18/12; 0.7 là lô 14:00. Owner xác nhận ở A0 |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.3 | ✅ |
| G-08 | Cờ trong `app.env` khớp bảng §2 (chỉ cờ nấc 1–2) | ⏳ runbook A5 + `release.sh` |
| G-09 | Manifest đã đăng ký vào `release_manifests` trước khi Owner comment | ⏳ runbook A8 |
| G-10 | Owner duyệt mục rủi ro cao §6.1 + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-11 | Backup trước deploy có checksum | ⏳ `release.sh` |
| G-12 | Không có lượt chạy `remote_coding` đang `QUEUED`/`RUNNING` lúc C1 (api khởi động lại) | ⏳ runbook A9 |

**Kết luận:** sẵn sàng cho Owner duyệt. Train 14:00 ngày 18/12. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Mới | Bản ghi quyết định nấc 2 (D-2026-12-14-03) chưa có trong `DECISION_LOG.md` |
| Mới | Code giao diện do AI viết. Đã qua E2E, nhưng chưa có người dùng mới thật thử trên production |
| Mới | Test PostgreSQL cục bộ không chạy được trên máy điều phối (cổng 55432 bị Windows giữ). Test DB chỉ chạy trong CI |

Chi tiết: `docs/governance/RISKS.md`.
