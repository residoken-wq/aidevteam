# Release 0.6: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 14/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.3). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API). Claude điền phạm vi, migration, gate và rủi ro. File này không chứa giá trị secret nào.
>
> Yêu cầu của Owner ngày 14/12: "làm release 0.5 với #227, #230, #231". Bản 0.5.0 đã lên production ngày 12/12 (PR #209, #210), nên bản này đánh số **0.6.0**. Release lấy theo một SHA của `main`, nên chứa **mọi** PR merge từ 0.5 tới `target_sha` (#209–#231), không chỉ 3 PR trên (§3).
>
> Mục tiêu: đưa code D-6 (agent chạy code thật) lên production ở trạng thái **tắt toàn bộ**. Bật từng nấc là quyết định riêng của Owner theo `docs/operations/D6_ENABLEMENT.md` (D6-6c), **không** nằm trong approval này.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.6.0` | — |
| Thời điểm production dự kiến | **14/12/2026, khung 09:00 (+07)**; deploy được từ 08:45 (sớm tối đa 15 phút) | Owner chốt 14/12. Policy 1.0.3: tối đa 1 lô/khung, 2 lô/ngày/project; deploy sớm hơn mốc tối đa 15 phút |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `83df9e45c9fb3c8a410daaf7fb8131dbc3c55225` (`main` sau PR #231) | **FROZEN 14/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:1326968bc5efb78030d3299fe9f525636cc7b65b50b5c08fdff36c80c64e5a06` | build-image run 49138604311 (push `main`, head `83df9e4`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:8162c6116dcaf5f9f6e0de35ab14d8ce86abcba646d7ba4b4bc77175f6fda449` | build-image run 49138604311 |
| Image `notifier`, `worker` | Dùng **cùng image api** (`deploy/compose.yaml`) | Không có image riêng |
| Image runner (`aidevteam-runner`) | **Không** thuộc release này | Chỉ dùng trên VPS runner khi bật D-6 |
| `pipeline_run_id` | `49138604114` (ci) · `49138604311` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.3"`). Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.5, `f51c5de`, api `sha256:6e5848cc…`, web `sha256:681e05db…` | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.3** | — |

## 2. Phạm vi: những gì thay đổi so với 0.5

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Định tuyến run theo loại worker** | **D6-6a (#227):** loại worker mới `remote_coding` (migration 0046). Vòng mock trong `worker` và trong api **chỉ** nhận run của worker `mock`; run của worker `remote_coding` chỉ được nhận qua Worker API | Hoạt động. Hành vi với worker `mock` không đổi |
| **Chặn dispatch khi D-6 tắt** | **D6-8 (#230):** dispatch hoặc retry tới worker `remote_coding` trả `409 remote_worker_disabled` khi `WORKER_API_ENABLED` hoặc `WORKER_API_CODING_ENABLED` đang tắt. Web hiển thị thông báo tiếng Việt | Hoạt động: vì cờ tắt nên **mọi** dispatch tới `remote_coding` bị từ chối |
| **Form worker** | Form tạo worker cho chọn loại `remote_coding` (#227) | Tạo được, nhưng không dispatch được khi cờ tắt |
| **Quyết định SEV của người** | **P8-09B (#213):** `org_admin`/`maintainer` chốt SEV cho ticket, có lý do, bản ghi bất biến (migration 0044, D-2026-12-12-01) | Hoạt động. Gateway tắt nên chỉ áp dụng cho ticket đã có |
| **Job xoá dữ liệu CSKH (D-3)** | **#215, #216:** `worker` xoá ticket `closed` quá 90 ngày tính từ `closed_at` (migration 0045). api từ chối `SUPPORT_GATEWAY_ENABLED=true` nếu chưa bật `SUPPORT_RETENTION_ENABLED`. CLI `admin support retention run` | **Tắt** (`SUPPORT_RETENTION_ENABLED=false`). Bật là quyết định riêng (D-2026-12-12-03) |
| **Code agent chạy thật (D-6), tắt bằng cờ** | Coding runner (D6-1, #218), đồng bộ repo (D6-2, #219), đẩy branch + PR nháp (D6-3, #220), Worker API (D6-4a, #221), token repo theo run (D6-4b, #222), remote worker (D6-4c, #223), test trong gVisor (D6-5, #224) | **Tắt.** `/worker-api/**` trả 404. Không gọi Claude, không gọi GitHub |
| **Script VPS runner** | `deploy/runner/**`: cài remote worker bằng systemd (D6-4d, #225, #226), preflight (D6-6b, #228), ACL worktree (D6-7, #229), firewall egress host (D6-9, #231) | **Không** cài lên VPS production. Chỉ dùng trên VPS runner, khi Owner làm D6-6c |
| **Script release** | `release.sh` kiểm thêm 4 cờ: `SUPPORT_RETENTION_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_PUBLISH_ENABLED` (#216, #221). `collect-evidence.sh` gom thêm log `worker` (OPS-10, #212) | Có hiệu lực ở lần chạy C1 |
| **Chỉ tài liệu** | Hồ sơ 0.5 (#209, #210), backlog (#211), quyết định Owner 12/12 + onboarding `tdcx` (#214), thiết kế D-6 (#217) | Không ảnh hưởng image |

Biến môi trường:
- **Không** cần thêm biến nào vào `app.env` để chạy 0.6. Mọi cờ mới mặc định `false` khi không khai báo.
- Cờ mới, phải **tắt** khi deploy: `SUPPORT_RETENTION_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`, `WORKER_API_PUBLISH_ENABLED`, `CODING_RUNNER_ENABLED`, `CODING_RUNNER_REPO_SYNC_ENABLED`, `CODING_RUNNER_PUBLISH_ENABLED`.
  - `release.sh` tự kiểm 4 cờ đầu.
  - 3 cờ `CODING_RUNNER_*` **không** có trong danh sách của `release.sh`, nên runbook A5 kiểm bằng tay.
- `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh` **không đổi** so với 0.5.
- **Thay đổi khi khởi động:** `worker` giờ kiểm cùng các ràng buộc `WORKER_API_*` như `api` (#230). Cờ tắt thì không có ràng buộc mới.

## 3. PR merge từ 0.5 (`f51c5de`) tới `target_sha`

23 PR, #209–#231 (danh sách trong `manifest.json` → `pull_requests`).

| Nhóm | PR |
|---|---|
| D-6: agent chạy code thật (tắt bằng cờ) | #218 (D6-1), #219 (D6-2), #220 (D6-3), #221 (D6-4a), #222 (D6-4b), #223 (D6-4c), #224 (D6-5), #227 (D6-6a), #229 (D6-7), #230 (D6-8) |
| Script VPS runner, CI image runner | #225 (D6-4d), #226 (D6-4d), #228 (D6-6b), #231 (D6-9) |
| Hỗ trợ khách hàng | #213 (P8-09B), #215 (D-3), #216 (D-3) |
| Vận hành | #212 (OPS-10) |
| Tài liệu, backlog, governance, hồ sơ 0.5 | #209, #210, #211, #214, #217 |

**Cách merge:**
- #227–#231: Owner đồng ý merge trong phiên:
  - "merge #227 và #228";
  - "merge #229, giao agy1 làm (b) rồi (a)";
  - "merge #230 rồi #231".
- Claude merge bằng helper: ghép `main` mới nhất vào head, chờ CI xanh trên head đó rồi merge với `--match-head-commit`. #231 xung đột ở `REAL_AGENT_RUN.md` (bảng task); Claude giữ cả hai dòng, CI chạy lại 7/7 xanh trước khi merge.
- Code #229–#231 do agy1 (AI) viết, Claude QA. Code D-6 trước đó do Claude viết.
- PR trước 13/12: cách merge ghi trong mô tả từng PR. Claude **chưa** đối chiếu tổng hợp cho 0.6.
- Review của Claude/bot **không** phải approval (`CLAUDE.md` §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script (gồm `tests/deploy/*`), `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, integration, backup/restore | 49138604114 | ✅ success, head `83df9e4` |
| `build-image`: `build (api)`, `build (web)`, `build (runner)`, push GHCR | 49138604311 | ✅ success, head `83df9e4` |
| `main-guard` | 49138604193 | ✅ success, head `83df9e4` |
| `e2e` | PR #231, head `4025cae` | ✅ pass |

Ghi chú E2E:
- Push lên `main` không chạy E2E (D-2026-12-04-01).
- `83df9e4` là merge commit của PR #231, với hai cha `bc3d450` (`main` sau #230) và `4025cae` (head PR đã chạy E2E).
- `4025cae` đã chứa `bc3d450`, nên cây mã giống hệt bản đã chạy E2E.

## 5. Migration

3 migration mới, `0044`–`0046`. Không xoá bảng, cột hay dữ liệu.

| Migration | Nội dung | Loại |
|---|---|---|
| 0044 `support_ticket_severity_decisions` | Bảng mới, mỗi quyết định SEV một dòng bất biến (trigger cấm `UPDATE`). FK cùng org tới ticket, `ON DELETE CASCADE` theo ticket | Thêm |
| 0045 `support_tickets_closed_at` | Thêm cột `support_tickets.closed_at`. **`UPDATE` dữ liệu:** ticket đang `closed` nhận `closed_at = now()`, nên được giữ đủ 90 ngày kể từ migration (phía an toàn). CHECK `(status = 'closed') = (closed_at IS NOT NULL)`, trigger tự ghi/xoá `closed_at` khi đóng/mở lại, index | Thêm cột + backfill |
| 0046 `workers_remote_coding_type` | Đổi CHECK `workers.type` từ `('mock')` thành `('mock', 'remote_coding')` | Nới ràng buộc |

Thứ tự trên production (do `release.sh` làm): **backup → `migrate up` bằng image api mới → deploy**.

**Tương thích ngược khi rollback về image 0.5 trên DB đã lên 0046:**
- readiness chấp nhận DB mới hơn image;
- 0.5 không đọc/ghi `support_ticket_severity_decisions`;
- 0.5 đóng hoặc mở lại ticket: trigger 0045 tự ghi `closed_at`, nên không vi phạm CHECK;
- 0046 rộng hơn ràng buộc cũ.
- **Điều kiện:** chưa có worker `remote_coding` nào. Contracts 0.5 chỉ biết loại `mock`, nên danh sách worker có thể lỗi. Worker mock 0.5 cũng không lọc theo loại, nên có thể nhận run `QUEUED` của worker `remote_coding`. Khi cờ D-6 tắt, dispatch tới `remote_coding` đã bị chặn (D6-8), nên không có run như vậy. Trước khi rollback, runbook G0 kiểm worker `remote_coding` nếu có.

Rollback chỉ cần quay image, **không** chạy `migrate down`. Chạy image 0.5 trên schema 0046 bằng Docker thật: `UNVERIFIED`. Claude mới đối chiếu bằng đọc code.

## 6. Gate theo policy 1.0.3

| Gate | Bằng chứng cho 0.6 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh, head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge. Như 0.3–0.5: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` | §4 | ✅ |
| `deploy_dry_run_passed` | Runbook A7 | ⏳ operator |
| `pre_deploy_backup_taken` | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `release_manifest_registered` | Runbook A8: `admin release manifest create conix aidevteam` **trước** B1 | ⏳ operator |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` | UAT trên production sau deploy (runbook E2), rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval`, như 0.4 và 0.5. Lý do:
- gate tự động P6-08 cần biên nhận approval trong DB;
- biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`;
- cờ này đang tắt vì chưa có kênh thông báo thật (O-08).

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`)

Như 0.4 và 0.5, Owner đọc bảng dưới trước khi comment. Comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục rủi ro cao liệt kê ở đây**. Approval này **không** bật cờ nào. Owner muốn cách khác thì báo trước khi duyệt.

| Trigger | Thay đổi trong 0.6 | Kiểm soát đã có |
|---|---|---|
| `credentials_or_secrets` | Code D-6 cấp token installation GitHub App ngắn hạn theo run (D6-4b), xác thực runner bằng token worker, chỉ lưu hash trong `WORKER_API_TOKEN_SHA256` (D6-4a) | Mọi đường dẫn tắt bằng cờ: `/worker-api/**` trả 404. Không thêm secret nào vào `app.env` cho 0.6. Bật cần Owner duyệt từng nấc (D6-6c) |
| `critical_infrastructure` | Vòng nhận run lọc theo `workers.type` (D6-6a). `worker` kiểm thêm ràng buộc config `WORKER_API_*` khi khởi động (D6-8). `release.sh` kiểm thêm 4 cờ | Test integration định tuyến và reaper; mutation test. Cờ tắt thì không có ràng buộc mới. D1 kiểm `worker` chạy ổn |
| `auth_or_authorization` | Endpoint chốt SEV, cần `support_ticket:read` + `task:write` (D-2026-12-12-01). Endpoint Worker API dùng token worker, không dùng session | RBAC default deny; test âm `viewer`/`project_member`. Worker API tắt |
| `multi_tenant_isolation` | Bảng `support_ticket_severity_decisions` | FK ghép `(ticket_id, org_id)`; `org_id` lấy từ session |
| `sensitive_or_production_data` | Job xoá ticket CSKH quá hạn (D-3) | **Tắt.** Khi bật: chỉ xoá ticket `closed` quá 90 ngày theo `closed_at`, audit ghi số lượng, không chép nội dung; CLI bắt buộc `--dry-run` hoặc `--yes-delete-data` |
| `destructive_or_incompatible_database_migration` | 0045 backfill `closed_at` cho ticket đã đóng; 0046 đổi một CHECK constraint (§5) | Backup trước migrate; test migrate up/down trong CI |
| `payment_or_billing` | Không | — |

Nếu Owner đánh giá khác thì không comment `/approve-production`, và báo Claude.

**Branch protection (G-04):** vẫn `NOT_ENFORCED` như 0.5. Bù bằng `main-guard`, chỉ phát hiện sau khi push.

## 7. Kế hoạch rollback

1. **Trước migrate:** `release.sh` backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env` (bản 0.5), rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail): làm runbook G0 (worker `remote_coding`) rồi:
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Quay về image 0.5 (`f51c5de`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:681e05db4b30b31bae77e14db1873f2c0981a3c4619bde25ca4bbf790fde486a`.
4. `compose.yaml` không đổi so với 0.5, nên `worker` và `notifier` chạy lại bằng image 0.5 như trước.
5. Schema giữ ở 0046 (§5). **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, khôi phục backup bước 1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định chuyển DB.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest. Sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Cách kiểm lại:
- chạy lệnh dưới (cần `pnpm build:packages`; `--out` phải nằm trong repo);
- so dòng `manifest_digest=` với giá trị mong đợi.

Claude đã chạy ngày 14/12 và ra đúng digest này.
```bash
pnpm release:dossier --repo residoken-wq/aidevteam --version 0.6.0 --sha 83df9e45c9fb3c8a410daaf7fb8131dbc3c55225 --prev-sha f51c5dece5eb3e1ab72b2224d718a10b825f4eb2 --out <thư mục trong repo>
```

Mong đợi: `sha256:e93981bbcdd527be2cf03003a512fea378cd299bb8fe6ddd5bc815bbe41a81ec`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 49138604311 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Tối đa 1 lô/khung, 2 lô/ngày/project | ✅ ngày 14/12 chưa có lô nào; 0.6 là lô 09:00 |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.3 | ✅ |
| G-08 | Cờ tắt trong `app.env` (gồm 7 cờ mới) | ⏳ runbook A5 + `release.sh` |
| G-09 | Manifest đã đăng ký vào `release_manifests` trước khi Owner comment | ⏳ runbook A8 |
| G-10 | Owner duyệt mục rủi ro cao §6.1 + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-11 | Backup trước migrate có checksum | ⏳ `release.sh` |

**Kết luận:** sẵn sàng cho Owner duyệt. Train 09:00 ngày 14/12. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Mới | Phần lớn code D-6 chưa chạy với GitHub, Claude, gVisor, `setfacl`, `iptables` thật (`UNVERIFIED`). Release này chỉ đưa code lên ở trạng thái tắt |
| Mới | Rollback về 0.5 khi đã có worker `remote_coding` cần làm G0 trước (§5) |
| Mới | Worker mock vẫn kết thúc run `SUCCESS` với tóm tắt `mock run`: run "thành công" trên worker `mock` không có nghĩa là code đã chạy |

Chi tiết: `docs/governance/RISKS.md`.
