# Release 0.9.0 — Checklist UAT (Bản nháp)

- **Phiên bản:** `0.9.0`
- **Trạng thái:** `UAT MỘT PHẦN` — 20/12/2026 Owner kiểm mục chặn 1–6 của runbook (PASS) và ký `/approve-uat`; 33 ca dưới đây **chưa chạy** (`UNVERIFIED`)
- **target_sha:** `03e2df3b263623d6fea23adca78c64547ae9574c`
- **manifest digest:** `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867`
- **Người ký UAT:** `residoken-wq` (ký bằng comment `/approve-uat <release_manifest_digest>` trên PR manifest)
- **Khung triển khai dự kiến:** 14:00 ngày 20/12/2026 (Asia/Ho_Chi_Minh)
- **Thời gian mục tiêu thực hiện UAT:** 60 phút

> **Lưu ý:** Đây là bản nháp cho Owner tự chạy UAT sau deploy. Không tự ý điền kết quả khi chưa tự kiểm tra trực tiếp trên môi trường mục tiêu.
> **Dữ liệu thử nghiệm:** Chỉ dùng dự án/task/ticket giả hoặc dự án thử riêng mà Owner tự chọn. Không ghi tên người thật, email, SĐT hoặc secret vào checklist hay ảnh chụp màn hình.
> **Cách ghi kết quả:** Điền cột **Kết quả** bằng `PASS` / `FAIL` / `N/A` kèm ghi chú ngắn ở cột **Ghi chú** (nếu có).

---

## 0. Điều kiện trước khi bắt đầu

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-01 | operator (trên VPS) | So `api_image`/`web_image` trong RELEASE SUMMARY của `release.sh` với `images[]` của `docs/releases/0.9/manifest.json` (app không công bố phiên bản qua `/health`); chạy `deploy/smoke.sh` | Image khớp đúng digest của manifest 0.9.0; preflight in `Manifest OK (release_version=0.9.0, …)`; smoke đạt; `migrate status` cho thấy đã áp tới `0047` | | |
| UAT-09-02 | — | Chuẩn bị tài khoản thử trong allowlist: `org_admin`, `maintainer`, `viewer`, và `project_member` (chưa được gán vào dự án UAT) | Có đủ 4 vai trò để kiểm tra ca dương và ca âm phân quyền | | |

---

## 1. Thẻ tình trạng kết nối GitHub & Đồng bộ repo — UXR-19 (#263), UXR-16 (#261)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-03 | `org_admin` | Mở `/projects/<slug>/github` trên một dự án thử | Thấy thẻ `"Tình trạng kết nối GitHub"` kèm số lượng `<n> repo khả dụng · <m> đã gắn`. Mục App hiển thị một trong hai trạng thái: `"GitHub App: Đã cấu hình"` hoặc `"GitHub App: Chưa cấu hình"` kèm `"GitHub App chưa được cấu hình trên server. Liên hệ người vận hành."` | | |
| UAT-09-04 | `org_admin` | Quan sát mục Webhook và Đồng bộ nền trên thẻ `"Tình trạng kết nối GitHub"` (production đang tắt `GITHUB_WEBHOOK_ENABLED` và `GITHUB_SYNC_ENABLED`) | Mục Webhook hiện `"Webhook: Đang tắt"` kèm `"Webhook đang tắt: repo mới được cấp quyền sẽ không tự hiện. Bấm Đồng bộ từ GitHub sau khi cấp quyền."`; mục Đồng bộ nền hiện `"Đồng bộ nền: Đang tắt"` (nếu chưa từng đồng bộ và chưa có repo khả dụng sẽ hiện `"Gợi ý: Bấm Đồng bộ từ GitHub để tải danh sách repository đã cấp quyền."`) | | |
| UAT-09-05 | `org_admin` | Trên `/projects/<slug>/github`, bấm nút `"Đồng bộ từ GitHub"` (khi GitHub App đã cấu hình) hoặc thử bấm khi App chưa cấu hình | Nếu App đã cấu hình: nút chuyển `"Đang đồng bộ…"`, xong hiện `"Đã đồng bộ <n> repo."`; bấm lại ngay trong vòng 30 giây hiện lỗi `"Vừa đồng bộ xong. Vui lòng đợi ít nhất 30 giây trước khi đồng bộ lại (sync_cooldown)."`. Nếu App chưa cấu hình: hiện thông báo `"GitHub App chưa được cấu hình trên máy chủ (github_app_not_configured)."` | | |
| UAT-09-06 | `viewer` | *(Ca âm)* Mở `/projects/<slug>/github` | Xem được danh sách PR/repo đã gắn (nếu có); **không** thấy thẻ `"Tình trạng kết nối GitHub"`, **không** thấy nút `"Đồng bộ từ GitHub"` hay form gắn/gỡ repo; gọi `GET /api/projects/<slug>/github/status` trả `403` | | |
| UAT-09-07 | `project_member` (chưa gán vào dự án) | *(Ca âm)* Truy cập trực tiếp `/projects/<slug>/github` | Trả `404` và không lộ thông tin repository hay PR của dự án | | |

---

## 2. Tab Hợp đồng của dự án — UXR-17 (#259)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-08 | `maintainer` hoặc `org_admin` | Mở `/projects/<slug>/tasks`, bấm tab `"Hợp đồng"` để tới `/projects/<slug>/contracts` | Trang hiển thị bộ lọc gồm `"Chờ duyệt (<n>)"`, `"Đã đổi sau khi duyệt (<n>)"`, `"Đã duyệt (<n>)"`, `"Chưa có hợp đồng (<n>)"`, `"Tất cả (<n>)"`; task mới có hợp đồng hiện nhãn `"Chờ duyệt"`, task chưa có hợp đồng hiện `"Chưa có hợp đồng"` | | |
| UAT-09-09 | `maintainer` hoặc `org_admin` | Trên `/projects/<slug>/contracts`, bấm nút duyệt hợp đồng của một task đang `"Chờ duyệt"` | Hiện thông báo `"Đã duyệt hợp đồng task #<số>."`; chuyển sang bộ lọc `"Đã duyệt"` thấy task đó với nhãn `"Đã duyệt"` | | |
| UAT-09-10 | `maintainer` hoặc `org_admin` | Mở `/projects/<slug>/tasks/<số>/contract` của task vừa duyệt, sửa nội dung hợp đồng rồi lưu, sau đó quay lại `/projects/<slug>/contracts` | Trigger DB 0026 tự huỷ duyệt: hợp đồng chuyển về trạng thái `"Chờ duyệt"` (không giữ trạng thái `"Đã duyệt"`) | | |
| UAT-09-11 | `maintainer` hoặc `org_admin` | Mở 2 tab cùng lúc trên `/projects/<slug>/contracts` ở trạng thái `"Chờ duyệt"`; tab 1 sửa nội dung hợp đồng (qua `/contract`), tab 2 bấm duyệt trực tiếp khi chưa tải lại trang | Tab 2 nhận kiểm tra `expectedSha256` không khớp và hiện thông báo `"Hợp đồng vừa thay đổi, tải lại để xem bản mới"`, sau đó tự tải lại danh sách mới | | |
| UAT-09-12 | `viewer` | *(Ca âm)* Mở `/projects/<slug>/contracts?status=all` | Xem được danh sách và trạng thái hợp đồng; **không** thấy nút duyệt hay huỷ duyệt trên bất kỳ thẻ hợp đồng nào | | |
| UAT-09-13 | `project_member` (chưa gán vào dự án) | *(Ca âm)* Truy cập trực tiếp `/projects/<slug>/contracts` | Trả `404` và không hiển thị hợp đồng nào | | |

---

## 3. Mẫu "Tính năng lớn", chỉ báo mẫu & 5 cảnh báo chất lượng hợp đồng — UXR-18 (#260)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-14 | `maintainer` | Mở `/projects/<slug>/tasks`, tạo task mới và chọn mẫu `"Tính năng lớn"` | Mẫu điền sẵn 5 câu hỏi AC gợi ý (phân quyền/test âm, dữ liệu cá nhân, migration có rollback, lệnh test, hiệu năng); nếu mô tả nhắc tới tách nhỏ thì hiện gợi ý phù hợp | | |
| UAT-09-15 | `maintainer` | Mở `/projects/<slug>/tasks/<số>/contract`, chọn một mẫu khác trong dropdown khi chưa bấm `"Áp dụng mẫu"` | Dòng trạng thái mẫu hiển thị `"Đang dùng: ..."` kèm badge `"chưa áp dụng — bấm Áp dụng mẫu"` | | |
| UAT-09-16 | `maintainer` | Khi biểu mẫu hợp đồng đang có dữ liệu, bấm `"Áp dụng mẫu"` | Hiện hộp thoại xác nhận: `"Biểu mẫu hiện đang có dữ liệu. Áp dụng mẫu sẽ ghi đè mục tiêu và tiêu chí nghiệm thu hiện tại. Tiếp tục?"` cùng 2 nút `"Xác nhận áp dụng"` và `"Huỷ"` | | |
| UAT-09-17 | `maintainer` | Trên biểu mẫu `/contract`, kiểm tra lần lượt các trường hợp yếu: (1) bỏ trống `allowedPaths`, (2) dưới 3 AC, (3) giữ nguyên văn câu AC mẫu, (4) bỏ trống `testCommands`, (5) mục tiêu có từ như `email`/`ip`/`vị trí` nhưng AC thiếu thông tin lưu trữ/thời hạn | Hiển thị đủ tối đa 5 cảnh báo tương ứng: `"Chưa giới hạn file: agent được sửa mọi file ngoài danh sách cấm."`, `"Ít hơn 3 tiêu chí nghiệm thu: ..."`, `"Có tiêu chí nghiệm thu trùng nguyên văn câu mẫu chung — hãy thay bằng tiêu chí cụ thể cho task này."`, `"Chưa có lệnh test: ..."`, và `"Tính năng có thể thu thập dữ liệu cá nhân: thêm tiêu chí về lưu trữ, thời hạn, quyền truy cập."` | | |

---

## 4. Trạng thái hợp đồng trên trang Task & khoá giao việc `remote_coding` — UXR-21 (#268)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-18 | `maintainer` | Mở `/projects/<slug>/tasks/<số>` với 3 task ở trạng thái `Chưa có`, `Chờ duyệt`, `Đã duyệt` | Khối `"Giao việc cho agent"` → `"1. Hợp đồng"` hiển thị đúng nhãn `"Chưa có"` (nút `"Soạn hợp đồng"`), `"Chờ duyệt"` (nút `"Duyệt ở tab Hợp đồng"` và `"Sửa hợp đồng"`), `"Đã duyệt"` | | |
| UAT-09-19 | `maintainer` | Trên task ở trạng thái `TODO` hoặc `IN_PROGRESS` nhưng hợp đồng chưa duyệt (`Chưa có` hoặc `Chờ duyệt`), chọn worker loại `remote_coding` ở bước `"2. Giao cho worker"` | Nút giao việc bị khoá (disabled) kèm lý do tương ứng: `"Cần hợp đồng trước"` hoặc `"Hợp đồng chưa được duyệt"` | | |
| UAT-09-20 | `maintainer` | Duyệt hợp đồng cho task đó tại tab `"Hợp đồng"`, quay lại `/projects/<slug>/tasks/<số>` và chọn worker `remote_coding` | Nhãn chuyển sang `"Đã duyệt"`, nút giao việc mở lại bình thường | | |
| UAT-09-21 | `viewer` | *(Ca âm)* Mở `/projects/<slug>/tasks/<số>` | Bước `"2. Giao cho worker"` hiển thị nhãn `"Không có quyền"` và không có form giao việc | | |

---

## 5. Review patch agent đề xuất trên trang Lượt chạy — UXR-14 (#252)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-22 | `maintainer` hoặc `viewer` | Mở `/runs/<run_id>` của một lượt chạy có bản ghi `run_patch_proposals` | Hiển thị mục `"Patch agent đề xuất"` với cảnh báo `"Patch do AI đề xuất, cần người đọc kỹ trước khi áp dụng."`, tóm tắt, danh sách file đề xuất sửa, nội dung diff và hướng dẫn `git apply --check <file>` rồi `git apply <file>` | | |
| UAT-09-23 | `maintainer` hoặc `viewer` | Bấm `"Sao chép patch"` và `"Tải file .patch"` trên `/runs/<run_id>` | Nút `"Sao chép patch"` báo `"Đã sao chép patch"` (hoặc `"Đã chọn — nhấn Ctrl+C để sao chép"` nếu trình duyệt chặn clipboard); nút `"Tải file .patch"` tải về file `.patch` | | |
| UAT-09-24 | `maintainer` hoặc `viewer` | Kiểm tra một patch proposal có `redacted = true` (nếu có dữ liệu thử) | Hiện banner cảnh báo: `"Một số dòng giống secret đã được che; patch có thể không áp dụng nguyên vẹn"` | | |
| UAT-09-25 | `project_member` (chưa gán vào dự án) | *(Ca âm)* Truy cập `/runs/<run_id>` thuộc dự án khác | Trả `404` và không xem được nội dung patch | | |

---

## 6. Trang Hướng dẫn sử dụng — UXR-20 (#264)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-26 | `viewer` hoặc `maintainer` | Mở `/guide` từ menu điều hướng | Tiêu đề `"Hướng dẫn sử dụng"`, khối `"Quy trình 7 bước"` hiển thị đủ 7 bước từ `"1. Tạo dự án"` tới `"7. Xem lượt chạy và patch đề xuất"` (bao gồm gắn/đồng bộ repo GitHub, mẫu `"Tính năng lớn"`, viết & duyệt hợp đồng, xem patch `.patch`), cùng phần thuật ngữ và FAQ | | |

---

## 7. Bản nháp phản hồi trạng thái trên trang Ticket hỗ trợ — P8-10B (#267)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-27 | `maintainer` hoặc `org_admin` (có quyền `support_ticket:read`) | Mở `/support/<slug>/tickets/<ticket_id>` trên một ticket thử | Thấy mục `"Bản nháp phản hồi cho người dùng"` kèm banner `"Bản nháp — cần người kiểm tra trước khi gửi. Hệ thống không tự gửi."`, tiêu đề và nội dung bản nháp; không có nút gửi email/tin nhắn ra ngoài | | |
| UAT-09-28 | `maintainer` hoặc `org_admin` | Đổi dropdown `"Ngôn ngữ"` giữa `"Tiếng Việt (vi)"` và `"English (en)"`, sau đó bấm `"Sao chép"` | Bản nháp cập nhật đúng ngôn ngữ đã chọn; bấm `"Sao chép"` báo `"Đã sao chép vào bộ nhớ tạm."` | | |
| UAT-09-29 | `maintainer` hoặc `org_admin` | Kiểm tra ticket chưa có bằng chứng deploy hoặc kiểm chứng sau deploy | Khối `"Lý do chưa thể báo đã sửa:"` hiển thị đúng lý do chặn tương ứng (ví dụ `"Chưa thể báo đã sửa: chưa có bằng chứng deploy"`) | | |
| UAT-09-30 | `project_member` (chưa gán vào dự án / không có `support_ticket:read`) | *(Ca âm)* Truy cập `/support/<slug>/tickets/<ticket_id>` | Bị từ chối quyền xem (`SupportTicketsForbiddenView`) hoặc `404` với dự án chưa được gán | | |

---

## 8. Báo trước "lưu sẽ huỷ duyệt" trên form hợp đồng — UXR-22 (#274)

| ID | Vai trò đăng nhập | Bước thao tác | Kết quả mong đợi | Kết quả | Ghi chú |
|---|---|---|---|---|---|
| UAT-09-31 | `maintainer` | Mở `/projects/<slug>/tasks/<số>/contract` của task có hợp đồng **đã duyệt** | Thấy thông báo `"Hợp đồng này đã được duyệt. Lưu thay đổi sẽ huỷ duyệt — cần duyệt lại trước khi giao việc cho agent coding."`; với hợp đồng chưa duyệt thì không có thông báo này | | |
| UAT-09-32 | `maintainer` | Trên hợp đồng đã duyệt, sửa một ô rồi bấm `"Lưu hợp đồng"`; ở hộp xác nhận bấm `"Huỷ"`, sau đó bấm lưu lại và chọn `"Lưu và huỷ duyệt"` | Bấm `"Huỷ"`: hợp đồng vẫn `"Đã duyệt"` (không lưu). Chọn `"Lưu và huỷ duyệt"`: lưu xong, trang task hiện `"Chờ duyệt"` | | |
| UAT-09-33 | bất kỳ | Mở `/guide`, phần câu hỏi thường gặp | Có câu `"Vì sao hợp đồng đã duyệt lại về Chờ duyệt?"` | | |

---

## Ngoài phạm vi UAT

- **OPS-12 (#265)** (kiểm tra image digest trong release manifest) và **OPS-13 (#262)** (công cụ tạo release runbook): là công cụ vận hành CLI/script nội bộ, không có giao diện người dùng nên **không** nằm trong phạm vi UAT người dùng.

---

## Owner cần kiểm tra

- [ ] Xác nhận lại trên production trạng thái thực tế của `GITHUB_WEBHOOK_ENABLED`, `GITHUB_SYNC_ENABLED` và GitHub App trước khi chạy mục §1 (`UAT-09-03` – `UAT-09-05`).
- [ ] Chuẩn bị sẵn dự án/task/ticket thử (dữ liệu giả hoặc dự án thử riêng) cho các mục §2–§7 để đảm bảo không ảnh hưởng dữ liệu thật.
- [ ] Tự điền cột **Kết quả** (`PASS` / `FAIL` / `N/A`) và **Ghi chú** sau khi kiểm tra xong; nếu đạt, ký `/approve-uat <release_manifest_digest>` trên PR manifest.
