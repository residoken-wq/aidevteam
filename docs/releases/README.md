# Hồ sơ release

Mỗi thư mục `docs/releases/<X.Y>/` (bản vá: `docs/releases/<X.Y.Z>/`, ví dụ `0.9.1/`) là hồ sơ của một release: `RELEASE_MANIFEST.md`, `manifest.json`, `UAT_CHECKLIST.md`, `APPROVAL_RECORD.md`, `POST_RELEASE_REPORT.md`.

**Về `PRODUCTION_RUNBOOK.md` trong 0.1–0.9:** đây là **hồ sơ lịch sử**, ghi lại cách các release đó đã được deploy (các bước A–G chạy tay). Giữ lại để đối chiếu approval record và báo cáo sau release. **Không** dùng các file này làm hướng dẫn cho release mới.

**Release mới (từ 0.9.1):** deploy theo 3 bước ở `docs/operations/RELEASE_AUTOMATION.md` §5.0:

1. `release-prepare.sh`: chuẩn bị và chạy thử, đọc image/digest/migration từ `manifest.json`.
2. Owner comment `/approve-production <digest>` trên PR manifest; Claude đối chiếu.
3. `release-run.sh`: release và kiểm tra sau deploy.

Sau đó UAT theo `UAT_CHECKLIST.md` và Owner comment `/approve-uat <digest>`.

Thư mục `next/` chứa bản nháp cho release sắp tới.
