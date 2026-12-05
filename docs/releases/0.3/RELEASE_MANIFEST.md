# Release 0.3: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 05/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.2 §4). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.3.0` | — |
| Thời điểm production dự kiến | **06/12/2026 14:00 (+07)**, train kế tiếp | Policy 1.0.2: `one_manifest_per_project_per_day`. Ngày 05/12 đã có lô Release 0.2 (D-2026-12-05-04), nên 0.3 **không** deploy trong ngày 05/12 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `0c31870baade43123a206dbe6c6dce6d0e72d9d3` (`main` sau PR #120) | **FROZEN 05/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:7493203cd9afcd398fe89bdc48335a5a2d81a8d9b8b38613394c7121a1dcf8a7` | build-image run 47507033582 (push `main`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:6e0d7834bb259da3e64d3107f094215401cb18d694c33ae4df1f41d1b1eb838a` | build-image run 47507033582 (push `main`) |
| `pipeline_run_id` | `47507033606` (ci) · `47507033582` (build-image) | FROZEN |
| `release_manifest_digest` | Không ghi trong file này vì sẽ tự thay đổi. Ghi trong mô tả PR và `APPROVAL_RECORD.md` (cách tính ở §8) | — |
| Digest dạng JSON (P6-02, tham khảo) | `sha256:82867d6f3589467e3a572517e678e241aa11a09ea33b6f852211e10de4b08b6a` (`computeReleaseManifestDigest`, `policy_version: "1.0.2"`) | Chưa đăng ký vào bảng `release_manifests`; approval release này dùng digest §8. Hợp nhất hai loại digest: P6-08 |
| Bản đang chạy production | Release 0.2, `0602ce1`, api `sha256:95bb6fcd…`, web `sha256:df131928…` | Bản để rollback |
| Policy áp dụng | **Release Policy v1.0.2** (có hiệu lực 05/12/2026, D-2026-12-05-07) | Release đầu tiên theo 1.0.2 |

## 2. Phạm vi: những gì thay đổi so với 0.2

Backlog (`pnpm progress`, 05/12): 71/111 task; Phase 6 4/12.

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Bật, chỉ đọc** | Approval Center hiện thẻ "release chờ duyệt" từ bảng `release_manifests` (OPS-05); trang `/inbox` của Owner (OPS-05). Cả hai **chỉ hiển thị** và deep-link tới PR (O-07) | Hoạt động. Trên production bảng `release_manifests` còn rỗng, nên hai trang hiện trạng thái trống |
| **Bật, nội bộ api** | API nạp policy `policies/approval-policy.yaml` **1.0.2** có sẵn trong image (P6-01); evaluator fail closed với phiên bản khác. Log khởi động in `policy_loaded version=1.0.2` | Không có hành vi ra ngoài |
| **Có sẵn, chỉ qua CLI của operator** | Release manifest bất biến có digest xác định (P6-02, `admin release manifest …`) | Không ai chạy thì không có dữ liệu |
| **Tắt mặc định bằng cờ** | Xác minh comment `/approve-*` thành biên nhận bất biến (P6-05, `RELEASE_APPROVAL_VERIFY_ENABLED`); mọi cờ GitHub/Claude của 0.2 | **Không** đặt `RELEASE_APPROVAL_VERIFY_ENABLED=true`. Bật cần kênh thông báo (policy 1.0.2 `notification_required_before_automated_verification`), hiện `notification_channels: []` |
| **Chỉ ở repo hoặc VPS, không thuộc image** | `scripts/release-dossier.mjs`, `post-release-report.mjs` (OPS-03); `deploy/release.sh` (OPS-04, dùng lần đầu ở release này); tài liệu policy 1.0.2 | Không ảnh hưởng runtime |
| **Không chạy** | process worker, runner cách ly, agy | `deploy/compose.yaml` không đổi, vẫn chỉ `api`, `web` |

Biến môi trường mới trong `.env.example`, đều tuỳ chọn: `APPROVAL_POLICY_FILE` (để trống = dùng file trong image), `APPROVAL_REPO`, `RELEASE_APPROVAL_VERIFY_ENABLED`, `RELEASE_APPROVER_GITHUB_IDS`. Không cần thêm biến nào vào `app.env` để chạy 0.3.

Bật bất kỳ cờ nào ở hàng "tắt" là quyết định riêng của Owner, không nằm trong approval này.

## 3. PR merge từ 0.2 (`0602ce1`) tới `target_sha`

| PR | Nội dung |
|---|---|
| #107 | [P6-01] Nạp policy theo phiên bản, evaluator fail closed |
| #110, #111 | [P6-02] Release manifest bất biến, digest xác định |
| #113 | [P6-05] Xác minh comment `/approve-*` thành biên nhận bất biến (tắt mặc định) |
| #115 | [OPS-03] Script hồ sơ release và báo cáo sau release |
| #116 | [OPS-04] `deploy/release.sh` một lệnh cho operator |
| #119 | [OPS-05] Release chờ duyệt trong Approval Center, trang `/inbox` |
| #120 | [P6-01] Kích hoạt policy v1.0.2, evaluator hỗ trợ 1.0.2 |
| #105, #109 | Hồ sơ Release 0.2 (manifest, runbook, báo cáo sau release) |
| #106, #108, #112, #114, #117, #118 | Governance, backlog, quyết định train 14:00 + 2FA, bản nháp policy 1.0.2 |

- **Owner merge:** mọi PR, mỗi PR sau khi Owner đồng ý trong phiên.
- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script deploy/release/smoke/backup/filter, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, script, integration, backup/restore | 47507033606 | ✅ success |
| `build-image`: `build (api)`, `build (web)`, push GHCR | 47507033582 | ✅ success |
| `e2e` | 47506197724 (PR #120) | ✅ success |

Ghi chú về E2E: push lên `main` không chạy E2E (D-2026-12-04-01). E2E chạy trên PR #120, là PR cuối cùng trước `target_sha`; `0c31870` là merge của chính PR đó vào `ccd9477`, không có commit nào khác chen vào.

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| 0031 `release_manifests` | Bảng `release_manifests` (bất biến: trigger chặn UPDATE/DELETE/TRUNCATE), index | Thêm (additive) |
| 0032 `release_approval_receipts` | `release_approvals` thêm 4 cột **NOT NULL** (`project_id`, `manifest_id`, `source_comment_id`, `source_repo_id`) + FK + UNIQUE; bảng `release_approval_verifications` | Thêm, **có điều kiện** |

**Điều kiện của 0032:** thêm cột `NOT NULL` không có default chỉ chạy được khi `release_approvals` **rỗng**. Release 0.1/0.2 ghi approval vào file `APPROVAL_RECORD.md`, không ghi DB, và Approval Center chỉ đọc (O-07), nên bảng dự kiến rỗng. Runbook bước A5 kiểm tra `count = 0` **trước** khi chạy. Nếu khác 0 thì dừng, không deploy.

Thứ tự trên production (do `release.sh` làm):
- **Backup → `migrate up` bằng image api mới → deploy.** Image mới không phục vụ khi DB chưa migrate (`/health/ready` trả 503).
- **Image 0.2 vẫn chạy được trên DB đã lên 0032.** Readiness chấp nhận DB mới hơn image ("DB ahead of the build → ok"). 0031 tạo bảng mới; 0032 thêm cột vào `release_approvals`, bảng mà 0.2 không ghi. Vì vậy rollback chỉ cần quay image, **không** chạy `migrate down`.
- Chạy image 0.2 trên schema 0032 với Docker thật: `UNVERIFIED`. Đối chiếu bằng đọc code.

## 6. Gate theo policy 1.0.2

`release_train.required_gates` (trước deploy) và `post_deploy_gates` (sau deploy):

| Gate | Bằng chứng cho 0.3 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07, cờ tắt). Thay bằng QA của Claude từng PR + Owner đồng ý merge từng PR. Đây là cách làm của 0.1/0.2; Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này cho 0.3 | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` (E-1a) | §4 | ✅ |
| `deploy_dry_run_passed` (E-1b) | Runbook A6: `release.sh --dry-run` | ⏳ operator |
| `pre_deploy_backup_taken` (E-1c) | `release.sh` bước 4, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | File này + §8 | ✅ |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` (E-1d) | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` (E-2) | UAT trên production sau deploy, rồi `/approve-uat <digest>` | ⏳ sau deploy |

**High-risk triggers (policy 1.0.2):** Claude đánh giá:
- không có trigger nào ở trạng thái hoạt động;
- code xác minh approval (P6-05) có trong image nhưng tắt bằng cờ;
- 0032 chỉ thêm cột, có kiểm tra bảng rỗng trước khi chạy;
- không đổi auth, RBAC, secret hay dữ liệu production.

Nếu Owner đánh giá khác thì không comment `/approve-production`, và báo Claude.

**Branch protection (G-04):** vẫn `DEFINED – NOT ENFORCED`. Bù bằng `main-guard` phát hiện sau push.

## 7. Kế hoạch rollback

1. **Trước migrate:** `release.sh` bước 4 backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env`, tức bản 0.2, rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail):
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Lệnh này quay về image 0.2 (`0602ce1`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:95bb6fcd49f777bb29782b7f9a7149060c373f98529167f19b3448c206fa4bf8`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:df131928a033bae31ff24cbdc5af297442e990134f50c2375e03b54904771060`.

   Schema giữ nguyên ở 0032 (§5).
4. **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, khôi phục backup bước 1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định chuyển DB.

## 8. Digest của manifest

Cách tính giống 0.1/0.2: SHA-256 của file này tại commit head của PR manifest.
```bash
printf 'sha256:%s\n' "$(git show <manifest_pr_head_sha>:docs/releases/0.3/RELEASE_MANIFEST.md | sha256sum | cut -d' ' -f1)"
```

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 47507033582 |
| G-04 | Branch protection | ❌ `DEFINED – NOT ENFORCED`; bù bằng `main-guard` |
| G-05 | Không quá 1 lô/ngày/project | ✅ khi deploy ngày 06/12 trở đi; ❌ nếu deploy ngày 05/12 |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ file này |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.2 | ✅ |
| G-08 | `release_approvals` rỗng trước 0032 | ⏳ runbook A5 |
| G-09 | Owner `/approve-production <digest>` đúng digest, còn trong TTL lúc deploy | ⏳ chờ Owner |
| G-10 | Backup trước migrate có checksum | ⏳ `release.sh` bước 4 |

**Kết luận:** sẵn sàng cho Owner duyệt vào train 06/12/2026 14:00. Thứ tự thao tác ở `PRODUCTION_RUNBOOK.md` trong cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Mới | `release.sh` dùng lần đầu trên VPS thật. Đã test tự động 15 case (CI), chưa chạy thật: `UNVERIFIED` tới khi dry-run A6 pass |

Chi tiết: `docs/governance/RISKS.md`.
