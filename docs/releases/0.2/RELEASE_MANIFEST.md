# Release 0.2: Release manifest (chốt 05/12/2026)

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 05/12/2026 lúc 12:00 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> Owner yêu cầu release lúc **14:00 ngày 05/12/2026** ("14h hôm nay release version mới").
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.2.0` | — |
| Thời điểm production dự kiến | 05/12/2026 14:00 (+07) | Owner yêu cầu trong phiên |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `0602ce1afe40ea2c9e6f71f8b48c15df566a94a2` (`main` sau PR #104) | **FROZEN 05/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:95bb6fcd49f777bb29782b7f9a7149060c373f98529167f19b3448c206fa4bf8` | build-image run 47461651268 (push `main`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:df131928a033bae31ff24cbdc5af297442e990134f50c2375e03b54904771060` | build-image run 47461651268 (push `main`) |
| `pipeline_run_id` | `47461651176` (ci) · `47461651268` (build-image) · `47461651260` (main-guard) | FROZEN |
| `release_manifest_digest` | Không ghi trong file này vì sẽ tự thay đổi. Ghi trong mô tả PR và `APPROVAL_RECORD.md` (cách tính ở §8) | — |
| Bản đang chạy production | Release 0.1, `699365c`, api `sha256:98645c3a…`, web `sha256:bcefbe31…` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.1. Production bỏ staging theo D-2026-12-02-03; biện pháp bù ở §6 | Owner duyệt khi comment `/approve-production` |

## 2. Phạm vi: những gì thay đổi so với 0.1

Theo backlog `pnpm progress` ngày 05/12: toàn backlog 68/111 task; Phase 5 xong 11/11.

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Bật, chỉ đọc hoặc chỉ dữ liệu nội bộ** | Duyệt task contract (P5-04, phần duyệt); quy ước branch/PR và mục PR trên trang task (P5-05, rỗng khi chưa có dữ liệu GitHub); trạng thái vòng review → sửa trên trang task (P5-08) | Hoạt động |
| **Tắt mặc định bằng cờ** | Tạo issue GitHub (`GITHUB_ISSUES_ENABLED`); Claude review PR (`CLAUDE_PR_REVIEW_ENABLED`, cần thêm `CLAUDE_MANAGER_ENABLED`); đăng check `claude-review` (`GITHUB_CHECKS_PUBLISH_ENABLED`); reconcile GitHub App (`GITHUB_RECONCILE_ENABLED`); webhook, sync, mock worker như 0.1 | **Không** đặt các biến này trong `/etc/aidevteam/app.env`. Khi tắt, giao diện ẩn nút và không có lời gọi ra GitHub hay Claude |
| **Chỉ ở CI hoặc VPS, không thuộc image** | `main-guard`, `ruleset-evidence`, lọc job CI (P5-09/P5-10); script `deploy/smoke.sh`; mã hoá backup ngoài VPS (OPS-02) | Không ảnh hưởng runtime |
| **Không chạy** | process worker, runner cách ly, adapter coding, agy | `deploy/compose.yaml` vẫn chỉ có `api`, `web` |

Bật bất kỳ cờ nào ở hàng "tắt" là quyết định riêng của Owner, không nằm trong approval này.

## 3. PR merge từ 0.1 (`699365c`) tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #83, #84, #85, #86, #87, #89 | 02–04/12 | Hồ sơ Release 0.1 (manifest, runbook, ngoại lệ, post-release, approval record) |
| #88 | 04/12 | [P5-03] GitHub App client + reconcile định kỳ (tắt mặc định) |
| #90 | 04/12 | [OPS-01] PostgreSQL production + cron backup hằng ngày (tài liệu) |
| #91 | 04/12 | [P5-04] Duyệt task contract, tạo issue GitHub (tắt mặc định) |
| #93 | 04/12 | [P5-05] Quy ước branch, gắn PR ↔ task |
| #95 | 04/12 | [P5-06] Claude review PR, verdict do server quyết định (tắt mặc định) |
| #97 | 04/12 | [OPS-02] Bản sao backup mã hoá ngoài VPS (script) |
| #98 | 04/12 | [P5-07] Đăng check `claude-review`, ghim App nguồn (tắt mặc định) |
| #99 | 04/12 | [P5-08] Vòng review → sửa có trần, escalation |
| #100 | 04/12 | [P5-09] CI chạy E2E/build theo thay đổi; smoke chạy tay |
| #103 | 05/12 | [P5-10] `main-guard`, công cụ bằng chứng ruleset |
| #92, #94, #96, #101, #102, #104 | 04–05/12 | Backlog, quyết định, chính sách tự merge, báo cáo Phase 5 |

- **Owner merge:** mọi PR có code, CI, migration hay governance, mỗi PR sau khi Owner đồng ý.
- **Claude tự merge:** chỉ #104 (báo cáo + backlog), theo `SELF_MERGE_POLICY.md` (D-2026-12-04-05).
- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script deploy/smoke/backup/filter, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, script, integration, backup/restore | 47461651176 | ✅ success |
| `build-image`: `build (api)`, `build (web)`, push GHCR | 47461651268 | ✅ success |
| `main-guard`: `OK 0602ce1 PR #104` | 47461651260 | ✅ success |
| `e2e` | 47459591694 (PR #103) | ✅ success |

Ghi chú về E2E:
- Push lên `main` không chạy E2E (D-2026-12-04-01). Lần E2E gần nhất trên mã ứng dụng là ở PR #103, head `01cdd9c`, cha trực tiếp của merge `d0ffd87`.
- Sau đó chỉ có #104 (tài liệu và backlog) được merge, không đổi `apps/**` hay `packages/**`. Vì vậy mã ứng dụng của `target_sha` giống hệt mã đã qua E2E.

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| 0026 `task_contract_approval_issue` | cột duyệt contract + trigger xoá duyệt khi sửa contract; bảng liên kết issue | Thêm (additive) |
| 0027 `task_pull_requests` | `github_pull_requests.head_repo_id`; bảng `task_pull_requests` | Thêm |
| 0028 `pr_reviews` | bảng review PR | Thêm |
| 0029 `pr_review_publication` | cột đăng check trên `pr_reviews` | Thêm |
| 0030 `fix_loop` | `agent_runs.fix_review_id`; bảng `fix_loop_escalations`; unique/partial unique | Thêm |

Thứ tự trên production:
- **Backup trước → `migrate up` bằng image api mới → deploy.**
- Image mới không phục vụ khi DB chưa migrate: `/health/ready` trả 503.
- **Image 0.1 vẫn chạy được trên DB đã lên 0030.** Readiness chấp nhận DB mới hơn image (`apps/api/src/health/health.service.ts`: "DB ahead of the build → ok"), và 0026–0030 chỉ thêm, không đổi hay xoá cột 0.1 dùng. Vì vậy rollback chỉ cần quay image, **không** chạy `migrate down`.
- Chưa thử chạy image 0.1 trên schema 0030 với Docker thật: `UNVERIFIED`. Đối chiếu bằng đọc code.

## 6. Biện pháp bù cho gate không áp dụng (D-2026-12-02-03)

Policy v1.0.1 liệt kê các gate dưới đây. Theo D-2026-12-02-03, mỗi release ghi ngoại lệ trong manifest. **Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận các biện pháp bù dưới đây cho Release 0.2.**

| Gate v1.0.1 | Biện pháp bù cho 0.2 |
|---|---|
| `staging_verified` | Không có staging (D-2026-12-02-03). Thay bằng: E2E trên mã giống hệt (§4); smoke chạy tay sau deploy (runbook E1); backup trước migrate |
| `uat_signed_off` trước production | UAT rút gọn **sau** deploy trên production (runbook E2), như E-2 của 0.1. Ký `/approve-uat <digest>` sau khi kiểm tra |
| `claude_review_status_passed` | Không dùng: check `claude-review` đang tắt. Code đã qua QA của Claude và Owner merge từng PR |
| Protected environment có required reviewer | Không dùng (O-01). Duyệt bằng comment `/approve-production` + đối chiếu ID số, digest và TTL 120 phút (D-2026-12-02-07) |
| Branch protection (G-04) | `DEFINED – NOT ENFORCED`. Có `main-guard` phát hiện sau push; 3 lần chạy đều OK |

## 7. Kế hoạch rollback

1. **Trước migrate:** backup DB bằng `/opt/aidevteam/backup.sh`, ghi tên file + checksum (runbook C1).
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env`, tức bản 0.1, rồi thoát mã 1.
3. **Rollback chủ động:**
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
   ```
   Quay về image 0.1. Schema giữ nguyên ở 0030 (§5).
4. **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, khôi phục backup bước 1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định chuyển DB.

## 8. Digest của manifest

Cách tính giống 0.1: SHA-256 của file này tại commit head của PR manifest.
```bash
printf 'sha256:%s\n' "$(git show <manifest_pr_head_sha>:docs/releases/0.2/RELEASE_MANIFEST.md | sha256sum | cut -d' ' -f1)"
```

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên mã ứng dụng giống hệt (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 47461651268 |
| G-04 | Branch protection | ❌ `DEFINED – NOT ENFORCED`; bù bằng `main-guard` (§6) |
| G-05 | Biện pháp bù cho gate không áp dụng được Owner chấp nhận | ⏳ cùng lúc với `/approve-production` |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ file này |
| G-07 | `ttl_minutes` = 120 | ✅ D-2026-12-02-07 |
| G-08 | Owner `/approve-production <digest>` đúng digest, còn trong TTL lúc deploy | ⏳ chờ Owner |
| G-09 | Backup trước migrate có checksum | ⏳ runbook C1 |

**Kết luận:** sẵn sàng cho Owner duyệt. Thứ tự thao tác ở `PRODUCTION_RUNBOOK.md` trong cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-11, R-24, R-32 | Owner chưa bật 2FA |
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |

Chi tiết: `docs/governance/RISKS.md`.
