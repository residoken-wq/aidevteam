# Release 0.17.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.17.0` | — |
| Thời điểm production dự kiến | Khung `17:00` ngày 02/01/2027, sớm nhất 16:45 | Owner chọn trong form 01/01/2027 (D-2027-01-01-02) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `1f740391ca47d952e762fc7acd609e82aa132fef` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:6b1868398b418c289677d382e0dec4d37092b746b1646202eae7fdfb7ef56efb` | build-image run 53161641177 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:503aeb2f9db1e1f7092a2d3fa36280536670de319f4a3c826f665791ded152e4` | build-image run 53161641177 |
| `pipeline_run_id` | `53161641148` (ci) · `53161641177` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:c3f1e9b03ed72fc0c6011e1b32aa5712a4cdee10fff6efa8c71918e4c93b6f7e` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` (`2cbc5da`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:16ed4b9b1a64d45831843bcbda6dc5d7f90d891db37321b1bca17760215211d7`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:6d63d3dcb7c9c078aec7698fc5201358fa25063d510ecc5c352e17257eaedd42` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.4 | — |

## 2. Phạm vi: những gì thay đổi so với `2cbc5da`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Release chế độ gate** (#527, #541, #542) | Chỉ deploy khi app đã tự xác minh comment duyệt. Lượt duyệt đã dùng không dùng lại được; người bị gỡ khỏi allowlist thì lượt duyệt của họ mất hiệu lực. Ghi bản ghi deploy sau health check | **Bật ngay trong lần release này** (D-2027-01-01-03) |
| **Kiểm tra trước khi migrate** (#536) | Dừng nếu PostgreSQL dưới 14 hoặc có giao dịch dài | **Bật ngay** |
| **Ticket hỗ trợ** (#521, #525, #528, #529, #533, #545) | Đóng và mở lại, hiện SLA, gắn hotfix, xác nhận "đã sửa" theo bản deploy. Ticket mở lại cần bản deploy mới hơn | **Bật ngay** |
| **Agent và lượt chạy** (#510, #522, #531, #532, #534, #537) | Trang lượt chạy tự cập nhật, lịch sử cấu hình agent, số worker chỉ tính trong org | **Bật ngay** |
| **Huỷ lượt chạy từ xa** (#515, #522) | Huỷ thì dừng luôn tiến trình và dọn container | Cần cập nhật VPS runner, xem §6.8 |
| **Phân quyền, truy vết, audit** (#513, #516, #518) | Xem trước quyền theo vai trò; mã truy vết cho từng yêu cầu; không ghi biên nhận duyệt khi thiếu audit | **Bật ngay** |
| **Tài liệu phát hành** (#514, #524) | Gắn với manifest; tác giả không tự duyệt tài liệu của mình | **TẮT**: `DOCS_DRAFT_ENABLED` |
| **Gợi ý trả lời ticket bằng Claude** (#530, #546) | Gợi ý từ tài liệu đã duyệt, trần riêng 10 USD/tháng | **TẮT**: `SUPPORT_ANSWER_ENABLED`. Bật sau release, xem §6.9 |
| **Niêm phong audit** (#517, #523) | Chuỗi băm phát hiện sửa audit | **TẮT**: `AUDIT_SEAL_ENABLED` |
| Còn lại | Test, tài liệu, công cụ cho đội phát triển | Không ảnh hưởng runtime |

**Rủi ro cao theo policy**, Owner cần xác nhận khi duyệt: `auth_or_authorization` (#513, #518, #541), `critical_infrastructure` (#527, #536, #542), `payment_or_billing` (#546), `multi_tenant_isolation` (#537), và 7 migration ở §5.

## 3. PR merge từ `2cbc5da` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #499 | 2026-12-30 | docs: document OPS-22/OPS-23 commands and sync backlog [DOC-OPS-2223] |
| #500 | 2026-12-30 | docs(release): 0.16.1 dossier for the 17:00 train on 2026-12-30 [REL-0161] |
| #501 | 2026-12-30 | docs(release): 0.16.1 post-release report and approval record [REL-0161] |
| #502 | 2026-12-30 | docs(compliance): record Google support reply on headless agy [MO-16F] |
| #503 | 2026-12-31 | docs(architecture): propose a closed GitHub loop for agy2 [AGY2-LOOP] |
| #504 | 2026-12-31 | docs(governance): record 31/12 agy loop and main ruleset decisions [GOV-1231] |
| #505 | 2026-12-31 | docs(ops): define T10/T12 for gate G2 and record admin merge conditions [MO-11] |
| #506 | 2026-12-31 | feat(scripts): add the agy-loop poller for agy2 [AGY2-LOOP-1] |
| #507 | 2026-12-31 | docs(backlog): sync 0.16.1, MO-11, MO-16 and agy2 loop status [BKL-1231] |
| #508 | 2026-12-31 | docs(governance): record agy2 reassignment and the 31/12 work window [GOV-1231B] |
| #509 | 2026-12-31 | docs(architecture): propose audit log tamper evidence [P1-08B] |
| #510 | 2026-12-31 | feat(web): auto-refresh the run detail page while a run is active [P4-07B] |
| #511 | 2026-12-31 | docs(reports): review which backlog tasks can be closed [BKL-CLOSE] |
| #512 | 2026-12-31 | docs(governance): record 31/12 decisions, close six tasks and extend the audit seal design [GOV-1231C] |
| #513 | 2026-12-31 | feat(web): preview role permissions before assigning a role [P2-04B] |
| #514 | 2026-12-31 | fix(api): bind docs drafts to a registered release manifest [DOC-BIND-1] |
| #515 | 2026-12-31 | fix(api): stop coding runs and their container on cancel and timeout [RUN-CANCEL-1] |
| #516 | 2026-12-31 | feat(api): trace each request across response, logs and audit [OBS-1] |
| #517 | 2026-12-31 | feat(db,api): seal audit tables into a verifiable hash chain, off by default [P1-08D] |
| #518 | 2026-12-31 | fix(api): never record an approval receipt without its audit event [APPR-AUDIT-1] |
| #519 | 2026-12-31 | feat(docs): bind doc captures and videos to a release version and SHA [P9-07C] |
| #520 | 2026-12-31 | feat(release): print the advisory go/no-go result in the release dossier [P10-05B] |
| #521 | 2026-12-31 | feat(support): change, close and reopen support tickets [TICKET-STATUS-1] |
| #522 | 2026-12-31 | feat(runs): clean up sdk agent containers and show coding run progress [RUN-CANCEL-2] |
| #523 | 2026-12-31 | feat(ops): export audit seal anchors to backups and release reports [P1-08F] |
| #524 | 2026-12-31 | feat(docs): review and publish documents by digest, never by their author [P9-05C] |
| #525 | 2026-12-31 | feat(support): show ticket SLA targets [TICKET-SLA-1] |
| #526 | 2027-01-01 | docs(governance): audit seal commands, RBAC notes, deployment record decision [GOV-1231D] |
| #527 | 2027-01-01 | feat(release): append-only deployment records after health check [DEPLOY-REC-1] |
| #528 | 2027-01-01 | feat(support): link SEV1/SEV2 tickets to opened hotfixes [TICKET-HOTFIX-1] |
| #529 | 2027-01-01 | feat(support): confirm fixes after deployment with evidence [TICKET-FIXED-1] |
| #530 | 2027-01-01 | feat(support): suggest ticket answers from approved KB with Claude, off by default [P8-03B] |
| #531 | 2027-01-01 | feat(agents): version agent configuration and record it on runs [P2-05B] |
| #532 | 2027-01-01 | feat(api): unify ProviderAdapter metadata and validate the registry at startup [P4-01B] |
| #533 | 2027-01-01 | fix(api): invalidate verified fixes when an older release is live [STACK-FIX-1] |
| #534 | 2027-01-01 | fix(api): run with the agent config version recorded at claim [P2-05C] |
| #535 | 2027-01-01 | test(api): pin the budgets month through the service clock [CI-MONTH-1] |
| #536 | 2027-01-01 | fix(deploy): check PostgreSQL version and long transactions before a release [OPS-PGCHECK-1] |
| #537 | 2027-01-01 | fix(api): scope the live worker count to the org [MO-04F] |
| #538 | 2027-01-01 | test(api): cover post-0.16.1 endpoints with abuse tests [P10-01C] |
| #539 | 2027-01-01 | docs(release): UAT checklist, scope and upgrade rehearsal for the next release [REL-NEXT-1] |
| #540 | 2027-01-01 | docs(governance): sync backlog and decision log after the 01/01 merges [GOV-0101] |
| #541 | 2027-01-01 | fix(release): refuse reused receipts and removed approvers at the deploy gate [GATE-FIX-1] |
| #542 | 2027-01-01 | feat(deploy): run the 3-step release in gate mode by default [REL-GATE-1] |
| #543 | 2027-01-01 | docs(governance): record the 01/01 owner decisions and close five tasks [GOV-0101B] |
| #544 | 2027-01-01 | docs(release): gate setup, DB-restore rollback and policy 1.0.5 proposal [GATE-DOC-1] |
| #545 | 2027-01-01 | fix(support): require newer deployment after ticket reopen [TICKET-REOPEN-1] |
| #546 | 2027-01-01 | feat(api): add a dedicated monthly budget cap for support answers [SUPPORT-CAP-1] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 53161641148 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 53161641177 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0065_audit_seals` | Bảng niêm phong audit. Cần PostgreSQL 14 trở lên | Chỉ thêm |
| `0066_docs_publications` | Thêm cột và ràng buộc vào `docs_drafts`, bảng xuất bản tài liệu | Cần xem: khoá ngoại và ràng buộc trên bảng đang có dữ liệu |
| `0067_deployment_records` | Bảng bản ghi deploy, index trên `audit_events` | Chỉ thêm |
| `0068_support_ticket_hotfix_links` | Liên kết ticket với hotfix | Chỉ thêm |
| `0069_support_ticket_fix_verifications` | Xác nhận "đã sửa" của ticket | Chỉ thêm |
| `0070_support_answer_usage_purpose` | Cho phép mục đích chi phí `support_answer` | Cần xem: thay ràng buộc trên `provider_usage`, chỉ nới rộng |
| `0071_agent_config_versions` | Lịch sử cấu hình agent, chép cấu hình hiện có thành bản 1, thêm cột vào `agent_runs` | Cần xem: có chép dữ liệu |

Cột "Loại" theo `pnpm migration:compat`. Diễn tập trên dữ liệu giả: cả 7 migration chạy 2 đến 5 giây, không có lỗi khi đang có tải. Chi tiết: [UPGRADE_REHEARSAL.md](../next/UPGRADE_REHEARSAL.md).

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.4`. Lô này dùng khung `17:00` ngày 02/01/2027. Đây là lô duy nhất trong ngày. Không có ngoại lệ khung giờ.
- `claude_review_status_passed`: check `claude-review` không chạy trên repo này. Thay bằng QA của Claude từng PR và CI xanh. Owner đã chọn bỏ yêu cầu này (D-2027-01-01-05), nhưng policy 1.0.5 chưa kích hoạt nên vẫn ghi ở đây.
- **Chưa có người đọc từng PR.** Owner cho phép Claude merge PR có CI xanh tới 17:00 ngày 02/01/2027 (D-2027-01-01-09). Nên xem trước #541, #542 và #546.
- Job `e2e` chạy trên PR, không chạy trên commit merge ở `main`.
- Kết quả từng ca UAT của 0.15.0, 0.16.0 và 0.16.1 vẫn `UNVERIFIED`.
- Đã diễn tập cục bộ bằng đúng `manifest.json` này: code 0.16.1 đăng ký, mở train và gắn manifest được; gate của 0.17.0 trên DB ở 0064 chỉ từ chối vì `approval:no_approval`; migrate 0065 đến 0071 chạy hết. Chưa chạy với image thật hay trên VPS.

### 6.1 Trước bước 1

- **Làm xong [GATE_ENABLEMENT.md](../../operations/GATE_ENABLEMENT.md) trước 16:00, đủ 11 ô.** Thiếu ô nào thì NO-GO, báo Claude. Không tự chuyển sang duyệt tay.
- **Cài lại 2 script release.** Bản trên VPS chưa biết chế độ gate:

```bash
d=$(mktemp -d) && git clone --depth 1 https://github.com/residoken-wq/aidevteam.git "$d" && sudo install -o root -g root -m 755 "$d/deploy/release-prepare.sh" "$d/deploy/release-run.sh" /opt/aidevteam/
```

- **Kiểm tra dung lượng đĩa.** Quay lui cần đủ chỗ cho hai DB và hai bản backup:

```bash
df -h /var/lib/postgresql /var/backups; sudo -u postgres psql -Atc "SELECT pg_size_pretty(pg_database_size('aidevteam')), current_setting('server_version')"
```

- Không để backup hoặc giao dịch dài trùng lúc deploy.
- **Không** thêm cờ nào khác vào `app.env`. Giữ không đặt: `SUPPORT_ANSWER_ENABLED`, `DOCS_DRAFT_ENABLED`, `AUDIT_SEAL_ENABLED`, `SDK_AGENT_ENABLED`, `GEMINI_CODING_ENABLED`.

- Merge PR hồ sơ này vào `main` trước. A1 dừng nếu `main` chưa có `docs/releases/0.17.0/manifest.json`.
- Không merge PR nào đổi `deploy/**` vào `main` cho tới khi deploy xong; nếu `deploy/**` thay đổi trên `main` trước bước 1, phải kiểm tra và cập nhật lại `--release-sh-sha256` của `deploy/release.sh` tại `origin/main`.
- Đảm bảo cờ đang bật trong app.env khớp `--expected-flags CLAUDE_MANAGER_ENABLED,GITHUB_SYNC_ENABLED,GITHUB_WEBHOOK_ENABLED,NOTIFICATION_EMAIL_ENABLED,RELEASE_APPROVAL_VERIFY_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (A5 dừng nếu khác).

### 6.2 Bước 1: chuẩn bị

**Chạy trong ngày 02/01, sau khi đủ 11 ô ở §6.1.** Bước này mở train và gắn manifest, **không gỡ được**. Hồ sơ phải đổi sau đó thì mất khung 17:00. Script dừng ở mục nào thì gửi Claude dòng `STOP` đó.

A8b phải báo gate chỉ thiếu lượt duyệt. Các mục còn lại phải `OK`.

Script trên `main` đổi từ `2cbc5da` (trong danh sách so sánh của `release-prepare.sh`): `backup.sh`. `--install-changed-scripts` là bắt buộc. Chạy bằng user thường, không `sudo`:

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/0.17.0/manifest.json --manifest-sha256 c3244eb0a43660aa823cece80033c75d771c9f1485965fa944191666d47f87ea --release-sh-sha256 039949d6645a191b033899131d9b51e9342ef0f259c6b03f8ec7959d7ce8aaf4 --manifest-digest sha256:c3f1e9b03ed72fc0c6011e1b32aa5712a4cdee10fff6efa8c71918e4c93b6f7e --expected-flags CLAUDE_MANAGER_ENABLED,GITHUB_SYNC_ENABLED,GITHUB_WEBHOOK_ENABLED,NOTIFICATION_EMAIL_ENABLED,RELEASE_APPROVAL_VERIFY_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED --prev-env /etc/aidevteam/release-0.16.1.env --not-before "2027-01-02 17:00" --github-user-id 228839459 --install-changed-scripts
```

### 6.3 Bước 2: Owner duyệt

Sau khi bước 1 xong, Owner comment đúng một dòng trên **PR của hồ sơ này**, không sửa sau khi gửi. Approval có hiệu lực 120 phút, nên gửi trong khoảng **16:15 đến 16:45**. App gửi email khi ghi được biên nhận:

```text
/approve-production sha256:c3f1e9b03ed72fc0c6011e1b32aa5712a4cdee10fff6efa8c71918e4c93b6f7e
```

### 6.4 Bước 3: deploy (từ 16:45)

```bash
/opt/aidevteam/release-run.sh --version 0.17.0 --approval-ref <URL comment ở bước 2>
```

### 6.5 UAT sau deploy (dữ liệu giả)

Bước bấm chi tiết ở [UAT_CHECKLIST.md](../next/UAT_CHECKLIST.md), số ca ghi trong ngoặc.

1. Đăng nhập, đăng xuất bình thường.
2. Trang `/approvals`: có biên nhận `production` của 0.17.0.
3. Người có vai trò `viewer` không xem được ticket (A1).
4. Đổi trạng thái ticket thử: phân loại, đóng, mở lại (A3).
5. Ghi nhận ticket lỗi "chưa sửa xong" (A4).
6. Chốt mức SEV, SLA hiện đúng (A5).
7. Xem trước quyền khi gán vai trò (A7).
8. Sửa một agent thử, lịch sử cấu hình có thêm phiên bản (A8).
9. Trang lượt chạy tự cập nhật (A9).
10. Trang ticket không hiện khối **Gợi ý trả lời từ tài liệu** vì cờ đang tắt (A10, bước 1).

Chỉ comment `/approve-uat sha256:c3f1e9b03ed72fc0c6011e1b32aa5712a4cdee10fff6efa8c71918e4c93b6f7e` **sau khi** làm xong các ca trên.

### 6.6 Nếu bước 3 lỗi

- Không tự rollback, không chạy lại bằng duyệt tay. Gửi Claude phần cuối của output.
- `MIGRATE_FAILED`: **không** dùng `deploy.sh --rollback`, vì bản trước ghi trên máy lúc đó còn là 0.16.0.
- Báo `DEPLOYMENT RECORD NOT WRITTEN`: app vẫn chạy bình thường. Chỉ chạy lại lệnh ghi mà script in ra.

### 6.7 Quay lui về 0.16.1

Làm theo [ROLLBACK_WITH_DB_RESTORE.md](../../operations/ROLLBACK_WITH_DB_RESTORE.md) (D-2027-01-01-04). **Mất mọi dữ liệu ghi sau lúc backup.** Owner xem danh sách dữ liệu sẽ mất rồi mới quyết định. Câu "trỏ app sang DB đó" ở §7 nghĩa là đổi tên DB, không phải sửa `DATABASE_URL`.

### 6.8 VPS runner

Không bắt buộc cập nhật trong lần release này. Runner bản cũ vẫn gọi được API mới, vì API chỉ thêm phần mới (đọc từ code, chưa chạy thử). Chưa cập nhật thì huỷ lượt chạy từ xa vẫn hoạt động như trước, chưa dừng ngay tiến trình. Cập nhật runner là việc riêng, làm sau khi 0.17.0 ổn định.

### 6.9 Bật gợi ý trả lời ticket

Chỉ làm sau khi 0.17.0 chạy ổn và UAT xong, theo [SUPPORT_ANSWER_ENABLEMENT.md](../../operations/SUPPORT_ANSWER_ENABLEMENT.md) (D-2027-01-01-08).

- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay container về release.prev.env; DB vẫn ở migration mới, Owner quyết định tiếp theo mục 3.
3. Rollback chủ động về 2cbc5daaf5aed90440b522fadd153d759e8b4fd8 (api: ghcr.io/residoken-wq/aidevteam-api@sha256:16ed4b9b1a64d45831843bcbda6dc5d7f90d891db37321b1bca17760215211d7; web: ghcr.io/residoken-wq/aidevteam-web@sha256:6d63d3dcb7c9c078aec7698fc5201358fa25063d510ecc5c352e17257eaedd42): theo docs/operations/ROLLBACK_WITH_DB_RESTORE.md (dừng ghi, khôi phục backup trước migrate vào DB rỗng, trỏ app sang DB đó, rồi chạy lại image cũ).
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:c3f1e9b03ed72fc0c6011e1b32aa5712a4cdee10fff6efa8c71918e4c93b6f7e
```

## 9. Go/No-Go (gợi ý, người quyết định)

Kết quả `evaluateGoNoGo` lúc soạn nháp: **`NO_GO`**

- Đây chỉ là gợi ý. Kết quả này **không** phải approval, không thay gate lúc deploy; Owner là người quyết định.
- Những gì script không đọc được đều tính là chưa có, nên `NO_GO` ở bản nháp là bình thường.
- Approval UAT và production: **chưa có** ở bản nháp. `evaluateGoNoGo` không xét approval; `admin release gate` kiểm approval production lúc deploy.

| Lý do / còn thiếu | Giải thích |
|---|---|
| `backup_plan_missing` | Chưa có bằng chứng backup trước migrate. §7 chỉ là văn bản mẫu. |
| `high_risk_not_acknowledged` | Script không phân loại rủi ro cao. Người duyệt đối chiếu danh mục trong policy và xác nhận. |
| `manifest_not_registered` | Script không đọc DB production nên không biết digest đã đăng ký chưa. Bước 1 (`release-prepare.sh`, mục A8) đăng ký manifest. |
| `migrations_unknown` | Danh sách migration thay đổi so với bản trước, script chưa kiểm tính additive. Chạy `pnpm migration:compat`. |
| `train_missing` | Script không đọc DB nên không biết release train đã mở chưa. `--window` chỉ là khung dự kiến. |
