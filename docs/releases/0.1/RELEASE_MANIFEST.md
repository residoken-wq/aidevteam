# Release 0.1 — Release manifest (FREEZE 02/12)

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 02/12/2026 (Asia/Ho_Chi_Minh, feature freeze) · Người soạn: Claude (AI, không phải người duyệt).
> Đây **không** phải approval. Owner chọn `target_sha` = `main` tại freeze (D-2026-12-02-01) và quyết định **không dùng staging** (D-2026-12-02-02) — các gate bị thay thế ghi trong `EXCEPTION_RELEASE_0.1.md`, **có hiệu lực khi Owner ký**. Owner comment `/approve-production <digest>` trên PR manifest (CLAUDE.md §5.5). Thay đổi SHA/image/manifest làm approval hết hiệu lực.
> Không có giá trị secret nào trong file này.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.1.0` | — |
| Ngày production dự kiến | 05/12/2026 | OWNER APPROVED (D-OWN, CLAUDE.md §4) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `699365c76c31a07d6237cec5715e0774b7406ec3` (`main` sau PR #82) | **FROZEN 02/12** (D-2026-12-02-01) |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d` | build-image run 46627477498 (push `main`, tag `sha-699365c…`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:bcefbe31966c884ae4ba25a8d5f55cd421a45504a80a26c1b66f872ae2d2c153` | build-image run 46627477498 (push `main`, tag `sha-699365c…`) |
| `pipeline_run_id` | `46627477499` (ci) / `46627477498` (build-image) | FROZEN |
| `release_manifest_digest` | Chưa tính — xem §8 | **CHƯA CÓ** |
| Policy áp dụng | Release Policy v1.0.1 (đang hiệu lực) — `docs/operations/RELEASE_POLICY.md` + `policies/approval-policy.yaml` (có trong repo từ 27/11). v1.0.1 đòi protected environment (không có trên gói, O-01) → production fail closed cho tới khi có v1.0.2 hoặc ngoại lệ (B-06) | B-01 **ĐÃ GIẢM**, còn B-06 |

## 2. Phạm vi (CLAUDE.md §5.2)

Backlog `pnpm progress` ngày 02/12/2026: **Release 0.1: 6/6 Phase, 31/31 task (100%)**; toàn backlog 61/111.

**Khác bản nháp 27/11:** `target_sha` là `main` tại freeze, nên ảnh gồm cả code merge sau 27/11 (PR #28–#82, §3b). Phân loại:

| Nhóm | Ví dụ | Trạng thái khi deploy |
|---|---|---|
| **Bật — UI/API thêm vào, đã review và có E2E** | role editor (P2-04), org chart (P2-06), app shell (P2-01), profile/a11y (P2-11), binding rules (P2-09), project access (P2-13), planning (P3-01), dependency (P3-03), task contract (P3-06), activity (P3-07), search/stats (P3-08), run center (P3-09), Kanban drawer (P3-04), trang GitHub của project chỉ đọc (P5-11, rỗng khi chưa có dữ liệu) | Hoạt động |
| **Tắt mặc định bằng cấu hình** | mock worker (`MOCK_WORKER_ENABLED=false`), Claude Manager (`CLAUDE_MANAGER_ENABLED=false`), webhook GitHub (`GITHUB_WEBHOOK_ENABLED` trống = tắt, route trả 404), sync GitHub (`GITHUB_SYNC_ENABLED`, chỉ ở process worker) | Tắt — **không** đặt các biến này trong `/etc/aidevteam/app.env` cho 0.1 |
| **Không chạy trong 0.1** | process worker (`worker-main`), runner cách ly (P4-06, cần VPS riêng), adapter coding (P4-10, chưa nối), hợp đồng agy (P4-11, chỉ mock) | `deploy/compose.yaml` chỉ có service `api`, `web` |

| Hạng mục §5.2 | Task | PR |
|---|---|---|
| Repo skeleton, CI (lint, typecheck, test, SCA) | P1-01, P1-02, P1-09 | #3, #2, #24 |
| Đăng nhập GitHub OAuth (ADR-005) + RBAC default deny | P1-05G, P1-06 | #5, #6 |
| DB schema + migration có rollback, audit append-only | P1-04, P1-08 | #4 |
| Secret reference (không lưu plaintext) | P1-07 | #7 |
| Org / agent / provider account / worker / project CRUD | P2-03, P2-05, P2-07, P2-08, P2-10 | #15, #16, #13, #14, #12 |
| Task CRUD, trạng thái, Kanban cơ bản | P3-02, P3-04 | #17 |
| Dispatch tới mock worker, xem log/run | P4-01, P4-03, P4-07 | #19 |
| Dashboard tổng quan dữ liệu thật | P2-02 | #20 |
| Approval Center chỉ đọc (O-07) | P6-06 | #23 |
| Health probe, backup/restore cơ bản | P1-10, P1-11 | #10, #11 |
| E2E trình duyệt trong CI | QA-01 | #21 |
| Tài liệu Phase 0, runbook agent | P0, AGY | #1, #8, #9, #18 |

**Ngoài phạm vi 0.1** (để sau): Phase 5 claude-review loop, approval service xác minh comment (P6-05/P6-08), worker thật/AGY, role editor (P2-04), org chart kéo thả (P2-06), UI audit log (S-11), CSKH, Docs/Codex.
**Ràng buộc:** Control Center 0.1 không điều khiển release sản phẩm khác và không giữ production secret của HULA/TDCX hay sản phẩm khác.

## 3. Danh sách PR đã merge vào `main`

| PR | Ngày merge | Merge commit | Nội dung |
|---|---|---|---|
| #1 | 25/11 | `58c935b` | [P0-AGY] CLAUDE.md + prompt pack |
| #2 | 25/11 | `2503dc4` | [P1-09] build image GHCR + deploy theo digest |
| #3 | 25/11 | `689ee63` | [P1-01] monorepo skeleton |
| #4 | 26/11 | `c3ad568` | [P1-04][P1-08] schema, migration up/down, audit append-only |
| #5 | 26/11 | `a415d84` | [P1-05G] GitHub OAuth + PKCE, allowlist, session phía server |
| #6 | 26/11 | `8308077` | [P1-06] RBAC default deny, 3 role, rate limit đăng nhập |
| #7 | 26/11 | `bf9f7ac` | [P1-07] secret_ref + redact |
| #8 | 26/11 | `faaf775` | [P0] baseline Phase 0 |
| #9 | 26/11 | `7e22569` | [P0] phiếu ký baseline |
| #10 | 26/11 | `7ce3542` | [P1-10] health/readiness |
| #11 | 26/11 | `92a359f` | [P1-11] backup/restore có test |
| #12 | 26/11 | `b943d7f` | [P2-10] project CRUD + E2E |
| #13 | 26/11 | `a6f3a98` | [P2-07] provider account (secret_ref) |
| #14 | 26/11 | `2041193` | [P2-08] worker mock |
| #15 | 26/11 | `1e28acd` | [P2-03] quản trị org (platform admin) |
| #16 | 26/11 | `9a58b22` | [P2-05] agent + sơ đồ báo cáo |
| #17 | 27/11 | `e357794` | [P3-02][P3-04] task + Kanban |
| #18 | 27/11 | `ebdcce2` | runbook AGY, task card, báo cáo tiến độ |
| #19 | 27/11 | `b00854b` | [P4-01/03/07] mock dispatch |
| #20 | 27/11 | `2c90d9e` | [P2-02] dashboard |
| #21 | 27/11 | `9480dd0` | [QA-01] E2E trong CI; sửa session E2E và kéo thả Kanban |
| #23 | 27/11 | `396b0e8` | [P6-06] Approval Center chỉ đọc |
| #24 | 27/11 | `055007d` | [P1-09] secret scan, SCA, định nghĩa branch protection |

### 3b. PR merge sau bản nháp (27/11 → 02/12)

#28–#82 (trừ PR nháp đã đóng). Danh sách đầy đủ: `gh pr list --state merged` — tiêu đề có Task ID. Gồm Phase 2 còn lại (#29, #30, #33, #36, #37, #41, #42), Phase 1 bổ sung (#34, #38, #39), Phase 3 (#44–#52, #54), Phase 4 (#56–#58, #62, #63, #66, #68, #69, #72), Phase 5 (#75, #78, #81), staging stack OPS-01 (#61), sửa flaky + 2 bug UI (#76), vá SCA `cross-spawn` (#77), tài liệu/backlog (#28, #31, #32, #35, #40, #43, #53, #55, #59, #60, #64, #65, #67, #70, #71, #73, #74, #79, #80, #82). Mọi PR merge sau khi người dùng phiên đồng ý từng PR.

PR #22, #25, #26: PR nháp kiểm tra ngược (cố ý làm FAIL), **đã đóng, không merge**.
Mọi PR được merge sau khi người dùng phiên đồng ý (D-2026-11-25-03). Review của Claude/bot **không** tính là approval (CLAUDE.md §2 quy tắc 6) — xem R-21.

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả |
|---|---|---|
| `ci` / `ci` (secret scan gitleaks, hygiene, deploy + runner script test, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, script, integration, backup/restore) | 46627477499 | ✅ success |
| `ci` / `e2e` (25 file Playwright) | 46627477499 | ✅ success |
| `build-image` / `build (api)`, `build (web)` | 46627477498 | ✅ success, push GHCR |

Bằng chứng kiểm tra ngược (chứng minh gate biết FAIL): E2E run 45986565988 · SCA run 45990024360 · secret scan run 45990180141.

## 5. Migration

| Thứ tự | Migration | Ghi chú |
|---|---|---|
| 0001 | `init` | users, orgs, roles, sessions, audit append-only, `release_approvals` append-only (có `environment`) |
| 0002–0006 | auth/RBAC, rate limit, projects, provider accounts, workers | theo PR #4–#14 |
| 0007 | `platform_admins` | P2-03 |
| 0008 | `agents` | P2-05 |
| 0009 | `tasks` + trigger trạng thái | P3-02 |
| 0010 | `agent_runs` + trigger trạng thái | P4-01 |
| 0011–0017 | provider license, project assignments, planning, dependencies, task contract, agent assignment, task activity | Phase 2–3 |
| 0018–0021 | run queue, worktree leases, worker leases, run retries | Phase 4 |
| 0022–0023 | `provider_usage` (+ coding) | P4-09, P4-10 |
| 0024–0025 | `github_webhook_deliveries`, GitHub sync | P5-02, P5-03 |

- Mọi migration có cặp up/down, được integration test chạy hai chiều.
- **Production lần đầu:** DB trống → chạy `migrate up` toàn bộ **trước** khi khởi động image (`/health/ready` trả 503 khi schema lệch — CICD.md §4).
- Rollback migration xóa dữ liệu và bị chặn khi `NODE_ENV=production`. Rollback release 0.1 = quay image, **không** chạy `migrate down` trên production (xem §7).

## 6. Bằng chứng staging / UAT

| Hạng mục | Trạng thái |
|---|---|
| Staging | **Không dùng** — D-2026-12-02-02; thay thế bằng biện pháp ở `EXCEPTION_RELEASE_0.1.md` (E-1), **chờ Owner ký** |
| E2E trên `target_sha` | ✅ CI run 46627477499 (25 file, trên code build từ đúng SHA; không phải trên image đã deploy) |
| UAT ký bởi `residoken-wq` | **Sau deploy, trên production**, trước khi đưa vào dùng (E-2) — checklist `UAT_CHECKLIST.md` |

## 7. Kế hoạch rollback

1. **Trước deploy:** backup DB production bằng `deploy/backup.sh`, ghi tên file + checksum vào post-release report (không ghi secret).
2. **Health check lỗi khi deploy:** `deploy.sh` tự quay về `release.prev.env` và thoát mã 1.
3. **Rollback chủ động:** `sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready` (CICD.md §4).
4. **Release đầu tiên** chưa có bản trước, nên `--rollback` không có gì để quay về. Production chưa có dữ liệu thật → rollback = **dừng stack** (dữ liệu DB giữ nguyên, backup bước 1 để khôi phục nếu cần):
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml down
   ```
   Tên file env theo `deploy.sh` (`HOST_ENV`, file release hiện hành) — người vận hành đối chiếu với file thực tế trong `/opt/aidevteam` trước khi chạy (**UNVERIFIED**, chưa chạy với Docker thật). Owner chấp nhận phương án khi ký E-5.
5. **Không** chạy `migrate down` trên production; lỗi schema → khôi phục từ backup.

## 8. Digest của manifest (`release_manifest_digest`)

Đề xuất (cần đối chiếu với Release Policy khi có file — **UNVERIFIED**): digest = SHA-256 của file manifest **cuối** tại commit PR manifest, định dạng `sha256:<64 hex>` (khớp ràng buộc cột `release_approvals.release_manifest_digest`). Digest không ghi trong chính file (sẽ tự thay đổi), mà ghi trong mô tả PR manifest và `APPROVAL_RECORD.md`.

```bash
printf 'sha256:%s\n' "$(git show <manifest_pr_head_sha>:docs/releases/0.1/RELEASE_MANIFEST.md | sha256sum | cut -d' ' -f1)"
```

## 9. Go/No-Go theo checkpoint (CLAUDE.md §5.4, §5.5)

> Cập nhật 02/12: G-02, G-03 thay bằng E-1, E-2 (chờ Owner ký `EXCEPTION_RELEASE_0.1.md`). Cột trạng thái cũ (27/11) giữ để đối chiếu.

| # | Điều kiện | Hạn | Trạng thái 27/11 |
|---|---|---|---|
| G-01 | Phạm vi §5.2 có PR đã review | 02/12 | ✅ 31/31 task merged |
| G-02 | Staging chạy, E2E phạm vi 0.1 pass trên staging | 03/12 | ❌ staging `CHƯA CẤU HÌNH` |
| G-03 | UAT ký bởi `residoken-wq` | 03/12 | ❌ chưa làm |
| G-04 | GitHub Pro + branch protection `main` bật | 04/12 | ❌ `DEFINED – NOT ENFORCED (plan: free)` |
| G-05 | v1.0.2 xác nhận **hoặc** Owner ký ngoại lệ bằng văn bản cho 0.1 | 04/12 | ❌ (27/11) → ✅ 02/12: Owner ký `EXCEPTION_RELEASE_0.1.md` E-1…E-5 (D-2026-12-02-06) |
| G-06 | Manifest cuối có SHA, digest, rollback plan | 04/12 | 🟡 bản nháp này |
| G-07 | OAuth App production đăng ký, callback đúng domain | trước deploy | ❌ `CHƯA CẤU HÌNH` — runbook A1 |
| G-08 | `ttl_minutes` có giá trị (đang `null` → **chặn deploy**, D-OWN-10) | 04/12 | ❌ (27/11) → ✅ 02/12: 120 phút (D-2026-12-02-07) |
| G-09 | Owner duyệt đúng SHA + digest (`/approve-uat`, `/approve-production`) | 05/12 | ❌ chưa tới bước |

### Blocker

| ID | Blocker | Ai xử lý |
|---|---|---|
| B-01 | ~~Release Policy v1.0.1 và `approval-policy.yaml` `SOURCE_MISSING`~~ → **v1.0.1 đã vào repo 27/11** (SOURCE_INVENTORY); 9 trường approval record đã đối chiếu (`APPROVAL_RECORD.md` §1). **Còn:** file v1.0.2 vẫn `SOURCE_MISSING` (gộp vào B-06) | Owner (v1.0.2) |
| B-02 | Staging + domain production/staging `CHƯA CẤU HÌNH` | Owner |
| B-03 | OAuth App chưa đăng ký | Owner |
| B-04 | `ttl_minutes = null` chặn deploy | Owner (D-OWN-10) |
| B-05 | GitHub Pro + branch protection | Owner |
| B-06 | v1.0.2 chưa xác nhận / chưa có ngoại lệ bằng văn bản | Owner |

**Kết luận hiện tại (27/11): code-complete; release production `NO_GO` cho tới khi B-01…B-06 được xử lý.** Chưa đề xuất dời ngày — còn 6 ngày tới hạn 04/12; nếu B-02 chưa xong vào 02/12 thì UAT 03/12 không kịp → đề xuất dời.

## 9b. Runbook

Thứ tự thao tác production: `PRODUCTION_RUNBOOK.md` (chuẩn bị GitHub/VPS → migrate trước → dry-run → `/approve-production` → deploy → UAT → ghi nhận; rollback).

## 10. Rủi ro còn mở liên quan release

R-11/R-24 (Owner chưa bật 2FA; token `gh` của Owner trên máy điều phối), R-19 (chưa có branch protection), R-21 (một người vừa review vừa đồng ý merge), R-23 (platform admin; D-2026-11-26-13 chờ ký), R-25 (agent sửa guard). Chi tiết: `docs/governance/RISKS.md`.
