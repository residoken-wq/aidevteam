# Release 0.9.0: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 20/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.3). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API). Claude điền phạm vi, gate và rủi ro. File này không chứa giá trị secret nào.
>
> Yêu cầu của Owner ngày 19/12: "version 0.9.0 sẽ release lúc 14:00 ngày 20/12/2026 gồm các tính năng của các tasks mới". Số phiên bản theo D-2026-12-19-02.
>
> 0.9.0 gồm mọi PR merge vào `main` sau 0.8 (`7b7bdec`) tới `03e2df3` (sau PR #271). PR merge sau `03e2df3` thuộc 0.9.1. Có **1 migration** (`0047`, chỉ thêm bảng). **Không** có quyền RBAC mới, **không** có cờ mới, **không** cần đổi `app.env`.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.9.0` | — |
| Thời điểm production dự kiến | **20/12/2026, khung 14:00 (+07)**. Deploy được từ 13:45 (D-2026-12-08-09); không giới hạn trễ (D-2026-12-19-01) | Owner chốt ở runbook A0. Policy 1.0.3: tối đa 1 lô/khung, 2 lô/ngày/project |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `03e2df3b263623d6fea23adca78c64547ae9574c` (`main` sau PR #271) | **FROZEN 20/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00` | build-image run 50563085266 (push `main`, head `03e2df3`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1` | build-image run 50563085266 |
| Image `notifier`, `worker` | Dùng **cùng image api** (`deploy/compose.yaml`) | Không có image riêng |
| Image runner (`aidevteam-runner`) | **Không** thuộc release này | VPS runner giữ nguyên |
| `pipeline_run_id` | `50563085301` (ci) · `50563085266` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.3"`). Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.8, `7b7bdec`, api `sha256:aa334b45…`, web `sha256:047f665b…` (deploy 19/12, `docs/releases/0.8/POST_RELEASE_REPORT.md`) | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.3** | — |

## 2. Phạm vi: những gì thay đổi so với 0.8

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Xem đề xuất patch của agent** (#252, UXR-14; `apps/api`, `apps/web`, `packages/db`) | Bảng mới `run_patch_proposals` (migration `0047`). Khi worker `remote_coding` gửi kết quả, API lưu bản sao patch, **dòng thêm trông như secret bị thay bằng `[REDACTED]`** (`redactPatchAddedLines`, cột `redacted`). Lưu lỗi thì chỉ ghi audit `worker_api.patch_store_failed`, không làm hỏng lượt chạy. Endpoint mới `GET /runs/:id/patch-proposals` (quyền `run:read`). Trang lượt chạy hiện patch để người xem | Hoạt động khi có lượt `remote_coding`. Chỉ hiển thị, **không** tự áp patch |
| **Tab Hợp đồng của dự án** (#259, UXR-17) | Endpoint mới `GET /projects/:projectSlug/contracts` (quyền `task:read`), lọc theo trạng thái. Danh sách để duyệt hợp đồng nhanh | Hoạt động |
| **Mẫu tính năng lớn + cảnh báo chất lượng hợp đồng** (#260, UXR-18; chỉ `apps/web`) | Mẫu hợp đồng cho tính năng lớn, 4 cảnh báo chất lượng, xác nhận trước khi áp mẫu | Hoạt động. Không đổi API |
| **Đồng bộ repo từ GitHub App** (#261, UXR-16) | `GET /projects/:slug/github/linkable-repos` và `POST …/linkable-repos/sync` (quyền `project:repo_link`, có từ 0.8, chỉ `org_admin`). Gọi GitHub API liệt kê repo của installation bằng installation token (chỉ giữ trong bộ nhớ, không lưu DB) | Chỉ chạy khi GitHub App đã cấu hình trong `app.env`. Chưa cấu hình → 503 `github_app_not_configured` (E2E-11) |
| **Thẻ trạng thái kết nối GitHub** (#263, UXR-19) | `GET /projects/:slug/github/status`. Đọc `GITHUB_SYNC_ENABLED` để hiển thị, **không** đổi hành vi đồng bộ | Hoạt động |
| **Trạng thái hợp đồng trên trang task + khoá giao việc coding** (#268, UXR-21; chỉ `apps/web`) | 4 trạng thái hợp đồng. Nút giao việc cho worker `remote_coding` bị khoá khi hợp đồng chưa duyệt. API đã chặn bằng 422 `contract_not_approved` từ 0.8 | Hoạt động |
| **Báo trước khi sửa hợp đồng đã duyệt** (#274, UXR-22; chỉ `apps/web`) | Banner + hộp xác nhận "Lưu và huỷ duyệt". Trigger DB `0026` (huỷ duyệt khi nội dung đổi) giữ nguyên | Hoạt động |
| **Bản nháp phản hồi trạng thái ticket** (#267, P8-10B) | `GET /support/products/:id/tickets/:ticketId/status-feedback?locale=vi\|en` (quyền `support_ticket:read`), ghi audit `support_ticket.read`. **Chỉ đọc, không gửi gì cho người dùng cuối**, không bao giờ trả trạng thái `fixed` | Hoạt động. `SUPPORT_GATEWAY_ENABLED` vẫn tắt trên production |
| **Hướng dẫn `/guide`** (#264, UXR-20; #274) | Cập nhật hướng dẫn và câu hỏi thường gặp cho các tính năng trên | Hoạt động |
| **Script release** | `release.sh --manifest <file>`: kiểm image trong release-env khớp `manifest.json` ở preflight, trước khi đổi gì (#265, OPS-12). `pnpm release:runbook` sinh runbook từ manifest (#262, OPS-13; chỉ chạy trên máy điều phối) | Có hiệu lực ở C1. Runbook A2 cài lại script |
| **Test** | E2E cho các tính năng trên và a11y (#253, #266, #269, #270, #272, #273). #272 đổi heading trang hợp đồng `<h1>` → `<h2>` | Chỉ #272 chạm `apps/web` (1 thẻ heading) |
| **Chỉ tài liệu** | Hồ sơ 0.8 (#255, #257), quyết định D-2026-12-19-01/02 (#256, #258), checklist UAT 0.9.0 (#271), vòng đời hợp đồng (#275) | Không ảnh hưởng image |

**Không đổi:**
- **Không** có quyền RBAC mới. Các endpoint mới dùng quyền đã có (`task:read`, `run:read`, `support_ticket:read`, `project:repo_link`); `org_id` lấy từ session.
- `compose.yaml`, `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh`, `collect-evidence.sh` **không đổi** so với 0.8. Trong `deploy/` chỉ `release.sh` đổi. `policies/` không đổi.
- **Không** cần thêm hay đổi biến nào trong `app.env`.
- Worker API cho VPS runner: request/response không đổi; API chỉ lưu thêm patch ở phía server.

Cờ đang bật trên production (giữ nguyên, approval này **không** bật thêm cờ nào):

| Cờ | Quyết định |
|---|---|
| `WORKER_API_ENABLED` | D-2026-12-14-02 (nấc 1) |
| `WORKER_API_CODING_ENABLED`, `CLAUDE_MANAGER_ENABLED` | Nấc 2: Owner duyệt trong phiên 14/12. **Vẫn chưa** ghi vào `DECISION_LOG.md` (D-2026-12-14-03 chờ PR governance) |

Nếu A5 cho thấy cờ bật khác bảng trên thì dừng (runbook A5).

## 3. PR merge từ 0.8 (`7b7bdec`) tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #252 | 2026-12-19 | feat(runs): store and display agent patch proposals [UXR-14] |
| #253 | 2026-12-19 | test(e2e): beginner journey from dashboard to queued mock run [UXR-15] |
| #255 | 2026-12-19 | release: 0.8 manifest frozen at 7b7bdec + production runbook [REL-0.8] |
| #256 | 2026-12-19 | docs(governance): no late-deploy limit for release train windows [GOV] |
| #257 | 2026-12-19 | docs(release): 0.8 post-release report and approval record [REL-0.8] |
| #258 | 2026-12-19 | docs(governance): record 0.9.x version numbering [GOV] |
| #259 | 2026-12-19 | feat: project Contracts tab for quick contract review [UXR-17] |
| #260 | 2026-12-19 | feat(web): large-feature template and contract quality warnings [UXR-18] |
| #261 | 2026-12-19 | feat: sync linkable repos from the GitHub App installation [UXR-16] |
| #262 | 2026-12-19 | feat(scripts): generate production runbook from release manifest [OPS-13] |
| #263 | 2026-12-19 | feat: GitHub connection status card on the project GitHub tab [UXR-19] |
| #264 | 2026-12-19 | docs(web): update /guide for repo sync, contracts tab and patch review [UXR-20] |
| #265 | 2026-12-19 | feat(deploy): verify release-env images against manifest.json [OPS-12] |
| #266 | 2026-12-19 | test(e2e): cover project contracts tab and GitHub status card [E2E-09] |
| #267 | 2026-12-19 | feat(support): read-only status feedback draft on ticket page [P8-10B] |
| #268 | 2026-12-19 | feat(web): show contract approval state on task page and lock coding dispatch [UXR-21] |
| #269 | 2026-12-19 | test(e2e): cover GitHub sync button when App is not configured [E2E-11] |
| #270 | 2026-12-19 | test(e2e): cover large-feature contract template and quality warnings [E2E-12] |
| #271 | 2026-12-20 | docs(release): draft UAT checklist for 0.9.0 [DOC-09UAT] |
| #272 | 2026-12-19 | test(e2e): extend a11y checks to 0.9.0 pages [E2E-13] |
| #273 | 2026-12-19 | test(e2e): cover ticket feedback draft panel and task contract state [E2E-10] |
| #274 | 2026-12-19 | feat(web): warn that saving an approved contract revokes approval [UXR-22] |
| #275 | 2026-12-19 | docs(ux): document task contract lifecycle [DOC-CONTRACT] |

- #254 thuộc 0.8, không lặp lại ở đây.
- PR chạm `scripts/`, `deploy/`, `docs/releases/`, `docs/governance/` (#255–#258, #262, #265, #271) do Owner đồng ý merge. Các PR còn lại tự merge theo `SELF_MERGE_POLICY.md` hoặc Owner đồng ý trong phiên.
- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 50563085301 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 50563085266 | completed / success |
| `main-guard` | — | completed / success |

E2E: job `e2e` chạy trên các PR có thay đổi giao diện và spec; mọi PR §3 merge khi check xanh với head chứa `main` mới nhất.

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0047_run_patch_proposals` | Bảng mới `run_patch_proposals` (`org_id`, khoá ngoại tổ hợp `(run_id, org_id)` → `agent_runs`, index theo org/run/thời gian), trigger chặn `UPDATE`/`DELETE`/`TRUNCATE` (`forbid_mutation`) | **Chỉ thêm**, không đổi bảng cũ. Có file `down` (xoá bảng) nhưng **không** chạy trên production |

Production đang ở `0046` (0.8). Sau `release.sh` mong đợi `0047`. Runbook A6 và sau deploy kiểm.

## 6. Gate theo policy 1.0.3

| Gate | Bằng chứng cho 0.9.0 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh, head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge hoặc tự merge đủ điều kiện. Như 0.3–0.8: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` | §4 | ✅ |
| `deploy_dry_run_passed` | Runbook A7 (`release.sh --dry-run --manifest`) | ⏳ operator |
| `pre_deploy_backup_taken` | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `release_manifest_registered` | Runbook A8: `admin release manifest create conix aidevteam` **trước** B1 | ⏳ operator |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` | UAT theo `UAT_CHECKLIST.md` (33 ca) trên production sau deploy, rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval --manifest <manifest.json>`, như 0.4–0.8, cộng thêm kiểm manifest (OPS-12). Lý do: gate tự động P6-08 cần biên nhận approval trong DB, mà biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`. Cờ này đang tắt vì chưa có kênh thông báo thật (O-08).

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`)

| Trigger | Thay đổi trong 0.9.0 | Kiểm soát đã có |
|---|---|---|
| `auth_or_authorization` | **Không** có quyền mới. 6 endpoint mới gắn quyền có sẵn (§2). #268 khoá nút giao việc ở giao diện (API đã chặn từ 0.8) | `authz-matrix.test.ts` + meta-test bắt mọi operation trong `API_OPERATIONS` có ca phân quyền và cách ly (CI integration). E2E ca âm: viewer 403, thiếu `Origin` 403 (E2E-11) |
| `multi_tenant_isolation` | Bảng mới `run_patch_proposals` có `org_id` + khoá ngoại tổ hợp `(run_id, org_id)`; endpoint mới lọc theo org từ session | `isolation-cases.ts` (CI integration). Khoá ngoại tổ hợp chặn gắn patch vào run của org khác ở mức DB |
| `credentials_or_secrets` | **Patch do agent sinh được lưu vào DB.** Dòng thêm trông như secret bị thay bằng `[REDACTED]` trước khi lưu (`looksLikeSecret`, heuristic). Installation token GitHub chỉ giữ trong bộ nhớ khi đồng bộ repo | `apps/api/test/unit/redact-patch.test.ts`. **Rủi ro còn lại:** heuristic có thể sót (§10) |
| `sensitive_or_production_data` | P8-10B đọc ticket để soạn bản nháp; chỉ trả về cho người có `support_ticket:read` trong cùng org, ghi audit, không gửi ra ngoài | `support-tickets.test.ts`, `authz-matrix.test.ts` (CI integration) |
| `critical_infrastructure` | `release.sh` kiểm image khớp manifest (#265) | `tests/deploy/test_release.sh` (32 ca) trong CI. Runbook A7 dry-run |
| `destructive_or_incompatible_database_migration` | **Không**: `0047` chỉ thêm bảng | Image 0.8 không dùng bảng mới (§7) |
| `payment_or_billing` | Không | — |

Comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục ở bảng trên**, gồm việc lưu patch của agent vào DB. Approval này **không** bật cờ nào. Nếu Owner đánh giá khác thì không comment, và báo Claude.

**Branch protection (G-04):** vẫn `NOT_ENFORCED`. Bù bằng `main-guard`, chỉ phát hiện sau khi push.

## 7. Kế hoạch rollback

1. **Trước deploy:** `release.sh` backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env` (bản 0.8), rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail):
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Quay về image 0.8 (`7b7bdec`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:aa334b45fee0c55c3a479d5be6c1ed4d8187793966d956aa5e32baac904dd7c0`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:047f665bb359ba7a2f5055a450a516a6de734c1c5a23473920b3587b70593d99`.
4. **Không** chạy `migrate down`. Bảng `run_patch_proposals` (`0047`) ở lại; code 0.8 không đọc hay ghi bảng này. `deploy.sh --rollback` không chạy migration. Khả năng image cũ chạy trên schema mới chỉ đối chiếu bằng đọc code, chưa chạy thử với Docker (`UNVERIFIED`, KI-013).
5. Nếu lỗi dữ liệu: khôi phục backup bằng `restore.sh` vào DB rỗng (Owner quyết).
6. Worker từ xa trên VPS runner không cần làm gì: request/response của Worker API ở 0.8 và 0.9.0 giống nhau.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest. Sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Cách kiểm lại: chạy lệnh dưới (cần `pnpm build:packages`; `--out` phải là thư mục rỗng trong repo), rồi so dòng `manifest_digest=`. Claude đã chạy ngày 20/12 và ra đúng digest này.
```bash
pnpm release:dossier --repo residoken-wq/aidevteam --version 0.9.0 --sha 03e2df3b263623d6fea23adca78c64547ae9574c --prev-sha 7b7bdec441e681f1f61ce010728609582e5c1dff --out <thư mục rỗng trong repo>
```

Mong đợi: `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha` (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 50563085266 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Tối đa 1 lô/khung, 2 lô/ngày/project | ⏳ Owner xác nhận ở A0 (khung 14:00 20/12) |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.3 | ✅ |
| G-08 | Cờ trong `app.env` khớp bảng §2 (chỉ cờ nấc 1–2) | ⏳ runbook A5 + `release.sh` |
| G-09 | Manifest đã đăng ký vào `release_manifests` trước khi Owner comment | ⏳ runbook A8 |
| G-10 | Owner duyệt mục rủi ro cao §6.1 + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-11 | Backup trước deploy có checksum | ⏳ `release.sh` |
| G-12 | Không có lượt chạy `remote_coding` đang `QUEUED`/`RUNNING` lúc C1 | ⏳ runbook A9 |
| G-13 | `release.sh --manifest` in `Manifest OK (release_version=0.9.0, target_sha=03e2df3…)` | ⏳ runbook A7/C1 |

**Kết luận:** sẵn sàng cho Owner duyệt. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Còn từ 0.8 | Bản ghi quyết định nấc 2 (D-2026-12-14-03) chưa có trong `DECISION_LOG.md` |
| Mới | Patch của agent lưu trong DB; bộ che secret là heuristic, có thể sót. Chỉ người có `run:read` trong cùng org xem được |
| Mới | Trạng thái hợp đồng `stale` gần như không xảy ra qua giao diện, vì trigger `0026` đưa hợp đồng đã sửa về `pending` (`docs/ux/CONTRACT_LIFECYCLE.md`). Không phải lỗi; ghi để UAT không tìm ca `stale` |
| Mới | Khoá giao việc `remote_coding` chưa có E2E trên trình duyệt (seed E2E không có worker `remote_coding`); đang bổ sung ở E2E-14, thuộc 0.9.1 |
| Mới | Đồng bộ repo từ GitHub App chưa thử với installation thật trên production; UAT kiểm |
| Mới | Code giao diện do AI viết. Đã qua E2E, nhưng chưa có người dùng mới thật thử trên production |

Chi tiết: `docs/governance/RISKS.md`.
