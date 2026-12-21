# Release 0.9.1: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.9.1` | — |
| Thời điểm production dự kiến | `2026-12-21 10:00` (Asia/Ho_Chi_Minh), ngoại lệ một lần ngoài khung `09:00`/`14:00`, xem §6 | Owner yêu cầu trong phiên 21/12/2026 (D-2026-12-21-01) |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:c89f746d8f33f12487fca2add9d90aa9ade8fcabddb80de30f10dfd4e20f47f0` | build-image run 50698090693 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:1ca4f69381964e937ed00f996b7b2b74bb89196e64989a1aaf6923eb922be9aa` | build-image run 50698090693 |
| `pipeline_run_id` | `50698090734` (ci) · `50698090693` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `03e2df3b263623d6fea23adca78c64547ae9574c` (`03e2df3`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `03e2df3`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Chặn giao việc `remote_coding` khi hợp đồng chưa duyệt** (#280, FIX-04) | API dispatch và retry trả 422 `contract_not_approved` ngay lúc giao việc (trước đây chỉ chặn khi Worker nhận việc). Web hiển thị thông báo lỗi tiếng Việt tương ứng | Áp dụng ngay, không cần cờ |
| **Sao chép có phương án dự phòng** (#303 TEST-09, #305 UX-06) | Nút sao chép patch và lệnh `/approve-*`: khi trình duyệt chặn clipboard thì chọn sẵn đoạn văn bản và báo người dùng nhấn Ctrl+C | Chỉ giao diện |
| **Hướng dẫn sử dụng: phần CSKH** (#304 UX-05) | Trang `/guide` thêm 6 bước, thuật ngữ, FAQ về hỗ trợ khách hàng | Chỉ giao diện |
| **Đánh dấu trường nhạy cảm** (#291 P9-03C) | Thuộc tính `data-capture-mask` cho các trường nhạy cảm (chuẩn bị cho chụp màn hình tài liệu) | Chỉ giao diện |
| **Công cụ release 3 bước** (#286 OPS-15) | `deploy/release-prepare.sh`, `deploy/release-run.sh`. 0.9.1 là lần chạy thật đầu tiên (`UNVERIFIED`) | Script trên VPS, không đổi `release.sh` |
| Khác | Sửa `repo-mirror` của worker-runtime (#276), test, tài liệu, hồ sơ 0.9.0 | Không ảnh hưởng hành vi production |

- **Không** có migration, **không** có quyền RBAC mới, **không** có cờ mới, **không** cần đổi `app.env`.
- Cờ đang bật giữ nguyên như 0.9.0: `CLAUDE_MANAGER_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED` (`--expected-flags` ở bước 1). Nếu A5 cho thấy khác thì dừng.
- PR #292, #294, #295, #296, #297, #299, #302 **không** thuộc 0.9.1 (chưa merge tại `dea8eb8`).

## 3. PR merge từ `03e2df3` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #276 | 2026-12-20 | fix(worker-runtime): 8.3 tmpdir in repo mirror + longer unit test timeouts [TEST-02] |
| #277 | 2026-12-20 | release: 0.9.0 manifest frozen at 03e2df3 + production runbook [REL-0.9.0] |
| #278 | 2026-12-20 | test(e2e): cover remote_coding dispatch lock by contract state [E2E-14] |
| #279 | 2026-12-20 | docs(reports): refresh known issues and lessons learned for 0.5-0.8 [DOC-KI09] |
| #280 | 2026-12-20 | fix(api,web): gate remote_coding dispatch on approved contract [FIX-04] |
| #281 | 2026-12-20 | docs(release): end-user release notes for 0.9.0 [DOC-RN090] |
| #282 | 2026-12-20 | feat(scripts): runbook reprints summary.txt and adds PowerShell E1 [OPS-14] |
| #283 | 2026-12-20 | test(db): compare closed_at backfill with the database clock [TEST-04] |
| #284 | 2026-12-20 | docs(ux): refresh UX_FLOWS screens and flows up to 0.9.0 [DOC-UXF09] |
| #285 | 2026-12-20 | docs(release): 0.9.0 post-release report and approval record [REL-090] |
| #286 | 2026-12-20 | feat(deploy): 3-step release tooling, remove old runbook generator [OPS-15] |
| #287 | 2026-12-20 | docs(release): record E1 PASS and UAT decision for 0.9.0 [REL-090] |
| #288 | 2026-12-20 | test: map UAT-09 cases to automated tests and fill gaps [TEST-05] |
| #289 | 2026-12-20 | docs(governance): record Owner decisions from 20/12 forms [DL-2012] |
| #290 | 2026-12-20 | docs(reports): update known issues and lessons after 0.9.0 [DOC-KI10] |
| #291 | 2026-12-20 | feat(web): mark sensitive fields with data-capture-mask [P9-03C] |
| #293 | 2026-12-20 | test(e2e): cover status feedback copy button (UAT-09-28) [TEST-06] |
| #298 | 2026-12-20 | docs(reports): flaky test audit for KI-017 [TEST-07] |
| #300 | 2026-12-20 | test(db): reuse migrated schema in beforeAll for migration tests [TEST-08] |
| #301 | 2026-12-20 | docs(support): mark SLA and SEV3/SEV4 owner answers [DOC-SEV] |
| #303 | 2026-12-20 | fix(web): select patch text when clipboard is blocked; E2E for patch actions [TEST-09] |
| #304 | 2026-12-20 | feat(web): add customer support section to user guide [UX-05] |
| #305 | 2026-12-21 | fix(web): copy approve command with selection fallback [UX-06] |
| #306 | 2026-12-20 | test(db): raise migration test timeouts and reuse schema where safe [TEST-10] |
| #307 | 2026-12-20 | test(e2e): cover guide support section and a11y of support pages [E2E-17] |
| #308 | 2026-12-20 | test(api): fix clock-skew and seed timeout in integration tests [TEST-11] |
| #309 | 2026-12-20 | docs(reports): update KI-017 and flaky-test lessons [DOC-KI11] |
| #310 | 2026-12-20 | docs(backlog): add PR notes from 20-21/12 night [DOC-BL21] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 50698090734 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 50698090693 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| (không có) | — | — |

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3` (khung train `09:00`, `14:00`; deploy sớm tối đa 15 phút).
- **Ngoại lệ một lần (D-2026-12-21-01):** Owner yêu cầu trong phiên 21/12/2026 đổi giờ deploy hôm nay sang **10:00**, vì hồ sơ 0.9.1 chưa sẵn sàng cho khung 09:00. Ngoại lệ chỉ áp dụng cho 0.9.1 ngày 21/12/2026; không đổi `policies/approval-policy.yaml`. Mọi gate khác giữ nguyên: approval production đúng digest §8, `ttl_minutes: 120`, kiểm A1–A9 và D1–D5. Bước 1 dùng `--not-before "2026-12-21 10:00"`. Ngày 21/12 vẫn tối đa 2 lô; lô 10:00 tính thay cho khung 09:00.
- Merge PR này = Owner chấp nhận ngoại lệ trên. Approval vẫn chỉ là comment `/approve-production`.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 03e2df3b263623d6fea23adca78c64547ae9574c (api: ghcr.io/residoken-wq/aidevteam-api@sha256:4663b0bc5e8f11724bcd0d57071a39b1c6a358557124d9188562a010943dfc00; web: ghcr.io/residoken-wq/aidevteam-web@sha256:285538fde92f4925b9ecf4f6ef60730a48a5205ec6246f529f54d4634349bbf1): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea
```
