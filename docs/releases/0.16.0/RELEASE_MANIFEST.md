# Release 0.16.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.16.0` | — |
| Thời điểm production dự kiến | Khung `09:00` ngày 30/12/2026, sớm nhất 08:45 (policy 1.0.3 cho sớm tối đa 15 phút) | Owner chọn trong form 29/12/2026 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `c790a9b6b0f7976423d6d57c712283f065e46d1c` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:30ae713bb4be0c6f657f53b9a4cbb495480fc601f15874868e930584023ed4b2` | build-image run 52500392889 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:163e88f50f1fa778a081b2d8ec94726c497e0170793aa58bc44eda08541c5a88` | build-image run 52500392889 |
| `pipeline_run_id` | `52500392717` (ci) · `52500392889` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `95822153a8feb09aacb0f20fcd0bf659274f341a` (`9582215`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:0af77cc514128277196bec3346102a5cd4c287565665559e1994d37cbf19bd99`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:91577146201bac5b442fb6789816dc5eb3267f9386e29b753752d81d41b0f522` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `9582215`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Assisted run** (#473 MO-16C, sửa lỗi #482) | Giao việc cho người tự chạy Claude Code CLI, Codex hoặc `agy` trên máy mình: tạo lượt, xem brief, gắn link PR. Chỉ nhận PR thuộc repo của project. Migration `0063` | **Bật ngay, không có cờ.** Ai có quyền `dispatch:execute` là dùng được. Server không gọi LLM, không chạy CLI |
| **Nháp tài liệu release bằng AI** (#476 P9-01B, #477 P9-01C) | Tạo nháp bằng Claude API, duyệt (`REVIEWED`: `org_admin`, `maintainer`), công bố (`PUBLISHED`: chỉ `org_admin`, chỉ đổi trạng thái trong DB). Thêm 4 quyền `docs_draft:*`. Migration `0064` | **Tắt**: `DOCS_DRAFT_ENABLED` không đặt. Trang vẫn mở được, tạo nháp bị từ chối `403 docs_draft_disabled`. Chưa chạy với Claude API thật (`UNVERIFIED`) |
| **Dọn `worker_instances` cũ** (#471 OPS-21) | Xoá bản ghi không heartbeat quá 30 ngày, ghi audit số lượng | **Tắt**: `WORKER_INSTANCE_RETENTION_ENABLED` không đặt |
| **Code hỗ trợ policy 1.0.4** (#467 MO-14B, #468 MO-14C) | Đọc được override theo project; bảng override chỉ đọc trên Approval Center. #468 do Claude tự merge sai quy định, Owner chấp thuận giữ (D-2026-12-29-10) | Policy trong image vẫn là `1.0.3`, bảng override rỗng |
| **Evidence connector** (#453 P8-06D, #457 P8-06G) | Link replay PostHog do người dùng dán; từ chối Sentry event sai ID | **Tắt**: `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` không đặt (D-2026-12-28-05) |
| **Script release** (#465 OPS-20, #471, #481) | A9 tách worker đang hoạt động khỏi tổng đăng ký; nhận diện thêm 2 cờ mới | A2 cài khi có `--install-changed-scripts` |
| Test, tài liệu, backlog, quyết định (các PR còn lại) | E2E, isolation test, ADR-017, thiết kế P9-01, DECISION_LOG | Không ảnh hưởng runtime |

## 3. PR merge từ `9582215` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #424 | 2026-12-28 | docs(policy): propose release policy 1.0.4 with per-project train overrides [MO-14] |
| #448 | 2026-12-28 | test(api): multi-org isolation regression for evidence endpoints [P10-02F] |
| #452 | 2026-12-28 | test(e2e): org timezone display E2E [QA-E2E-016] |
| #453 | 2026-12-28 | feat(support): user-pasted PostHog replay links [P8-06D] |
| #455 | 2026-12-28 | test(scripts): separate temp dirs for OPS-03 script tests [CI-TIDY-2] |
| #456 | 2026-12-28 | docs(reports): RC evaluation for release 0.14.0 [P10-07B] |
| #457 | 2026-12-28 | fix(support): reject Sentry event whose eventID differs from requested id [P8-06G] |
| #458 | 2026-12-28 | docs(release): 0.15.0 dossier for the 17:00 train on 2026-12-28 [REL-0150] |
| #459 | 2026-12-28 | docs(backlog): sync after afternoon merges 28/12 [BL-SYNC-1228B] |
| #460 | 2026-12-28 | docs(reports): KI-030 budget check at provider call, not dispatch [KI-030] |
| #461 | 2026-12-28 | docs(release): 0.15.0 post-release report and approval record [REL-0150] |
| #462 | 2026-12-28 | docs(governance): record Owner decisions D-2026-12-28-08..11 |
| #463 | 2026-12-28 | docs(reports): KI-031 worker_instances grows, A9 counts all rows [KI-031] |
| #464 | 2026-12-28 | test(e2e): PostHog replay link form cases [QA-E2E-018] |
| #465 | 2026-12-28 | fix(deploy): A9 counts only recently active worker instances [OPS-20] |
| #466 | 2026-12-28 | docs(reports): lessons learned and flaky test entry after 0.15.0 [P10-08C] |
| #467 | 2026-12-28 | feat(policy): code support for release policy 1.0.4 per-project train overrides [MO-14B] |
| #468 | 2026-12-28 | feat(approvals): show per-project train overrides read-only on Approval Center [MO-14C] |
| #469 | 2026-12-29 | docs(governance): Owner decisions 29/12, ADR-017 accepted, close P8-07 |
| #470 | 2026-12-29 | docs(architecture): propose Claude API release docs draft adapter [P9-01A] |
| #471 | 2026-12-29 | feat(db,api): prune stale worker_instances after 30 days [OPS-21] |
| #472 | 2026-12-29 | docs(governance): record P9-01 decisions D-2026-12-29-09 |
| #473 | 2026-12-29 | feat(runs): assisted run flow for local Claude Code/Codex/agy [MO-16C] |
| #474 | 2026-12-29 | test(e2e): assisted run flow browser E2E [QA-E2E-019] |
| #475 | 2026-12-29 | docs(backlog): sync 29/12 progress |
| #476 | 2026-12-29 | feat(api,db): Claude API release docs draft backend [P9-01B] |
| #477 | 2026-12-29 | feat(api,web): review and publish release docs drafts [P9-01C] |
| #478 | 2026-12-29 | test(e2e): release docs drafts review and publish [QA-E2E-020] |
| #479 | 2026-12-29 | test(e2e): fix confirm dialog race in mock dispatch tests [QA-E2E-021] |
| #480 | 2026-12-29 | docs(governance): record #468 self-merge breach D-2026-12-29-10 |
| #481 | 2026-12-29 | chore(deploy): add DOCS_DRAFT_ENABLED to release flag checks [REL-0160] |
| #482 | 2026-12-29 | fix(runs): keep assisted runs open across API restarts [MO-16C] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 52500392717 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 52500392889 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0063_assisted_runs` | `agent_runs`: cho `worker_id` nhận NULL, thêm 3 cột (`execution_mode` mặc định `worker`, `assisted_tool`, `assisted_pr_url`) và các CHECK | **Sửa bảng đang có**, không xoá dữ liệu |
| `0064_docs_drafts` | Thêm bảng `docs_drafts`; mở rộng CHECK `provider_usage.purpose` thêm `docs_draft` | Bảng mới + nới CHECK |

- A6 phải báo hiện tại `0062`, mong đợi `0064`.
- Job `e2e` không chạy trên commit merge ở `main` (`skipped`). Nó đã đạt ở PR #482, trên đúng cây mã nguồn của `target_sha`.

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `09:00` ngày 30/12/2026. Không có ngoại lệ.
- PR kích hoạt policy 1.0.4 chỉ được merge **sau khi** bản này deploy xong: không có thời gian ân hạn cho manifest 1.0.3 (D-2026-12-28-08, Q6).
- UAT 10 ca của 0.15.0 chưa có kết quả (`UNVERIFIED`).

### 6.1 Trước bước 1

- Merge PR hồ sơ này vào `main` trước. A1 dừng nếu `main` chưa có `docs/releases/0.16.0/manifest.json`.
- Không merge PR nào đổi `deploy/**` vào `main` cho tới khi deploy xong, vì A1 so SHA-256 của `release.sh` trên `main`.
- **Không** phải thêm biến nào vào `app.env`. Giữ **không đặt**: `DOCS_DRAFT_ENABLED`, `WORKER_INSTANCE_RETENTION_ENABLED`, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`, `GEMINI_CODING_ENABLED`, `SDK_AGENT_ENABLED`.
- Bước 1 chạy bằng bản script của 0.15.0 đang cài, nên A5 **chưa** nhận ra `DOCS_DRAFT_ENABLED` và `WORKER_INSTANCE_RETENTION_ENABLED`, và A9 vẫn đếm tổng số worker đăng ký. Hai cờ này được kiểm ở `[3/8]` của `release.sh` mới trong bước 3: nếu thấy chúng trong danh sách thì **không** gõ `yes`.

### 6.2 Bước 1: chuẩn bị

Script đổi từ `9582215`: `release.sh`, `release-prepare.sh`. Các script khác và `compose.yaml` không đổi. `--install-changed-scripts` là bắt buộc. Chạy bằng user thường, không `sudo`:

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/0.16.0/manifest.json --manifest-sha256 0df2beb432257dff8d2a644172160a3a851f3ad5838e9b2db6cd40a63099ad25 --release-sh-sha256 ee86efbf8bbf804417012d0ab03f7672604ef14ef845228e1136a3b80cd766c2 --manifest-digest sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64 --expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED --prev-env /etc/aidevteam/release-0.15.0.env --not-before "2026-12-30 08:45" --github-user-id 228839459 --install-changed-scripts
```

### 6.3 Bước 2: Owner duyệt

Sau khi bước 1 xong, Owner comment đúng một dòng trên **PR của hồ sơ này**, không sửa sau khi gửi. Approval có hiệu lực 120 phút:

```text
/approve-production sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64
```

### 6.4 Bước 3: deploy (từ 08:45)

```bash
/opt/aidevteam/release-run.sh --version 0.16.0 --approval-ref <URL comment ở bước 2>
```

D5 phải báo migration mới nhất `0064_docs_drafts`.

### 6.5 UAT sau deploy (dữ liệu giả)

1. Đăng nhập, đăng xuất bình thường.
2. Danh sách lượt chạy và một lượt chạy cũ hiển thị đúng như trước (kiểm migration `0063`).
3. Trên một task thử, tạo assisted run và mở được brief.
4. Gắn link PR thuộc repo khác: bị từ chối. Gắn PR đúng repo của project: được nhận.
5. Tài khoản `viewer` không tạo được assisted run.
6. Mở tab nháp tài liệu của project: trang tải được, tạo nháp bị từ chối vì tính năng đang tắt.
7. Approval Center: khung `09:00` và `17:00`, không có override.
8. Trang ticket CSKH: khối bằng chứng ngoài báo chưa bật.

Chỉ comment `/approve-uat sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64` **sau khi** làm xong các ca trên. Ở 0.15.0, comment này được gửi trước khi có kết quả UAT.

### 6.6 Lưu ý khi rollback về 0.15.0

- Không cần `migrate down`: code 0.15.0 ghi `agent_runs` luôn có `worker_id`, `execution_mode` lấy mặc định `worker`.
- Khi khởi động, API 0.15.0 chuyển mọi assisted run đang mở sang `INTERRUPTED` và không hiển thị chúng trên giao diện. Dữ liệu vẫn còn trong DB, task được giải phóng để giao lại.

- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 95822153a8feb09aacb0f20fcd0bf659274f341a (api: ghcr.io/residoken-wq/aidevteam-api@sha256:0af77cc514128277196bec3346102a5cd4c287565665559e1994d37cbf19bd99; web: ghcr.io/residoken-wq/aidevteam-web@sha256:91577146201bac5b442fb6789816dc5eb3267f9386e29b753752d81d41b0f522): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:afdc728644cb90cbf13d72da5429ce9d8a7cc47ac94c2b707fdfdf8281e33b64
```
