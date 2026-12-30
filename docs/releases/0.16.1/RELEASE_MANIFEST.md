# Release 0.16.1: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.16.1` | — |
| Thời điểm production dự kiến | Khung `17:00` ngày 30/12/2026, sớm nhất 16:45 | Owner chọn trong form 30/12/2026 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `2cbc5daaf5aed90440b522fadd153d759e8b4fd8` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:16ed4b9b1a64d45831843bcbda6dc5d7f90d891db37321b1bca17760215211d7` | build-image run 52679129582 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:6d63d3dcb7c9c078aec7698fc5201358fa25063d510ecc5c352e17257eaedd42` | build-image run 52679129582 |
| `pipeline_run_id` | `52679129523` (ci) · `52679129582` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `c790a9b6b0f7976423d6d57c712283f065e46d1c` (`c790a9b`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:30ae713bb4be0c6f657f53b9a4cbb495480fc601f15874868e930584023ed4b2`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:163e88f50f1fa778a081b2d8ec94726c497e0170793aa58bc44eda08541c5a88` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.4 | — |

## 2. Phạm vi: những gì thay đổi so với `c790a9b`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Policy 1.0.4** (#484 MO-14D) | Policy trong image chuyển từ `1.0.3` sang `1.0.4`. `project_overrides: []` nên khung giờ và số lô không đổi | **Bật ngay.** D1 phải báo `policy_loaded version=1.0.4` |
| **Số liệu run** (#486 MO-16G) | Run kẹt và agent monitor không còn tính assisted run (loại run này không có worker nên trước đây bị báo nhầm) | **Bật ngay** |
| **Thông báo lỗi** (#487 MO-16H) | Lỗi của assisted run hiện bằng tiếng Việt, có hướng xử lý | **Bật ngay** |
| **Script release** (#496 OPS-22, #497 OPS-23) | `release-prepare.sh` từ chối `--not-before` không trùng khung policy; tool hồ sơ tự sinh lệnh 3 bước | Bước 1 cài script mới; việc chặn có tác dụng **từ release sau** |
| Test, tài liệu, backlog (các PR còn lại) | Test cách ly, test migration, E2E, hướng dẫn, quyết định | Không ảnh hưởng runtime |

## 3. PR merge từ `c790a9b` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #483 | 2026-12-29 | docs(release): 0.16.0 dossier for the 09:00 train on 2026-12-30 [REL-0160] |
| #484 | 2026-12-30 | feat(policy): activate release policy v1.0.4 (merge after 0.16.0) [MO-14D] |
| #485 | 2026-12-29 | docs(guide): document assisted runs and docs drafts [P9-02C] |
| #486 | 2026-12-30 | fix(api): exclude assisted runs from stuck-run metrics and agent monitor [MO-16G] |
| #487 | 2026-12-29 | fix(web): clear Vietnamese messages for assisted run errors [MO-16H] |
| #488 | 2026-12-29 | test(api): add assisted runs and docs drafts isolation/abuse suites [P10-02G] |
| #489 | 2026-12-30 | docs(reports): add 0.16.0 UAT walkthrough and test coverage [QA-UAT-016] |
| #490 | 2026-12-29 | test(db): add dedicated migration test for 0063_assisted_runs [QA-MIG-063] |
| #491 | 2026-12-29 | docs(backlog): sync P9-02, P10-02, MO-14, MO-16 with 29/12 evening PRs [BL-SYNC-1229B] |
| #492 | 2026-12-30 | docs(release): 0.16.0 post-release report and approval record [REL-0160] |
| #493 | 2026-12-30 | docs(governance): record policy 1.0.4 activation and release 0.16.0 decisions [GOV-1230] |
| #494 | 2026-12-30 | docs(ops): add sudo to operator docker compose commands [DOC-KI-029] |
| #495 | 2026-12-30 | docs(reports): add 0.16.0 lessons learned, correct the not-before lesson [P10-08C] |
| #496 | 2026-12-30 | fix(deploy): reject a --not-before outside the release windows [OPS-22] |
| #497 | 2026-12-30 | feat(scripts): generate the 3-step operator commands in release:dossier [OPS-23] |
| #498 | 2026-12-30 | test(e2e): approvals page shows both policy windows and no override [E2E-022] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 52679129523 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 52679129582 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| (không có) | — | — |

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.4`. Lô này dùng khung `17:00` ngày 30/12/2026. Đây là lô thứ 2 trong ngày (lô 1: 0.16.0, khung `09:00`), đúng giới hạn 2 lô/ngày, mỗi khung 1 lô. Không có ngoại lệ.
- Manifest ghi policy `1.0.4` trong khi production còn chạy `1.0.3`. Đã đọc code 0.16.0: lệnh đăng ký ở A8 chấp nhận manifest `1.0.4`, chỉ bước gắn train và gate mới so với policy đang chạy; release này không dùng hai bước đó.
- Job `e2e` không chạy trên commit merge ở `main`. Nó đã đạt ở PR #498.
- Kết quả từng ca UAT của 0.15.0 (10 ca) và 0.16.0 (8 ca) vẫn chưa có (`UNVERIFIED`).

### 6.1 Trước bước 1

- Merge PR hồ sơ này vào `main` trước. A1 dừng nếu `main` chưa có `docs/releases/0.16.1/manifest.json`.
- Không merge PR nào đổi `deploy/**` vào `main` cho tới khi deploy xong; nếu `deploy/**` thay đổi trên `main` trước bước 1, phải kiểm tra và cập nhật lại `--release-sh-sha256` của `deploy/release.sh` tại `origin/main`.
- Đảm bảo cờ đang bật trong app.env khớp `--expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (A5 dừng nếu khác).
- **Không** phải thêm biến nào vào `app.env`. Giữ **không đặt**: `DOCS_DRAFT_ENABLED`, `WORKER_INSTANCE_RETENTION_ENABLED`, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`, `GEMINI_CODING_ENABLED`, `SDK_AGENT_ENABLED`.

### 6.2 Bước 1: chuẩn bị

Các script deploy trong danh sách so sánh của `release-prepare.sh` trên `main` không đổi từ `c790a9b` (chỉ `release-prepare.sh` đổi, A2 luôn tự cài file này). A6 phải báo `0064`, không có migration mới. Chạy bằng user thường, không `sudo`:

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/0.16.1/manifest.json --manifest-sha256 37e46a7397bd5d00c1e40638d12a5c3fea6ab955dd51ef631cc646258dfbe339 --release-sh-sha256 ee86efbf8bbf804417012d0ab03f7672604ef14ef845228e1136a3b80cd766c2 --manifest-digest sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0 --expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED --prev-env /etc/aidevteam/release-0.16.0.env --not-before "2026-12-30 17:00" --github-user-id 228839459
```

### 6.3 Bước 2: Owner duyệt

Sau khi bước 1 xong, Owner comment đúng một dòng trên **PR của hồ sơ này**, không sửa sau khi gửi. Approval có hiệu lực 120 phút:

```text
/approve-production sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0
```

### 6.4 Bước 3: deploy (từ 16:45)

```bash
/opt/aidevteam/release-run.sh --version 0.16.1 --approval-ref <URL comment ở bước 2>
```

### 6.5 UAT sau deploy (dữ liệu giả)

1. Đăng nhập, đăng xuất bình thường.
2. Trang duyệt release (`/approvals`): có khung `09:00` và `17:00`, không có override, không báo lỗi policy.
3. Trên một task thử, tạo assisted run rồi mở trang số liệu (`/metrics`): số run kẹt không tăng vì run này.
4. Ở run đó, gắn PR của repo khác: bị từ chối, thông báo tiếng Việt nói PR không thuộc repository đã liên kết với dự án.
5. Huỷ assisted run thử; mở một lượt chạy cũ vẫn hiển thị đúng.

Chỉ comment `/approve-uat sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0` **sau khi** làm xong các ca trên.

### 6.6 Lưu ý khi rollback về 0.16.0

- Không có migration nên không phải xử lý dữ liệu.
- Production sẽ quay lại policy `1.0.3`, trong khi repo vẫn ở `1.0.4`. Khung giờ và số lô của hai bản giống nhau.

- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về c790a9b6b0f7976423d6d57c712283f065e46d1c (api: ghcr.io/residoken-wq/aidevteam-api@sha256:30ae713bb4be0c6f657f53b9a4cbb495480fc601f15874868e930584023ed4b2; web: ghcr.io/residoken-wq/aidevteam-web@sha256:163e88f50f1fa778a081b2d8ec94726c497e0170793aa58bc44eda08541c5a88): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:2f9ad8fe28b6b527f6d95aa1949f3918d84c1231b08c3299f293822dcf9493e0
```
