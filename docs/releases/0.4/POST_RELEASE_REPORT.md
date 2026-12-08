# Release 0.4: Post-release report

> **Trạng thái: `RELEASED`** (production, 08/12/2026 13:56 +07) · Soạn 08/12/2026 · Người soạn: Claude (AI), từ output Owner gửi trong phiên và dữ liệu GitHub API. Claude **không** đăng nhập VPS hay production.
> File này không chứa secret nào. `manifest.json` giữ nguyên, để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `0.4.0` |
| `target_sha` | `2c96348ed055ca32fadab6f81d1b5fd9c6aa5149` |
| Image api (cũng chạy `notifier`) | `ghcr.io/residoken-wq/aidevteam-api@sha256:fff0244412a2179d6fab18fa74ba4c8752357beca1a522712ce89a651af88469` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:c3af543e4c018bf8f83940a78e4e1d99869e3a961040bef3dfcff76feedc0a64` |
| `pipeline_run_id` | ci `47959664816` · build-image `47959664803` |
| `release_manifest_digest` | `sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc` (digest JSON của `manifest.json`, D-2026-12-06-02) |
| Policy | v1.0.2 |
| Môi trường | VPS `192.168.250.40`, web `:3301` qua NPM, `https://aicenter.conix.cloud`; không staging |
| Bản trước (để rollback) | 0.3.0, `0c31870` |

## 2. Approval (nguồn: comment trên PR #178, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| Production (trước deploy) | [#issuecomment-7508552942](https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7508552942) | `228839459` | 2026-12-08T06:42:22Z | Digest khớp, chưa sửa. Deploy 06:56:20Z, trong TTL 120 phút |
| UAT (sau deploy) | [#issuecomment-7509048779](https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7509048779) | `228839459` | 2026-12-08T07:04:18Z | Digest khớp, chưa sửa |
| Production (không dùng) | [#issuecomment-7505933358](https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7505933358) | `228839459` | 2026-12-08T04:28:29Z | Hết hạn 06:28:29Z, trước giờ train |

- Thay đổi rủi ro cao (manifest §6.1): Owner đồng ý trong phiên rằng comment `/approve-production` duyệt cả các mục này (D-2026-12-08-07).
- `APPROVAL_RECORD.md`: Claude soạn; người vận hành/Owner (`228839459`) **đã xác nhận** lúc 2026-12-08T07:28:29Z, trạng thái `RECORDED`.

## 3. Diễn biến (UTC; giờ Việt Nam = UTC+7)

| Thời điểm (UTC) | Sự kiện | Nguồn |
|---|---|---|
| 08/12 04:28:29 | Owner comment `/approve-production` lần 1 (sau đó hết hạn) | GitHub API |
| 08/12 06:42:22 | Owner comment `/approve-production` lần 2 | GitHub API |
| 08/12 06:44 | Claude đối chiếu comment lần 2: hợp lệ | GitHub API |
| 08/12 ~06:49 | Cài `release.sh`, `collect-evidence.sh`, `compose.yaml` mới; checksum khớp `6accab9` | Output Owner |
| 08/12 06:52:40 | Dry-run `release.sh --manual-approval` đạt 8/8 bước | Output Owner |
| 08/12 06:55:53 | Backup `aidevteam-20261208T065553Z.dump`, sha256 `3444c53cf530e788888b88554d454e47a2057d158dfcdd562f5a7b932cd9a192` | Khối tóm tắt |
| 08/12 06:55–06:56 | Migrate `0033` → `0041` | Khối tóm tắt |
| 08/12 06:56:18 | Api: `policy_loaded version=1.0.2` | `docker logs` |
| 08/12 06:56:20 | Notifier: `notifier idle: email disabled`; `deploy.sh` `result=OK` | `docker logs`, `deploy.log` |
| 08/12 sau deploy | Smoke PASS (bỏ smoke công khai); D1–D3, E1 đạt | Output Owner |
| 08/12 07:04:18 | Owner comment `/approve-uat` | GitHub API |

Bằng chứng trên VPS: `/opt/aidevteam/evidence/20261208T065539Z`.

## 4. Kiểm tra sau deploy và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke trên VPS | **PASS** | `smoke_result: PASS (public smoke skipped)` |
| Container | **PASS** | `api`, `web`, `notifier` `Up`, đúng image |
| Policy nạp đúng phiên bản | **PASS** | `policy_loaded version=1.0.2` |
| Notifier nghỉ | **PASS** | `notifier idle: email disabled` |
| Header bảo mật api (FIX-03) | **PASS** | `/health/ready` 200, đủ 5 header |
| Gateway tắt (D-2026-12-08-06) | **PASS** | `/support/embed/frame-policy` → `404` |
| Header domain (ngoài VPS) | **PASS** | `/` → `307`; `nosniff`, CSP, HSTS `max-age=63072000; preload` |
| UAT E2 (7 mục) | **PASS** theo việc Owner ký UAT | Owner báo "E2 done"; không gửi kết quả riêng từng mục |
| Ký UAT | **Đã ký** | `/approve-uat` 07:04:18Z |

## 5. Migration và backup

| Mục | Giá trị |
|---|---|
| Trước deploy | Migration cuối `0032 release_approval_receipts` (runbook A6) |
| Migration áp | `0033_release_trains` … `0041_support_tickets` (9 migration) |
| Backup trước migrate | `aidevteam-20261208T065553Z.dump`, sha256 `3444c53c…cd9a192` |
| Rollback | Không cần. Nếu cần: `deploy.sh --rollback` về 0.3 rồi dừng `notifier` (manifest §7) |

## 6. Sai lệch so với policy và hồ sơ (để Owner quyết định)

| # | Sai lệch | Ảnh hưởng | Đề xuất |
|---|---|---|---|
| S-1 | Deploy 13:56 (+07), **sớm 4 phút** so với mốc train 14:00 | Approval vẫn hợp lệ. Policy 1.0.2 coi 14:00 là mốc gom lô, chưa nói có được deploy trước mốc không | **Owner chấp nhận** trong phiên 08/12: deploy sớm hơn mốc train tối đa khoảng 15 phút là được. Ghi vào DECISION_LOG và bản nháp 1.0.3 ở PR governance sau |
| S-2 | Manifest JSON **chưa** đăng ký vào bảng `release_manifests` trước khi duyệt (D-2026-12-06-02) | Approval Center không hiện release 0.4; gate tự động không dùng được (đã chạy `--manual-approval`) | **Đã xử lý 08/12 sau deploy.** Production chưa có project `aidevteam`; Owner tạo project `aidevteam` trong org `conix` qua giao diện, rồi người vận hành chạy `admin release manifest create conix aidevteam manifest.json 228839459` bằng image api 0.4. Kết quả: `digest=sha256:442e343c…f5bc target_sha=2c96348… created`, khớp digest đã duyệt. Claude không thao tác production (CLAUDE.md §0). Release sau: đăng ký **trước** khi Owner comment |
| S-3 | `APPROVAL_RECORD.md` soạn sau deploy (như 0.3) | Claude đã đối chiếu comment trước C1 nhưng chưa ghi file | Release sau: soạn bản ghi production trước C1 |
| S-4 | Comment `/approve-production` đầu tiên hết hạn trước giờ train | Không ảnh hưởng; đã comment lại | Runbook: comment trong vòng 120 phút trước C1 |

## 7. Bài học

1. **Dán nhiều dòng vào terminal làm mất dòng cuối.** Ở A2–A4, các lệnh `install`, `sed`, `docker pull` web không chạy, nhưng output không báo lỗi. Dry-run A7 bắt được (`unknown argument: --manual-approval` vì `release.sh` vẫn là bản cũ). Runbook sau: mỗi khối một lệnh, kèm lệnh kiểm tra checksum.
2. **Lệnh `docker compose` trong runbook thiếu `--env-file`.** `compose.yaml` cần `IMAGE_API`/`IMAGE_WEB`, nên `docker compose ps/stop` lỗi khi không truyền `host.env` và `release.env`. Đã sửa trong hồ sơ 0.4 (commit `8445492`); 5 tài liệu vận hành khác (`POST_DEPLOY_RUNBOOK`, `OPS_RUNBOOK`, `NOTIFICATIONS`, `AUTH_SETUP`, `RELEASE_AUTOMATION`) còn cùng lỗi, sửa ở PR riêng.
3. **`scripts/post-release-report.mjs` còn tính digest kiểu cũ** (SHA-256 của file), nên báo mọi comment 0.4 là "digest mismatch". Báo cáo này soạn tay từ đối chiếu GitHub API. Cần sửa script theo D-2026-12-06-02 (đụng `scripts/**` chạy trong CI, cần Owner review).
4. **`release.sh` chưa tự kiểm 3 cờ mới** (`SUPPORT_GATEWAY_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED`); bước A5 kiểm tay đạt.

## Owner cần kiểm tra
- [x] Xác nhận `APPROVAL_RECORD.md`.
- [x] S-1: chấp nhận (sớm tối đa khoảng 15 phút).
- [x] S-2: manifest 0.4 đã đăng ký vào `release_manifests` (project `conix/aidevteam`).
- [ ] Đồng ý mở các việc sửa ở §7 mục 2–4.
- [ ] Hồ sơ do AI soạn, cần người review trước khi merge.
