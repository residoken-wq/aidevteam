# Release 0.5: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 11/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.3). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API). Claude điền phạm vi, migration, gate và rủi ro. File này không chứa giá trị secret nào.
> Owner chốt 11/12/2026:
> - deploy **khung 14:00 ngày 12/12/2026**;
> - đưa cả chuỗi UX (#206, #207, #208) vào 0.5;
> - form tạo mới để mở sẵn.
>
> Mục tiêu: sau 0.5, Owner đưa project thật `tramdungcamxuc.com` (repo `tdcx`) vào dùng thử (`docs/operations/PROJECT_ONBOARDING.md`).

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.5.0` | — |
| Thời điểm production dự kiến | **12/12/2026, khung 14:00 (+07)**; deploy được từ 13:45 (sớm tối đa 15 phút) | Owner chốt 11/12. Policy 1.0.3: tối đa 1 lô/khung, 2 lô/ngày/project |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `f51c5dece5eb3e1ab72b2224d718a10b825f4eb2` (`main` sau PR #208) | **FROZEN 11/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:6e5848cc292dd9a6dceb939e14ffef803eca71c34b521aa615a62a5c41c178e6` | build-image run 48751585391 (push `main`, head `f51c5de`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:681e05db4b30b31bae77e14db1873f2c0981a3c4619bde25ca4bbf790fde486a` | build-image run 48751585391 |
| Image `notifier`, `worker` | Dùng **cùng image api** (`deploy/compose.yaml`) | Không có image riêng |
| `pipeline_run_id` | `48751585472` (ci) · `48751585391` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.3"`). Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.4, `2c96348`, api `sha256:fff02444…`, web `sha256:c3af543e…` | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.3** | — |

## 2. Phạm vi: những gì thay đổi so với 0.4

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Giao diện mới (toàn bộ web)** | **UX-02 (#206):** design system v2, sidebar nhóm, thanh điều hướng dưới trên mobile, icon.<br>**UX-03 (#207):** mỗi danh sách là một bảng, trên mobile hiển thị thành thẻ; toolbar lọc; nút lưu form dính đáy.<br>**UX-04 (#208):** dashboard "việc cần làm", header có breadcrumb, màn trống có hướng dẫn, form tạo gập được và **mở sẵn** | Hoạt động. Không đổi API |
| **Bật, có ghi dữ liệu** | **P8-UI-02 (#204):** form cấu hình hỗ trợ: tạo/sửa/lưu trữ sản phẩm, thêm/sửa/xoá environment, đăng ký release. Quyền `org_admin`, như API đã có.<br>**P8-08B (#205):** tạo task kỹ thuật từ ticket khi người xác nhận. Cần `support_ticket:read` + `task:write`; ticket loại bảo mật bị từ chối | Hoạt động. Gateway tắt nên không có nguồn ticket mới |
| **Bật, chỉ đọc** | Gợi ý cho ticket: trùng lặp, mức độ, bài KB (P8-07B, #199) | Hoạt động |
| **Quyền mới** | `support_ticket:read`: `maintainer` (và `org_admin`) xem ticket và tạo task từ ticket (D-2026-12-11-01/02, #201). `viewer`, `project_member` không có | Hoạt động |
| **Service mới: `worker`** | `compose.yaml` thêm service `worker` (OPS-09, #203): chạy `dist/worker-main.js` từ image api, không mở port, hardening như api.<br>Worker luôn chạy `WorkerProcess` với **`MockRunner`**: nhận **mọi** run `QUEUED` trong DB và kết thúc `SUCCESS` với tóm tắt `mock run`.<br>Các vòng GitHub/Claude/approval/email trong worker chỉ chạy khi bật cờ tương ứng **và** có key | **Chạy.** Xem §6.1 về thay đổi hành vi dispatch |
| **Mount key GitHub App** | `api` và `worker` gắn `${GITHUB_APP_PRIVATE_KEY_HOST_FILE:-/dev/null}` vào `/run/secrets/github_app_private_key` (OPS-09) | `host.env` để trống thì gắn `/dev/null`. Đặt key là bước onboarding riêng (`docs/operations/GITHUB_APP.md` §6), **không** nằm trong approval này |
| **Script** | `release.sh` tự kiểm thêm 3 cờ `SUPPORT_GATEWAY_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED` (OPS-07, #182) | Có hiệu lực ở lần chạy C1 |
| **Release train 2 khung** | Bảng `release_trains` có cột `train_window`; CLI `--window` (P6-03B, #183); policy 1.0.3 được kích hoạt (#187) | Chỉ qua CLI operator |
| **Chỉ ở contracts (chưa có UI/API riêng)** | Phát hiện trùng ticket, gợi ý mức độ, phản hồi trạng thái, task nháp từ ticket, KB đề xuất, doc artifact, go/no-go evaluator (P8-07A, P8-09A, P8-10A, P8-08A, P9-03A, P9-05A, P9-06A, P10-05A, P8-11A) | P8-07B và P8-08B dùng lại một phần; phần còn lại chưa chạy ở runtime |
| **Tắt bằng cờ, không bật trong 0.5** | `SUPPORT_GATEWAY_ENABLED` (Owner quyết định tắt 08/12); `NOTIFICATION_*`; `RELEASE_APPROVAL_VERIFY_ENABLED`; mọi cờ GitHub/Claude; `MOCK_WORKER_ENABLED` (mock trong api) | Bật bất kỳ cờ nào là quyết định riêng của Owner, **không** nằm trong approval này |
| **Chỉ tài liệu** | Hướng dẫn onboarding project thật (OPS-08, #202), mẫu đánh giá RC (P10-07A, #200), bài học 0.1–0.4 (P10-08A, #190), governance, backlog | Không ảnh hưởng image |

Biến môi trường:
- **Không** cần thêm biến nào vào `app.env` để chạy 0.5.
- `host.env` có thêm `GITHUB_APP_PRIVATE_KEY_HOST_FILE`, để trống được.

## 3. PR merge từ 0.4 (`2c96348`) tới `target_sha`

31 PR, #178–#208 (danh sách trong `manifest.json` → `pull_requests`).

| Nhóm | PR |
|---|---|
| Giao diện | #206 (UX-02), #207 (UX-03), #208 (UX-04), #204 (P8-UI-02) |
| Hỗ trợ khách hàng (api + web) | #199 (P8-07B), #201 (RBAC-1112), #205 (P8-08B) |
| Deploy, script release | #182 (OPS-07), #203 (OPS-09) |
| Policy, release train | #183 (P6-03B), #187 (P6-01c) |
| Contracts (chưa nối UI/API riêng) | #185, #186, #188, #189, #191, #192, #193, #194, #196, #197, #198 |
| Tài liệu, backlog, governance, hồ sơ 0.4 | #178, #179, #180, #181, #184, #190, #195, #200, #202 |

**Cách merge:**
- PR ngày 11/12 (#199–#208): Owner đồng ý merge trong phiên:
  - "merge #199 và #200";
  - "Merge #201 khi CI xanh";
  - "merge khi CI xanh" cho #202–#208.
- Claude merge lần lượt #202–#208. Với mỗi PR, Claude ghép `main` mới nhất vào head, chờ CI xanh trên head đó rồi merge với `--match-head-commit`.
- PR trước 11/12: cách merge ghi trong mô tả từng PR. Claude **chưa** đối chiếu tổng hợp cho 0.5.
- Review của Claude/bot **không** phải approval (`CLAUDE.md` §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, integration, backup/restore | 48751585472 | ✅ success, head `f51c5de` |
| `build-image`: `build (api)`, `build (web)`, push GHCR | 48751585391 | ✅ success, head `f51c5de` |
| `main-guard` | 48751585451 | ✅ success, head `f51c5de` |
| `e2e` | PR #208, head `143d611` | ✅ pass |

Ghi chú E2E:
- Push lên `main` không chạy E2E (D-2026-12-04-01).
- `f51c5de` là merge commit của PR #208, với hai cha `c3c50fc` (`main` sau #207) và `143d611` (head PR đã chạy E2E).
- `143d611` đã chứa `c3c50fc`, nên cây mã giống hệt bản đã chạy E2E.

## 5. Migration

2 migration mới, `0042`–`0043`. Không xoá bảng, cột hay dữ liệu. Không có `INSERT`/`UPDATE` dữ liệu, ngoài giá trị mặc định của cột mới.

| Migration | Nội dung | Loại |
|---|---|---|
| 0042 `release_train_windows` | Thêm cột `release_trains.train_window` (`NOT NULL DEFAULT '14:00'`, CHECK `HH:MM`). Thay unique `(project_id, train_date)` bằng `(project_id, train_date, train_window)`. Thêm index. Cập nhật trigger để `train_window` không sửa được | Thêm cột + đổi ràng buộc. Hàng cũ (nếu có) nhận `14:00` |
| 0043 `support_ticket_task_links` | Unique `(id, org_id)` trên `support_tickets` (id đã là PK nên luôn thoả). Bảng mới `support_ticket_task_links`: FK cùng org tới ticket và task, mỗi ticket tối đa 1 link | Thêm |

Thứ tự trên production (do `release.sh` làm): **backup → `migrate up` bằng image api mới → deploy**.

**Tương thích ngược khi rollback:** image 0.4 chạy được trên DB đã lên 0043. Lý do:
- readiness chấp nhận DB mới hơn image;
- 0.4 không đọc/ghi `support_ticket_task_links`;
- 0.4 tạo train không truyền `train_window`, nên nhận mặc định `14:00`;
- ràng buộc mới rộng hơn ràng buộc cũ.

Rollback chỉ cần quay image, **không** chạy `migrate down`. Chạy image 0.4 trên schema 0043 bằng Docker thật: `UNVERIFIED`. Claude mới đối chiếu bằng đọc code.

## 6. Gate theo policy 1.0.3

| Gate | Bằng chứng cho 0.5 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh, head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge. Như 0.3, 0.4: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` | §4 | ✅ |
| `deploy_dry_run_passed` | Runbook A7 | ⏳ operator |
| `pre_deploy_backup_taken` | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `release_manifest_registered` | Runbook A8: `admin release manifest create conix aidevteam` **trước** B1 (bài học S-2 của 0.4) | ⏳ operator |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` | UAT trên production sau deploy (runbook E2), rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval`, như 0.4. Lý do:
- gate tự động P6-08 cần biên nhận approval trong DB;
- biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`;
- cờ này đang tắt vì chưa có kênh thông báo thật (O-08).

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`)

Như 0.4, Owner đọc bảng dưới trước khi comment. Comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục rủi ro cao liệt kê ở đây**. Owner muốn cách khác thì báo trước khi duyệt.

| Trigger | Thay đổi trong 0.5 | Kiểm soát đã có |
|---|---|---|
| `auth_or_authorization` | Quyền mới `support_ticket:read` cho `maintainer` (D-2026-12-11-01/02). Endpoint mới tạo task từ ticket, cần `support_ticket:read`, `task:write` và quyền ghi project | RBAC default deny. Test integration: `viewer`/`project_member` 403, `maintainer`/`org_admin` 200. Mutation test: bỏ decorator làm 2 test fail (#201) |
| `multi_tenant_isolation` | Bảng `support_ticket_task_links` | FK ghép `(ticket_id, org_id)` và `(task_id, org_id)`, nên link không thể nối khác org; `org_id` lấy từ session |
| `sensitive_or_production_data` | Nội dung ticket (đã che PII) được chép vào task khi người xác nhận | Nội dung ticket được rào là dữ liệu không tin cậy; ticket loại bảo mật bị từ chối; audit mỗi lần tạo |
| `critical_infrastructure` | **Service `worker` mới, chạy mock runner.** Sau deploy, worker nhận mọi run đang `QUEUED` (kể cả run cũ từ 0.4) và kết thúc `SUCCESS` với tóm tắt `mock run`. Đây **không** phải code chạy thật. `release.sh` kiểm thêm 3 cờ | Runbook A9 đếm run `QUEUED` trước deploy; D1 kiểm log `worker started`. Owner không muốn worker chạy thì dừng bằng G3; api/web không bị ảnh hưởng |
| `credentials_or_secrets` | Compose có chỗ gắn key GitHub App (read-only, mặc định `/dev/null`). Không thêm secret vào `app.env` | Đặt key là bước riêng, cần Owner (`GITHUB_APP.md` §6) |
| `destructive_or_incompatible_database_migration` | 0042 thay một unique constraint bằng constraint rộng hơn; không xoá dữ liệu (§5) | Backup trước migrate; test migrate up/down trong CI |
| `payment_or_billing` | Không | — |

Nếu Owner đánh giá khác thì không comment `/approve-production`, và báo Claude.

**Branch protection (G-04):** vẫn `NOT_ENFORCED` như 0.4. Bù bằng `main-guard`, chỉ phát hiện sau khi push.

## 7. Kế hoạch rollback

1. **Trước migrate:** `release.sh` backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env` (bản 0.4), rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail):
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Quay về image 0.4 (`2c96348`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:fff0244412a2179d6fab18fa74ba4c8752357beca1a522712ce89a651af88469`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:c3af543e4c018bf8f83940a78e4e1d99869e3a961040bef3dfcff76feedc0a64`.
4. **`worker` sau rollback:**
   - `compose.yaml` 0.5 vẫn còn service `worker`.
   - Image 0.4 **có** `dist/worker-main.js`, nên worker vẫn chạy (mock runner bản 0.4). Muốn dừng thì làm runbook G3.
   - `notifier` không cần xử lý: image 0.4 có `notifier-main.js`.
5. Schema giữ ở 0043 (§5). **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, khôi phục backup bước 1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định chuyển DB.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest. Sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Cách kiểm lại:
- chạy lệnh dưới (cần `pnpm build:packages`; `--out` phải nằm trong repo);
- so dòng `manifest_digest=` với giá trị mong đợi.

Claude đã chạy ngày 11/12 và ra đúng digest này.
```bash
pnpm release:dossier --repo residoken-wq/aidevteam --version 0.5.0 --sha f51c5dece5eb3e1ab72b2224d718a10b825f4eb2 --prev-sha 2c96348ed055ca32fadab6f81d1b5fd9c6aa5149 --out <thư mục trong repo>
```

Mong đợi: `sha256:57d8bf49628928e9120115b6eb7bc69eb487adb1c1cf4c7abbda713f7f7a097f`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 48751585391 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Tối đa 1 lô/khung, 2 lô/ngày/project | ✅ ngày 12/12 chưa có lô nào |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.3 | ✅ |
| G-08 | Cờ tắt trong `app.env` | ⏳ runbook A5 + `release.sh` |
| G-09 | Manifest đã đăng ký vào `release_manifests` trước khi Owner comment | ⏳ runbook A8 |
| G-10 | Owner duyệt mục rủi ro cao §6.1 + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-11 | Backup trước migrate có checksum | ⏳ `release.sh` |

**Kết luận:** sẵn sàng cho Owner duyệt. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge |
| Mới | Worker chỉ có mock runner: run "thành công" không có nghĩa là code đã chạy. Đánh giá hiệu quả với project `tdcx` phải tính điều này (`PROJECT_ONBOARDING.md` §5) |
| Mới | Giao diện đổi trên hầu hết các trang. E2E pass, nhưng chưa có người duyệt trên điện thoại thật: UAT E2 mục 7 |
| Mới | `collect-evidence.sh` chưa gom log `worker` |

Chi tiết: `docs/governance/RISKS.md`.
