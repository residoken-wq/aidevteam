# Báo cáo Pilot Video Tài liệu (`P9-07` / `P9-03C`)

| Thuộc tính | Giá trị |
|---|---|
| Task / Milestone | `P9-03C` (bằng chứng pilot cho `P9-07`) |
| Trạng thái chạy pilot thật | `BLOCKED` trên máy runner Windows headless (xem §2) |
| Trạng thái Owner duyệt nội dung (`P9-05`) | `UNVERIFIED` |
| Dữ liệu sử dụng | Chỉ dữ liệu seed giả (`seed_demo_v1`, `example-project`, user `900000001`..`900000003`) |
| Vị trí lưu ảnh/video mục tiêu | Ngoài repo, máy điều phối (không commit ảnh/video vào Git) |

---

## 1. Các hạng mục đã triển khai trong repo

1. **Kế hoạch video hướng dẫn** ([`scripts/doc-video/plans/getting-started.json`](../../scripts/doc-video/plans/getting-started.json)):
   - `plan_id`: `"getting-started"`, gồm 7 cảnh với caption tiếng Việt ngắn gọn, ánh xạ tới các tệp PNG đầu ra tương đối từ [`seed_demo_v1.json`](../operations/capture-plans/seed_demo_v1.json):
     1. `home.png` (`3.0s`): Đăng nhập Control Center và kiểm tra tổ chức đang hoạt động (route `/login` bị chặn theo quy tắc an toàn `P9-03A`, nên luồng bắt đầu tại `/` sau đăng nhập).
     2. `dashboard.png` (`3.5s`): Dashboard tổng quan dự án, task và chỉ số hoạt động.
     3. `projects-list.png` (`3.5s`): Trang Dự án (tạo mới hoặc chọn dự án làm việc).
     4. `project-tasks.png` (`4.0s`): Tạo task mới và bảng Kanban.
     5. `project-task-detail.png` (`3.5s`): Chi tiết task và chuyển trạng thái sang `TODO`.
     6. `workers-list.png` (`3.5s`): Worker mock sẵn sàng nhận dispatch lượt chạy.
     7. `run-detail.png` (`4.0s`): Theo dõi chi tiết lượt chạy, trạng thái và nhật ký thực thi.
2. **Script ghép ảnh từ thư mục capture** ([`scripts/doc-video/assemble-from-capture.mjs`](../../scripts/doc-video/assemble-from-capture.mjs)):
   - Nhận `--plan`, `--capture-dir` (hỗ trợ thư mục ngoài repo, ví dụ ngoài repo, máy điều phối), `--out`, tuỳ chọn `--ffmpeg` và `--force`.
   - Kiểm tra an toàn toàn bộ đường dẫn ảnh tương đối nằm trong `--capture-dir` (chặn `..`, đường dẫn tuyệt đối POSIX/Windows, null byte, symlink thoát khỏi `--capture-dir`), copy sang thư mục làm việc tạm, gọi `buildVideo(...)` trong [`scripts/doc-video/build-video.mjs`](../../scripts/doc-video/build-video.mjs), rồi dọn thư mục tạm.
3. **Bộ test đơn vị** ([`scripts/doc-video/assemble-from-capture.test.mjs`](../../scripts/doc-video/assemble-from-capture.test.mjs)):
   - Kiểm tra schema `getting-started.json`, parse CLI, copy ảnh qua thư mục tạm + gọi `ffmpeg` giả (`shell: false`) + dọn dẹp thư mục tạm, chặn path traversal / thiếu `--capture-dir` / ghi đè `--out`.

---

## 2. Các bước đã chạy và kết quả thực tế

| Bước | Nội dung chạy | Kết quả | Chi tiết |
|---|---|---|---|
| **1. Dựng stack local + seed giả** | PostgreSQL `127.0.0.1:55432` (DB `_test` tạm), migrate + seed giả + allowlist/role, chạy API (`:3911`) + Web standalone (`:3910`), gọi [`seed-demo-vars.mjs`](../../scripts/doc-capture/seed-demo-vars.mjs) | `PASS` | `HEALTH_OK` trên API & Web; `seed-demo-vars.mjs` tạo đủ dữ liệu giả (`taskNumber`, `runId`, `productSlug`, `ticketId`). Đã dừng server và xoá DB tạm sau kiểm tra. |
| **2. Chụp màn hình Playwright** ([`run-capture.mjs`](../../scripts/doc-capture/run-capture.mjs)) | Thử chạy với `--out` ngoài repo và `--out` trong `artifacts/doc-capture/` | `BLOCKED` (`exit 1`) | Hai điểm nghẽn: **(a)** Máy runner Windows headless chưa cài gói `playwright` cho ESM `import("playwright")` (và bị cấm cài dependency/gọi mạng ngoài); **(b)** `run-capture.mjs` dùng `validateOutDir` yêu cầu `--out` nằm trong repo (`artifacts/doc-capture/...`), từ chối đường dẫn ngoài repo. |
| **3. Kiểm thử pipeline video (`node --test`)** | `node --test scripts/doc-video/build-video.test.mjs scripts/doc-video/assemble-from-capture.test.mjs` | `PASS` (`12/12`) | 5 test `assemble-from-capture` (dùng `ffmpeg` giả) và 7 test `build-video` (gồm round-trip `ffmpeg` + `ffprobe` `8.1.1` trên ảnh PNG giả: 1 video stream, 1 `mov_text` subtitle stream). |
| **4. Ghép MP4 thật từ ảnh capture** | Chạy `assemble-from-capture.mjs` / `build-video.mjs` trên bộ ảnh chụp từ Bước 2 | `NOT RUN` (bị chặn bởi Bước 2) | Chưa có bộ ảnh chụp thật từ `run-capture.mjs`; khi chạy đủ trên máy điều phối có `playwright`, đầu ra MP4/SRT/manifest lưu ngoài repo, máy điều phối. |
| **5. Kiểm tra dữ liệu giả / không lộ secret** | Rà soát plan, seed và output test | `PASS` (cho phần đã chạy) | Chỉ dùng dữ liệu seed giả (`example-project`, user `900000001`..`900000003`); chưa có ảnh capture thật để kiểm tra trực quan. |

---

## 3. Giới hạn hiện tại

- **Không TTS (Text-to-Speech):** Video chỉ hỗ trợ phụ đề mềm (`subtitles.srt` + track `mov_text`), chưa có thuyết minh âm thanh.
- **Chưa có nơi lưu artifact chính thức:** Hiện dự kiến đặt ảnh chụp và video đầu ra ngoài repo, máy điều phối; chưa tích hợp tải lên GitHub Release hoặc object storage.
- **Capture Playwright chưa chạy được trên Windows headless hiện tại:** Do thiếu gói `playwright` trong môi trường Node local và `tests/e2e/run-local.sh` không chạy trực tiếp trên Windows; đồng thời `run-capture.mjs` hiện chặn `--out` ngoài repo.

---

## 4. Việc chờ Owner quyết định

1. **Chạy capture pilot trên máy điều phối / Linux CI có `playwright`:** Xác nhận chạy `run-capture.mjs` tại môi trường có `playwright` (dùng `artifacts/doc-capture/` đã gitignore rồi chuyển ra ngoài repo, máy điều phối, hoặc cho phép `--out` ngoài repo trong `run-capture.mjs`) để hoàn tất Bước 2 và Bước 4.
2. **TTS provider (`P9-04B`):** Chốt engine TTS (cục bộ/offline hay dịch vụ ngoài), giọng đọc chuẩn và quy tắc xử lý thời lượng cảnh khi audio dài hơn `duration_s`.
3. **Nơi publish & lưu trữ:** Chốt vị trí lưu `video.mp4`, `subtitles.srt`, `manifest.json` đã duyệt (ví dụ GitHub Release asset theo quyết định `D-2026-12-20-14` hay object storage riêng).
4. **Duyệt nội dung theo `P9-05`:** **`UNVERIFIED`** — Chờ Owner kiểm tra trực quan toàn bộ ảnh chụp (đảm bảo dữ liệu nhạy cảm đã được mask và không có dữ liệu thật) và duyệt manifest video theo quy trình `P9-05A`/`P9-05B` trước khi xuất bản.
