# Release 0.4: Release manifest

> **Trạng thái: `FROZEN — CHỜ OWNER DUYỆT`** · Chốt 08/12/2026 (Asia/Ho_Chi_Minh) · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (policy 1.0.2 §4). Đổi SHA, image hay `manifest.json` thì approval hết hiệu lực.
> Khung và số liệu sinh bằng `pnpm release:dossier` (OPS-03, chỉ GET GitHub API); Claude điền phạm vi, migration, gate, rủi ro. File này không chứa giá trị secret nào.
> Owner chốt phạm vi 08/12/2026 (phương án A cho #171): đóng băng sau khi #169, #170, #173, #176, #177 merge. Gateway hỗ trợ **tắt** trên môi trường UAT. Dự án không có staging (D-2026-12-02-03), nên UAT chạy trên production sau deploy.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.4.0` | Owner đề xuất "0.4", chốt 08/12 |
| Thời điểm production dự kiến | **08/12/2026 14:00 (+07)** | Owner chốt trong phiên 08/12. Policy 1.0.2: tối đa 1 lô/ngày/project; ngày 08/12 chưa có lô nào |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `2c96348ed055ca32fadab6f81d1b5fd9c6aa5149` (`main` sau PR #177) | **FROZEN 08/12** |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:fff0244412a2179d6fab18fa74ba4c8752357beca1a522712ce89a651af88469` | build-image run 47959664803 (push `main`, head `2c96348`) |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:c3af543e4c018bf8f83940a78e4e1d99869e3a961040bef3dfcff76feedc0a64` | build-image run 47959664803 |
| Image notifier | Dùng **cùng image api** (`deploy/compose.yaml`, service `notifier`, OPS-06) | Không có image riêng |
| `pipeline_run_id` | `47959664816` (ci) · `47959664803` (build-image) | FROZEN |
| `release_manifest_digest` | `sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc` | Digest JSON của `manifest.json` cùng thư mục (`computeReleaseManifestDigest`, `policy_version: "1.0.2"`), theo D-2026-12-06-02. Cách kiểm lại ở §8 |
| Bản đang chạy production | Release 0.3, `0c31870`, api `sha256:7493203c…`, web `sha256:6e0d7834…` | Bản để rollback (§7) |
| Policy áp dụng | **Release Policy v1.0.2** | — |

## 2. Phạm vi: những gì thay đổi so với 0.3

Backlog (`pnpm progress`, 08/12): 89/112 task, Phase xong 8/11. Chi tiết từng PR: `docs/releases/next/SCOPE_SINCE_0.3.md`.

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Bật, chỉ đọc (UI + API GET)** | `/approvals` thêm hàng đợi train, hotfix, hạn approval (P6-06); `/agents/monitor` (P7-01); `/metrics` (P7-02); `/usage` chi phí **ước tính** (P7-03); `/portfolio` (P7-04); `/releases/calendar`, `/audit` + xuất biên nhận JSON/CSV (P7-05, quyền `audit:read`); `/support` registry (P8-02C) | Hoạt động. Trên production phần lớn bảng mới rỗng nên trang hiện trạng thái trống |
| **Bật, có ghi dữ liệu (quyền `org_admin`)** | Trang quản trị KB và ticket hỗ trợ (P8-UI-01, P8-03A, P8-04A). Admin đọc ticket chỉ `org_admin` (#163 Q1) | Hoạt động, nhưng **không có nguồn ticket** vì gateway tắt |
| **Bật, toàn api** | API tự gắn header bảo mật cho mọi response (FIX-03); từ chối null byte và slug sai trước khi chạm PostgreSQL → 422/404 thay vì 500 (FIX-01, FIX-02); trả 503 khi pool DB bão hoà (PERF-01) | Thay đổi hành vi lỗi; không đổi response thành công |
| **Bật, giao diện** | Responsive desktop/mobile, dark mode, a11y (UX-01) | — |
| **Service mới, chạy ở chế độ nghỉ** | `notifier` (OPS-06) chạy từ image api, không mở port. `NOTIFICATION_EMAIL_ENABLED=false` → log `notifier idle: email disabled`, không gửi gì | Chạy, nghỉ |
| **Có sẵn, chỉ qua CLI operator** | `admin release eligibility` (P6-09), `train` (P6-03), `hotfix` (P6-04), `gate` (P6-08) | Không ai chạy thì không có dữ liệu. 0.4 **không** dùng gate tự động (§6) |
| **Tắt bằng cờ, không bật trong 0.4** | `SUPPORT_GATEWAY_ENABLED` (Owner quyết định 08/12: tắt); `NOTIFICATION_EMAIL_ENABLED`; `NOTIFICATION_RULES_ENABLED`; `RELEASE_APPROVAL_VERIFY_ENABLED`; mọi cờ GitHub/Claude của 0.2–0.3 | `/support/embed/**` và `/embed` trả 404. Bật bất kỳ cờ nào là quyết định riêng của Owner, **không** nằm trong approval này |
| **Chỉ ở repo hoặc VPS** | `release.sh` có bước gate (P6-08) + bằng chứng (P6-11); `collect-evidence.sh`; `release:notes`, `release:postmortem`; bộ test isolation, resilience, abuse; tài liệu, backlog, governance | Không ảnh hưởng runtime image |
| **Không chạy** | process worker, runner cách ly, agy | `compose.yaml` chỉ có `api`, `web`, `notifier` |

Biến môi trường mới trong `.env.example`, đều tuỳ chọn và mặc định tắt/trống: `AGENT_MONITOR_STALE_MS`, `RUN_ALERT_*`, `NOTIFICATION_*`, `SMTP_*`, `SUPPORT_GATEWAY_ENABLED`, `SUPPORT_RATE_LIMIT_*`, `AIDEV_SECRET_SUPPORT_*`. **Không** cần thêm biến nào vào `app.env` để chạy 0.4. `host.env` có thêm `SMTP_PASSWORD_HOST_FILE`, để trống (compose dùng `/dev/null`).

## 3. PR merge từ 0.3 (`0c31870`) tới `target_sha`

57 PR, #121–#177 (danh sách đầy đủ trong `manifest.json` → `pull_requests`).

| Nhóm | PR |
|---|---|
| Phase 6: release train, hotfix, gate, thông báo, bằng chứng, hàng đợi approval | #123, #126, #130, #131, #132, #134, #135, #136, #138 |
| Phase 7: monitor, metrics, usage, portfolio, calendar/audit, cảnh báo, runbook/DR, load test, responsive | #141, #142, #143, #146, #147, #148, #149, #150, #153 |
| Phase 8: hỗ trợ khách hàng (registry, gateway, KB, ticket, triage, UI) | #154, #158, #160, #161, #162, #163, #164, #169 |
| Hiệu năng, bảo mật, test | #157 (PERF-01), #166, #167, #168, #172, #173, #174, #176, #177 |
| Script release | #122, #170 |
| Tài liệu, backlog, governance, hồ sơ 0.3 | #121, #124, #125, #127, #128, #129, #133, #137, #139, #140, #144, #145, #151, #152, #155, #156, #159, #165, #171, #175 |

**Cách merge** (đối chiếu mô tả PR qua GitHub API):
- **Owner đồng ý merge từng PR trong phiên:** 40 PR, gồm **mọi** PR đụng api/web runtime có phân quyền, migration, deploy, contracts, header bảo mật.
- **Claude tự merge theo `SELF_MERGE_POLICY.md` (D-2026-12-04-05):** 17 PR: #128, #133, #137, #139, #140, #144, #151, #155, #159, #165, #175 (backlog/báo cáo); #160, #164 (UI web chỉ hiển thị/gọi API, API là chốt chặn); #166, #167, #168, #174 (chỉ test). Mỗi PR có mục "Tự merge: đủ điều kiện" và CI xanh.
- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` (push `main`): gitleaks, hygiene, test script, `pnpm audit --audit-level high`, lint, typecheck, OpenAPI drift, unit, integration, backup/restore | 47959664816 | ✅ success, head `2c96348` |
| `build-image`: `build (api)`, `build (web)`, push GHCR | 47959664803 | ✅ success, head `2c96348` |
| `main-guard` | trên `2c96348` | ✅ success |
| `e2e` | 47958751218 (PR #177, head `1af8adb`) | ✅ pass |

Ghi chú E2E: push lên `main` không chạy E2E (D-2026-12-04-01). `2c96348` là merge commit của PR #177 với hai cha `e62100b` (`main` sau #176) và `1af8adb` (head PR đã chạy E2E). Head `1af8adb` đã chứa `e62100b`, nên cây mã giống hệt bản đã chạy E2E.

## 5. Migration

9 migration mới, `0033`–`0041`. Không migration nào sửa hoặc xoá cột, bảng, dữ liệu đã có từ 0.3; không có `INSERT`/`UPDATE` dữ liệu.

| Migration | Nội dung | Loại |
|---|---|---|
| 0033 `release_trains` | Bảng mới, trigger chặn chuyển trạng thái sai, chặn DELETE/TRUNCATE | Thêm |
| 0034 `hotfixes` | Bảng `hotfixes` + `hotfix_events` append-only | Thêm |
| 0035 `notification_outbox` | Bảng outbox, trigger | Thêm |
| 0036 `agent_runs_metrics_idx` | 3 index trên `agent_runs` (bảng đã có) | Thêm index. `CREATE INDEX` thường (không `CONCURRENTLY`) → khoá ghi `agent_runs` trong lúc tạo; bảng nhỏ (chỉ mock worker) |
| 0037 `notification_rules` | Sửa CHECK + thêm cột `dedupe_key` + unique index trên `notification_outbox` (bảng mới của 0035) | Thêm |
| 0038 `agent_runs_queued_at_idx` | 1 index trên `agent_runs` | Thêm index, như 0036 |
| 0039 `support_registry` | `support_products`, `support_product_environments` (+ release) | Thêm |
| 0040 `support_kb_documents` | Bảng KB, trigger chặn sửa/xoá bản `approved` | Thêm |
| 0041 `support_tickets` | Bảng ticket | Thêm |

Thứ tự trên production (do `release.sh` làm): **backup → `migrate up` bằng image api mới → deploy**.

**Tương thích ngược khi rollback:** image 0.3 chạy được trên DB đã lên 0041. Lý do:
- readiness chấp nhận DB mới hơn image;
- 0.3 không đọc/ghi bảng mới;
- index thêm không đổi hành vi truy vấn.

Rollback chỉ cần quay image, **không** chạy `migrate down`. Chạy image 0.3 trên schema 0041 bằng Docker thật: `UNVERIFIED`; đối chiếu bằng đọc code.

## 6. Gate theo policy 1.0.2

| Gate | Bằng chứng cho 0.4 | Trạng thái |
|---|---|---|
| `pull_request_checks_passed` | Mọi PR §3 merge khi check xanh; PR merge sau 08/12 sáng còn yêu cầu head chứa `main` mới nhất | ✅ |
| `claude_review_status_passed` | Check `claude-review` tự động **đang tắt** (P5-07). Thay bằng QA của Claude từng PR + Owner đồng ý merge (40 PR) hoặc tự merge theo policy (17 PR, §3). Giống 0.3: Owner comment `/approve-production` trên PR này đồng nghĩa chấp nhận cách thay này | ⚠️ bù, chờ Owner chấp nhận |
| `ci_passed_on_target_sha` (E-1a) | §4 | ✅ |
| `deploy_dry_run_passed` (E-1b) | Runbook A7: `release.sh --manual-approval --dry-run` | ⏳ operator |
| `pre_deploy_backup_taken` (E-1c) | `release.sh` bước backup, in file + SHA-256 | ⏳ lúc deploy |
| `release_manifest_generated` | `manifest.json` + file này | ✅ |
| `rollback_plan_ready` | §7 | ✅ |
| `owner_approval_valid` | `/approve-production <digest>` của ID `228839459`, khớp digest §1, còn trong `ttl_minutes: 120` lúc deploy | ⏳ chờ Owner |
| `production_healthcheck_passed` (E-1d) | `deploy.sh` health check, tự rollback khi lỗi; smoke | ⏳ sau deploy |
| `uat_signed_off` (E-2) | UAT trên production sau deploy (runbook E2), rồi `/approve-uat <digest>` | ⏳ sau deploy |

**Chế độ approval lúc deploy:** `release.sh --manual-approval`. Gate tự động P6-08 (`admin release gate`) cần biên nhận approval trong DB, mà biên nhận chỉ sinh khi `RELEASE_APPROVAL_VERIFY_ENABLED=true`, cờ này đang tắt vì chưa có kênh thông báo thật (O-08). Vì vậy 0.4 vẫn duyệt bằng comment + `APPROVAL_RECORD.md` như 0.3.

### 6.1 Thay đổi rủi ro cao (`high_risk_changes`, policy 1.0.2 §3)

**Khác 0.3:** 0.4 **có** trigger rủi ro cao đang hoạt động. Policy yêu cầu Owner duyệt riêng (`require_separate_owner_approval: true`). Policy 1.0.2 chưa quy định cú pháp riêng cho việc này. Claude đề xuất: Owner đọc bảng dưới trước khi comment; comment `/approve-production` trên PR này được ghi nhận là **đã duyệt cả các mục rủi ro cao liệt kê ở đây**. Owner muốn cách khác (ví dụ comment riêng từng mục) thì báo trước khi duyệt.

**Owner đồng ý cách này trong phiên 08/12/2026** ("đồng ý, deploy 14:00 hôm nay"). Đây là đồng ý về **cách** duyệt, chưa phải approval: approval chỉ có khi Owner comment `/approve-production <digest>` trên PR manifest.

| Trigger | Thay đổi trong 0.4 | Kiểm soát đã có |
|---|---|---|
| `auth_or_authorization` | Quyền mới: `audit:read` cho `/audit` + xuất biên nhận; viewer xem `/usage` (D-2026-12-07-01/02); admin KB/ticket chỉ `org_admin` (#163 Q1). Không đổi đăng nhập, session, allowlist | RBAC default deny; test isolation cross-org/cross-project cho **mọi** route (#167, #174: 127 operation, 174 test) |
| `multi_tenant_isolation` | Bảng/route hỗ trợ khách hàng theo org/project/product; `tenant_hash` trên ticket | Như trên; gateway (đường vào của tenant ngoài) **tắt** |
| `security_or_privacy_impact` | Header bảo mật api (FIX-03); chặn null byte (FIX-01/02); che PII ticket (P8-04A); KB từ chối nội dung giống secret/PII | Bộ abuse test 26/26 PASS (#172 + FIX); gitleaks CI |
| `sensitive_or_production_data` | Bảng ticket có thể chứa dữ liệu người dùng cuối | Không có nguồn ghi khi gateway tắt; ticket lưu bản đã che |
| `critical_infrastructure` | Service `notifier` mới trong `compose.yaml`; `release.sh` mới (gate, bằng chứng) | `notifier` hardening như api (read-only, cap_drop ALL, không port), nghỉ khi email tắt; `release.sh` có test CI; dry-run A7 |
| `credentials_or_secrets` | Không thêm secret vào `app.env`. Code đọc `SMTP_PASSWORD_FILE` và `AIDEV_SECRET_SUPPORT_*` nhưng không cấu hình | — |
| `destructive_or_incompatible_database_migration` | Không (§5) | — |
| `payment_or_billing` | Không. `/usage` chỉ là chi phí **ước tính**, tách hoá đơn | — |

Nếu Owner đánh giá khác thì không comment `/approve-production`, và báo Claude.

**Branch protection (G-04):** `pnpm ruleset:evidence` ngày 08/12: `NOT_ENFORCED` (E1–E4 FAIL). Bù bằng `main-guard` phát hiện sau push.

## 7. Kế hoạch rollback

1. **Trước migrate:** `release.sh` backup DB, in tên file + SHA-256.
2. **Health check fail khi deploy:** `deploy.sh` tự quay về `release.prev.env` (bản 0.3), rồi thoát mã khác 0.
3. **Rollback chủ động** (smoke hoặc UAT fail):
   ```bash
   sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
   ```
   Quay về image 0.3 (`0c31870`):
   - api `ghcr.io/residoken-wq/aidevteam-api@sha256:7493203cd9afcd398fe89bdc48335a5a2d81a8d9b8b38613394c7121a1dcf8a7`;
   - web `ghcr.io/residoken-wq/aidevteam-web@sha256:6e0d7834bb259da3e64d3107f094215401cb18d694c33ae4df1f41d1b1eb838a`.
4. **`notifier` sau rollback:** image 0.3 không có `dist/notifier-main.js`, nên `notifier` sẽ restart liên tục (api/web không bị ảnh hưởng, health check không xét `notifier`). Dừng nó bằng:
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop notifier
   ```
   (`POST_DEPLOY_RUNBOOK.md` §2 tình huống 5.) Email đang tắt nên không mất thông báo nào.
5. Schema giữ ở 0041 (§5). **Không** chạy `migrate down` trên production. Nếu lỗi dữ liệu, khôi phục backup bước 1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định chuyển DB.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest JSON chuẩn hoá của `manifest.json` cùng thư mục, **không** phải SHA-256 của file Markdown này. Sửa câu chữ file này không đổi digest; sửa `manifest.json` thì digest đổi và approval cũ hết hiệu lực.

Kiểm lại (cần `pnpm build:packages`; Claude đã chạy 08/12, ra đúng digest dưới):
```bash
pnpm --silent --filter @aidevteam/api exec node -e 'import("@aidevteam/contracts").then(c=>{const m=JSON.parse(require("fs").readFileSync("../../docs/releases/0.4/manifest.json","utf8"));console.log(c.computeReleaseManifestDigest(m))})'
```
Hoặc chạy lại `pnpm release:dossier --repo residoken-wq/aidevteam --version 0.4.0 --sha 2c96348ed055ca32fadab6f81d1b5fd9c6aa5149 --prev-sha 0c31870baade43123a206dbe6c6dce6d0e72d9d3 --out <dir>` và so dòng `manifest_digest=`.

Mong đợi: `sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc`.

## 9. Go/No-Go

| # | Điều kiện | Trạng thái |
|---|---|---|
| G-01 | Mọi PR trong phạm vi đã merge sau khi người đồng ý hoặc đủ điều kiện tự merge (§3) | ✅ |
| G-02 | CI xanh trên `target_sha`, E2E xanh trên PR cuối (§4) | ✅ |
| G-03 | Image có digest từ build trên đúng `target_sha` | ✅ run 47959664803 |
| G-04 | Branch protection | ❌ `NOT_ENFORCED`; bù bằng `main-guard` |
| G-05 | Không quá 1 lô/ngày/project | ✅ ngày 08/12 chưa có lô nào |
| G-06 | Manifest có SHA, digest, rollback plan | ✅ |
| G-07 | `ttl_minutes` = 120 trong policy 1.0.2 | ✅ |
| G-08 | Cờ tắt trong `app.env`, gồm `SUPPORT_GATEWAY_ENABLED` | ⏳ runbook A5 |
| G-09 | Owner duyệt mục rủi ro cao §6.1 + `/approve-production <digest>` đúng digest, còn trong TTL | ⏳ chờ Owner |
| G-10 | Backup trước migrate có checksum | ⏳ `release.sh` |

**Kết luận:** sẵn sàng cho Owner duyệt. Thao tác theo `PRODUCTION_RUNBOOK.md` cùng thư mục.

## 10. Rủi ro còn mở liên quan release

| Rủi ro | Nội dung |
|---|---|
| R-19 / G-04 | Chưa có branch protection |
| R-33 | Backup ngoài VPS chưa cài |
| R-21 | Một người vừa review vừa merge; 17 PR do Claude tự merge |
| Mới | `release.sh` bản mới (gate + bằng chứng) chạy lần đầu trên VPS thật ở chế độ `--manual-approval`; có test CI, thật trên VPS `UNVERIFIED` tới khi dry-run A7 pass |
| Mới | `release.sh` chỉ tự kiểm 9 cờ cũ; **chưa** kiểm `SUPPORT_GATEWAY_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED`. Runbook A5 kiểm tay. Đề xuất thêm vào `FEATURE_FLAGS` ở PR sau (đụng `deploy/**`, cần Owner) |
| Ngoài phạm vi | Lỗi rewrite `/api/*` của web trả 500 không có header bảo mật (F-04 phần web) |

Chi tiết: `docs/governance/RISKS.md`.
