# Release 0.15.0: Release manifest

> **Trạng thái: `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment `/approve-production <digest>` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | `0.15.0` | — |
| Thời điểm production dự kiến | Khung `17:00` ngày 28/12/2026. Hồ sơ trong repo không có deploy ở khung 09:00 ngày 28/12, nên đây là lô đầu tiên trong ngày. Policy 1.0.3: không sớm hơn mốc quá 15 phút | Owner yêu cầu 28/12/2026 (trong phiên): phạm vi = mọi PR merge vào `main` trước 16:30 |
| Repo | `residoken-wq/aidevteam` | — |
| `target_sha` | `95822153a8feb09aacb0f20fcd0bf659274f341a` | DRAFT |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:0af77cc514128277196bec3346102a5cd4c287565665559e1994d37cbf19bd99` | build-image run 52265447074 |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:91577146201bac5b442fb6789816dc5eb3267f9386e29b753752d81d41b0f522` | build-image run 52265447074 |
| `pipeline_run_id` | `52265447135` (ci) · `52265447074` (build-image) | Từ GitHub API |
| `release_manifest_digest` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` | `computeReleaseManifestDigest` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | `81e395edc7958abd17807af34528edb9db25519b` (`81e395e`), api `ghcr.io/residoken-wq/aidevteam-api@sha256:6ee808f624d06de46943382c170579b9119f1266d8e0e0c4bbcc1b4849a450d9`, web `ghcr.io/residoken-wq/aidevteam-web@sha256:7848389bf4d5c914383439bf1bcba90585067300c44816d88fc171cd2a30e594` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.3 | — |

## 2. Phạm vi: những gì thay đổi so với `81e395e`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| **Evidence connector Sentry (tắt mặc định)** (#431 P8-06B, #436 P8-06C, #437 P8-06E, #444 P8-06F) | Migration `0062` thêm 2 bảng `support_product_connector_configs`, `support_ticket_evidence_links`. API cấu hình connector theo môi trường và lấy bằng chứng Sentry theo `sentry_event_id`, chỉ lưu tóm tắt đã che PII. UI cấu hình trên `/support/:slug` và khối "Bằng chứng ngoài" trên chi tiết ticket | **Tắt**: `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` không đặt (D-2026-12-28-05). API trả `404`, UI hiện banner "chưa bật trên máy chủ", không có form hay nút. Không gọi Sentry |
| **Script release** (#443 REL-0150) | `release.sh`, `release-prepare.sh` nhận diện thêm cờ `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` | A2 cài khi có `--install-changed-scripts` |
| **Doc capture** (#435 P9-03E) | `/provider-accounts` thêm thuộc tính `data-capture-mask` cho ô secret (không đổi hiển thị); seed demo chỉ dùng cho capture, bị chặn khi `NODE_ENV=production` | Không đổi hành vi người dùng |
| Script chạy ngoài container (#422, #425, #428, #430, #434) | Preflight G2 chỉ đọc, pipeline video tài liệu FFmpeg, capture | Không chạy trên production |
| Test, tài liệu, backlog, quyết định (#421, #423, #426, #427, #429, #432, #433, #438–#442, #445–#447, #449–#451, #454) | Abuse/isolation test, E2E (evidence, passkey), USER_GUIDE, LESSONS_LEARNED, KNOWN_ISSUES, PENTEST_PLAN, ADR-017 (PROPOSED), DECISION_LOG | Không ảnh hưởng runtime |

## 3. PR merge từ `81e395e` tới `target_sha`

| PR | Ngày | Nội dung |
|---|---|---|
| #421 | 2026-12-27 | docs(release): 0.14.0 dossier for the 17:00 train on 2026-12-27, supersedes 0.13.1 [REL-0140] |
| #422 | 2026-12-27 | feat(scripts): read-only --preflight mode for the G2 harness [MO11-PREFLIGHT] |
| #423 | 2026-12-27 | test(api): cross-org isolation regression for 0.10-0.13 endpoints [P10-02C] |
| #425 | 2026-12-27 | feat(scripts): local FFmpeg doc video pipeline with soft subtitles [P9-04A] |
| #426 | 2026-12-27 | docs(backlog): MO11-PREFLIGHT, P10-02C, P9-04A merged; MO-14 proposal PR open |
| #427 | 2026-12-27 | test(e2e): browser coverage for 0.10-0.14 screens [QA-E2E-014] |
| #428 | 2026-12-27 | feat(scripts): doc video plan, capture assembler and P9-07 pilot report (capture blocked on Windows) [P9-03C] |
| #429 | 2026-12-28 | docs(release): 0.14.0 post-release report and approval record [REL-0140] |
| #430 | 2026-12-28 | chore(ci): run doc-video tests in test:scripts, eslint ignores .claude/** [CI-TIDY-1] |
| #431 | 2026-12-28 | feat(support): evidence connector schema and migration 0062 [P8-06B] |
| #432 | 2026-12-28 | docs(guides): Vietnamese user guide and release FAQ templates [P9-02B] |
| #433 | 2026-12-28 | test(api): JSON-only content-type regression across mutating operations [P10-02D] |
| #434 | 2026-12-28 | feat(scripts): resolve global playwright via NODE_PATH and record pilot capture run [P9-03D] |
| #435 | 2026-12-28 | fix(doc-capture): unblock seed_demo_v1 capture (mask provider secrets cell, support slug, demo seed) [P9-03E] |
| #436 | 2026-12-28 | feat(support): Sentry evidence adapter behind feature flag (mock-tested) [P8-06C] |
| #437 | 2026-12-28 | feat(web): Sentry connector config and ticket external evidence UI [P8-06E] |
| #438 | 2026-12-28 | test(api): /llm-proxy abuse and regression tests [P10-02E] |
| #439 | 2026-12-28 | docs(reports): lessons learned and known issues for 0.6-0.14.0 [P10-08B] |
| #440 | 2026-12-28 | docs(backlog): sync after 28/12 merges; fix UX_FLOWS F-09 permission |
| #441 | 2026-12-28 | docs(ops): sudo for KEK rotation compose commands [KI-029] |
| #442 | 2026-12-28 | docs(reports): manual pentest plan for P10-01 phase B [P10-01E] |
| #443 | 2026-12-28 | fix(deploy): detect SUPPORT_EVIDENCE_CONNECTORS_ENABLED in release flag checks [REL-0150] |
| #444 | 2026-12-28 | docs: evidence connector UI, ops prerequisites; close KI-026 [P8-06F] |
| #445 | 2026-12-28 | test(e2e): support evidence connector UI browser e2e [QA-E2E-015] |
| #446 | 2026-12-28 | docs(arch): propose ADR-017 agent runtimes (Gemini/Codex/Claude Code) [MO-16A] |
| #447 | 2026-12-28 | test(api): abuse tests for support evidence endpoints [P10-01F] |
| #449 | 2026-12-28 | docs(governance): record Owner decisions 27-28/12; close KI-027 |
| #450 | 2026-12-28 | docs(reports): UAT automation coverage for 0.10-0.15 [QA-UAT-015] |
| #451 | 2026-12-28 | test(web): tool-approvals and agent timeline unit tests [QA-WEB-016] |
| #454 | 2026-12-28 | test(e2e): passkey register, step-up and revoke with virtual authenticator [QA-E2E-017] |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên `target_sha`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| `ci` | 52265447135 | completed / success |
| `build-image` (`build (api)`, `build (web)`) | 52265447074 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| `0062_support_evidence_connectors` | Tạo `support_product_connector_configs` và `support_ticket_evidence_links` (FK theo org/product/ticket) | Chỉ thêm bảng mới, không sửa hay xoá bảng cũ |

- A6 phải báo current = `0061`, expected = `0062` trước khi migrate; sau deploy schema = `0062`.
- Code 0.14.0 không đọc 2 bảng mới, nên rollback app về 0.14.0 **không** cần `migrate down`.
- Đã test `migrate up/down/up` trên PostgreSQL thật ở P8-06B (#431).

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: `1.0.3`. Lô này dùng khung `17:00` ngày 28/12/2026. Không có ngoại lệ.
- Backup DB chạy tự động ở `[4/8]`, trước khi migrate `0062`.
- Test tự động cho phạm vi: CI `ci` 52265447135 (gồm job `e2e`: support evidence #445, passkey #454) đều success trên `target_sha`.

### 6.1 Kiểm tra trước bước 1

- Không cần lệnh riêng. Bước 1 A5 tự in **tên** các cờ đang bật và so với `--expected-flags`. Nếu A5 thấy
  `SUPPORT_EVIDENCE_CONNECTORS_ENABLED` thì dừng lại: cờ này phải tắt trên production (D-2026-12-28-05).
- Merge PR hồ sơ này vào `main` **trước** bước 1. A1 clone `main` và dừng nếu chưa có `docs/releases/0.15.0/manifest.json`.

### 6.2 Biến cấu hình

- **Không** phải thêm biến nào vào `app.env`.
- `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`, `GEMINI_CODING_ENABLED`, `SDK_AGENT_ENABLED` giữ **không đặt**. A5 tự phát hiện cả ba.

### 6.3 Đầu vào bước 1 (`release-prepare.sh`)

| Tham số | Giá trị |
|---|---|
| `--manifest-path` | `docs/releases/0.15.0/manifest.json` |
| `--manifest-sha256` | `3fc673ff07cd7b0dad4a2ce2487131b33e4c823e25999e0649e00060e606cf52` (blob trong git, LF) |
| `--release-sh-sha256` | `13fef787ebc1b355c44aff477bf545eebffcbfea2e9b98ec1ec2b4a91790146b` (đổi ở #443) |
| `--manifest-digest` | `sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` |
| `--expected-flags` | `CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` (như 0.14.0) |
| `--prev-env` | `/etc/aidevteam/release-0.14.0.env` |
| `--not-before` | `"2026-12-28 16:45"` |
| `--install-changed-scripts` | **Bắt buộc**: `release.sh`, `release-prepare.sh` đổi ở #443 so với bản đang cài (0.14.0); A2 dừng nếu thiếu cờ này |
| `--github-user-id` | `228839459` |

Script đổi từ `81e395e`: `release.sh`, `release-prepare.sh` (#443). `compose.yaml`, `deploy.sh`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh` không đổi.

Lệnh đầy đủ (user thường, không `sudo`):

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/0.15.0/manifest.json --manifest-sha256 3fc673ff07cd7b0dad4a2ce2487131b33e4c823e25999e0649e00060e606cf52 --release-sh-sha256 13fef787ebc1b355c44aff477bf545eebffcbfea2e9b98ec1ec2b4a91790146b --manifest-digest sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f --expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED --prev-env /etc/aidevteam/release-0.14.0.env --not-before "2026-12-28 16:45" --github-user-id 228839459 --install-changed-scripts
```

Bước 2: Owner comment trên **PR của hồ sơ này**: `/approve-production sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f`.

Bước 3: `/opt/aidevteam/release-run.sh --version 0.15.0 --approval-ref <URL comment bước 2>`.

### 6.4 Sau deploy (operator)

1. `curl -s http://127.0.0.1:3001/health/ready` → `status: ok`, `database: ok`, `migrations: ok`.
2. `release-run.sh` bước D5 phải báo `ok` với migration mới nhất là `0062_support_evidence_connectors` (bước 3 tự chạy, không cần lệnh thêm). Mọi lệnh `docker compose … --env-file /opt/aidevteam/release.env` chạy tay phải có `sudo` (KI-029).
3. Mở `/support/<slug>` và một ticket: khối evidence hiện banner "chưa bật trên máy chủ", không có form hay nút.
4. Chạy checklist UAT 10 ca ở `docs/reports/UAT_015_AUTOMATION_COVERAGE.md` §3.
5. Sau khi UAT đạt mới comment `/approve-uat sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f` (bài học 0.14.0: gửi `/approve-uat` sau hậu kiểm) → Approval Center thấy biên nhận.

### 6.5 Rollback

Migration `0062` chỉ thêm bảng; rollback app về 0.14.0 không cần `migrate down`, 2 bảng mới để nguyên (rỗng vì cờ tắt). `release.sh`/`release-prepare.sh` mới vẫn tương thích ngược (chỉ thêm tên cờ vào danh sách kiểm).

- Mục approval: *(để trống — chỉ Owner duyệt qua comment `/approve-*` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay về release.prev.env.
3. Rollback chủ động về 81e395edc7958abd17807af34528edb9db25519b (api: ghcr.io/residoken-wq/aidevteam-api@sha256:6ee808f624d06de46943382c170579b9119f1266d8e0e0c4bbcc1b4849a450d9; web: ghcr.io/residoken-wq/aidevteam-web@sha256:7848389bf4d5c914383439bf1bcba90585067300c44816d88fc171cd2a30e594): sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của `manifest.json` chuẩn hoá (`computeReleaseManifestDigest`):

```text
sha256:82143f7a94e58691aa38fe8779e539362bae4c073f33ce5cb2fec39a726b3e7f
```
