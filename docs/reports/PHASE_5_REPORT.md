# PHASE 5 REPORT: Tích hợp GitHub và vòng QA (chốt 05/12/2026)

> Nguồn số liệu: `docs/backlog/issues-import.json` (`node scripts/progress.mjs`), lịch sử PR trên `residoken-wq/aidevteam`.
> Báo cáo này viết bù: Phase 5 lẽ ra phải có báo cáo ngay khi chốt, và các task lớn lẽ ra phải có báo cáo tình hình riêng.

## 1. Tóm tắt điều hành

| Mục | Giá trị |
|---|---|
| Phase 5 | **11/11 task xong**: 10 MERGED và 1 DONE (P5-01, tài liệu và đăng ký App) |
| Toàn backlog | Phase xong **6/11**, task xong **68/111** (61%) |
| Release 0.1 | 31/31, đã lên production 02/12 (D-2026-12-02-08) |
| Còn lại | **5 phase (6–10), 43 task** |
| CI trên `main` sau #103 | `main-guard` pass ở lần chạy thật đầu tiên (run 47460909011) |

Kết quả chính:
- Control Center nhận và đồng bộ dữ liệu GitHub qua App `conixaicenter`:
  - webhook có HMAC, chống replay và dedupe;
  - đồng bộ repo, PR, issue, check và status.
- Từ task contract đã duyệt, Control Center tạo được issue và gắn PR với task theo quy ước branch.
- Claude review PR với verdict do server quyết định, và đăng check `claude-review` khi người bấm.
- Vòng review → sửa có trần số lần. Hết lượt thì chuyển sang người xử lý (escalation).
- CI chỉ chạy E2E và build image khi PR đổi mã liên quan. Có script smoke chạy tay sau deploy.
- `main-guard` phát hiện push lên `main` không đi qua PR, PR do bot merge, hoặc CI không xanh.
- Mọi tính năng gọi ra ngoài đều **tắt mặc định** bằng cờ. Claude review và đăng check chỉ chạy khi người bấm (D-2026-12-04-01).

## 2. Task và PR

| Task | Nội dung | PR | Ghi chú |
|---|---|---|---|
| P5-01 | Đăng ký GitHub App, ma trận quyền | #73, #74, #79 | Giai đoạn 2: PR/Issues/Checks ghi; Contents chỉ đọc (D-2026-12-01-06) |
| P5-02 | Webhook receiver | #75 | HMAC trên raw body, dedupe, tắt mặc định |
| P5-03 | Đồng bộ repo/issue/PR/check/status | #78, #88 | Migration 0025; liên kết repo ↔ project chỉ qua CLI admin (D-2026-12-01-05) |
| P5-04 | Tạo issue từ contract đã duyệt | #91 | Duyệt bằng hash SHA-256; sửa contract thì mất duyệt |
| P5-05 | Branch/worktree và gắn PR ↔ task | #93 | `ai/t<n>-<slug>`, không gắn PR từ fork |
| P5-06 | Claude review PR, verdict có cấu trúc | #95 | Redact trước khi gửi; dùng chung trần chi tiêu $100/tháng |
| P5-07 | Đăng check `claude-review` tin cậy | #98 | Chỉ tin check của App ID đã cấu hình |
| P5-08 | Vòng review → sửa có trần | #99 | Người bấm, trần 2 lần; không có trạng thái task `BLOCKED` (D-2026-12-05-01) |
| P5-09 | CI theo thay đổi, smoke sau deploy | #100 | Không staging (D-2026-12-02-03) |
| P5-10 | Kiểm chứng ruleset, main-guard | #103 | Không CodeQL (D-2026-12-05-02) |
| P5-11 | UI GitHub/PR/check của project | #81 | Chỉ đọc |

PR hỗ trợ trong phase:
- quyết định và backlog: #80, #82, #92, #94, #96, #102;
- backup ngoài VPS (OPS-02, R-33): #97;
- chính sách tự merge PR rủi ro thấp: #101.

## 3. Evidence
- CI xanh trên mọi PR đã merge, theo `gh pr checks` trước khi merge.
- **Ngoại lệ:** #96 bị merge khi CI còn pending; sau đó CI pass. Đã thêm quy tắc chỉ merge khi mọi check xanh.
- Test lúc chốt phase:
  - contracts 363, db 22, web 94, api 239, worker-runtime 73;
  - test script 41;
  - `test_changes_filter.sh` 25, `test_smoke.sh` 19, `test_offsite_encrypt.sh` 14.
- Mutation test có cho mọi chốt bảo mật được task card nêu. Kết quả ghi trong mô tả từng PR.
- `ruleset-evidence` chạy thật trên repo ngày 05/12: **NOT_ENFORCED**. E1–E4 FAIL vì `main` chưa có ruleset. Kết quả khớp hiện trạng G-04.
- Lỗi nghiêm trọng do Claude QA phát hiện và sửa trước merge:
  - P5-09: E2E bị bỏ qua âm thầm khi job `changes` lỗi;
  - P5-10: App có quyền `checks:write` có thể đăng check `ci` giả để che `ci` thật đang đỏ.

## 4. Còn mở, mang sang phase sau

| Mục | Trạng thái | Ai làm |
|---|---|---|
| G-04: bật ruleset cho `main` (phương án 1) | `DEFINED – NOT ENFORCED`; `main-guard` mới chỉ phát hiện, chưa chặn | Owner |
| R-33: bản sao backup ngoài VPS, bước B1–B7 | Code đã merge (#97), chưa cài đặt | Owner |
| Kiểm tra cron backup trên VPS | Chưa có kết quả | Owner |
| Bật các cờ GitHub (`GITHUB_ISSUES_ENABLED`, `CLAUDE_PR_REVIEW_ENABLED`, `GITHUB_CHECKS_PUBLISH_ENABLED`) trên production | Đang tắt; bật cần Owner quyết định | Owner |
| P4-12 (legacy adapter router) | OPTIONAL, chưa làm | — |

## 5. Phần còn lại của backlog

| Phase | Nội dung | Task còn | Ghi chú |
|---|---|---|---|
| 6 | Release train, hotfix, human approval | 10 | P6-06 đã merge (bản rút gọn của Release 0.1); P6-07 `NOT AVAILABLE ON PLAN` (không tính) |
| 7 | Dashboard vận hành, độ tin cậy | 8 | |
| 8 | Hỗ trợ người dùng cuối, CSKH | 11 | Có pilot HULA ERP (P8-11) |
| 9 | Tài liệu, đào tạo tự động | 7 | Cần xác minh điều khoản Codex, FFmpeg, TTS |
| 10 | Hardening, UAT, release | 7 | P10-06 `NOT AVAILABLE ON PLAN` (không tính) |
| **Tổng** | | **43** | |

Phase 6 đụng tới policy, approval và state machine của release. Theo CLAUDE.md §7, các phần này cần Owner duyệt trước khi giao việc.

## Owner cần kiểm tra
- [ ] Đồng ý chốt Phase 5 và **chuyển sang Phase 6**? (cần quyết định, ghi vào DECISION_LOG)
- [ ] Bật ruleset `main` theo `docs/operations/G04_ALTERNATIVES.md`; chọn nguồn GitHub Actions cho required check.
- [ ] Cài backup ngoài VPS B1–B7 (`docs/operations/BACKUP_OFFSITE.md`) và kiểm tra log cron backup.
- [ ] Code do AI viết; mọi PR chạm phần quan trọng vẫn cần người review trước khi merge.
