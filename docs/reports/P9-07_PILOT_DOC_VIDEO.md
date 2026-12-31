# Báo cáo Pilot Video Tài liệu (`P9-07` / `P9-03C` / `P9-03D`)

| Thuộc tính | Giá trị |
|---|---|
| Task / Milestone | `P9-03C`, `P9-03D` & `P9-03E` (bằng chứng pilot cho `P9-07`) |
| Trạng thái chạy pilot thật | `PASS` cho video `getting-started` (7/7 cảnh); `P9-03D`: 26/33 bước; `P9-03E` (28/12/2026): **33/33 bước, exit 0** — xem §2 bước 6 |
| Trạng thái Owner duyệt nội dung (`P9-05`) | `UNVERIFIED` |
| Dữ liệu sử dụng | Chỉ dữ liệu seed giả (`seed_demo_v1`, `example-project`, user `900000001`..`900000003`, `900000006`; provider account `demo-claude-test-01`; manifest giả `scripts/doc-capture/demo-release-manifest.json`) |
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
| **1. Dựng stack local + seed giả** | PostgreSQL `127.0.0.1:55432` (DB `_test` tạm), migrate + seed giả + allowlist/role + `platform grant` cho `900000001`, chạy API (`:3911`) + Web standalone (`:3910`), gọi [`seed-demo-vars.mjs`](../../scripts/doc-capture/seed-demo-vars.mjs) | `PASS` | `HEALTH_OK 200 200` trên API & Web; `seed-demo-vars.mjs` tạo đủ dữ liệu giả (`taskNumber`, `runId`, `productSlug`, `ticketId`). Đã dừng server và xoá DB tạm sau kiểm tra. |
| **2. Chụp màn hình Playwright** ([`run-capture.mjs`](../../scripts/doc-capture/run-capture.mjs)) | Chạy `run-capture.mjs` với `playwright@1.63.0` global qua `NODE_PATH` (Chromium `153.0.8010.12`), plan `seed_demo_v1.json`, xuất ảnh vào `artifacts/doc-capture/p903d/` (gitignore) | `PASS` (7/7 cảnh `getting-started`); `BLOCKED` trọn bộ `seed_demo_v1` (`exit 4`) | Chụp thành công **26/33** bước (đủ **7/7** cảnh cho `getting-started.json` và 5 route nhạy cảm đã có dữ liệu đều mask `#0f172a`). 7/33 bước còn lại bị chặn: (a) `/provider-accounts` có `mask_count=0` vì `apps/web/app/provider-accounts/page.tsx` thiếu `data-capture-mask` sau `MO-06b`; (b) 4 route `/support/example-product*` trả 404 vì `apps/web/app/support/[slug]` nhận `projectSlug` (`example-project`); (c) `/approvals` và `/projects/example-project/members` có `mask_count=0` do chưa seed manifest/member. |
| **3. Kiểm thử pipeline video (`node --test`)** | `node --test scripts/doc-capture/run-capture.test.mjs scripts/doc-video/build-video.test.mjs scripts/doc-video/assemble-from-capture.test.mjs` | `PASS` (`23/23`) | 11 test `run-capture` (gồm resolve `NODE_PATH` bằng module giả), 5 test `assemble-from-capture` (dùng `ffmpeg` giả) và 7 test `build-video` (gồm round-trip `ffmpeg` + `ffprobe` `8.1.1`). |
| **4. Ghép MP4 thật từ ảnh capture** | Chạy `assemble-from-capture.mjs` với `getting-started.json`, `--capture-dir` từ Bước 2, `--out` ngoài repo, máy điều phối | `PASS` | Đã ghép **7 cảnh**, tổng thời lượng **`25s`** (`manifest.total_duration_s: 25`), lưu ngoài repo, máy điều phối. `video.mp4` (`112,752` bytes, `sha256:521a27c27ddf3f1d1ec2ee3b0aac4649fa50eb452202898a0009d54e6de0d5d9`, ffprobe: stream 0 `h264` `1280x800`, stream 1 `mov_text` `25.0s`); `subtitles.srt` (`815` bytes, `sha256:9a60f820161eaf5b4d6f55dc895fdd8ea164c39b93a1386cbe9f61b1a9ee87c1`); `manifest.json` (`2,030` bytes, `sha256:01fad92e3d5c5dad28657a326d8688bbc351b6e395a40eb597648ece5a5750d0`). |
| **5. Kiểm tra dữ liệu giả / không lộ secret** | Tự kiểm tra trực quan toàn bộ 26 ảnh PNG chụp thật từ Bước 2 | `PASS` | Toàn bộ 26 ảnh chỉ chứa dữ liệu seed giả (`org-test-a`, `test-user-01`, `example-project`, `mock-demo-worker`), các route nhạy cảm (`audit`, `inbox`, `members`, `platform-orgs`, `profile`) đều được che bằng `#0f172a`, không lộ token, cookie hay đường dẫn máy điều phối. |
| **6. `P9-03E`: gỡ 3 nhóm lỗi rồi chạy lại** | (a) Gắn `data-capture-mask` vào ô "Cấu hình secret" trên `apps/web/app/provider-accounts/page.tsx` (chỉ thêm thuộc tính, có test). (b) `seed_demo_v1.json` dùng `/support/example-project…`: route `/support/[slug]` nhận **slug dự án**, không phải slug sản phẩm (báo cáo `P9-03D` ghi ngược). (c) `seed-demo-vars.mjs` tạo provider account giả và gán project member giả `900000006` qua API; `run-local.sh` tạo release manifest giả bằng admin CLI có sẵn (`release manifest create`). Không sửa `admin.ts`, seed hay migration. Chạy lại với Playwright `1.63.0` global, PostgreSQL `127.0.0.1:55432` (DB tạm `p903e_capture_test`), API `:3911`, Web `:3910`, đầu ra `artifacts/doc-capture/p903e/` (gitignore) | `PASS` (**33/33**, `CAPTURE_EXIT 0`, `warnings: []`) | `mask_count`: `/approvals` 1, `/projects/example-project/members` 2, `/provider-accounts` 1, `/support/example-project/tickets` 1, ticket detail 4, `/audit` 36, `/inbox` 2, `/members` 4, `/platform/orgs` 4, `/profile` 3. Đã dừng server và xoá DB tạm. **Phát hiện thêm:** trên `/approvals`, dòng "Lệnh duyệt" (`/approve-production sha256:…`) vẫn hiện digest đầy đủ, không có mask (dữ liệu trong ảnh là giả). Runner chỉ kiểm `mask_count > 0` nên không bắt được lỗi này. Cần Owner quyết định có mask dòng này không. |

---

### 2.1 Gắn ảnh và video với release (`P9-07C`)

Lần chụp 28/12/2026 ở trên ghi `release_version: "0.1.0"` lấy từ plan và không có SHA, nên **không chứng minh được ảnh thuộc release nào**. Từ `P9-07C`, version và SHA là tham số bắt buộc lúc chụp và lúc ghép video; script ghép từ chối ảnh thiếu, lẫn hoặc khác release (chi tiết: [`DOC_CAPTURE_PLAN.md`](../operations/DOC_CAPTURE_PLAN.md) §6, [`DOC_VIDEO.md`](../operations/DOC_VIDEO.md) §2.2).

Bộ ảnh và video 28/12 không dùng lại được với script mới. Để đóng `P9-07`, chụp lại từ checkout đúng SHA của release:

```bash
DOC_CAPTURE_OUT=artifacts/doc-capture/<X.Y.Z> \
DOC_CAPTURE_RELEASE_VERSION=<X.Y.Z> DOC_CAPTURE_RELEASE_SHA=<40-hex> \
  bash tests/e2e/run-local.sh

node scripts/doc-video/assemble-from-capture.mjs \
  --plan scripts/doc-video/plans/getting-started.json \
  --capture-dir artifacts/doc-capture/<X.Y.Z> \
  --out <thu-muc-ngoai-repo> \
  --release-version <X.Y.Z> --release-sha <40-hex>
```

| Hạng mục | Trạng thái |
|---|---|
| Chụp lại 33 bước với version/SHA của một release thật | `UNVERIFIED` (chưa chạy) |
| Dựng lại video từ bộ ảnh mới | `UNVERIFIED` (chưa chạy) |
| App đang chạy đúng SHA đã khai | `UNVERIFIED`: app không công bố version/SHA, manifest ghi `operator_supplied`, `release_verified: false` |

---

## 3. Giới hạn hiện tại

- **Không TTS (Text-to-Speech):** Video chỉ hỗ trợ phụ đề mềm (`subtitles.srt` + track `mov_text`), chưa có thuyết minh âm thanh.
- **Chưa có nơi lưu artifact chính thức:** Ảnh chụp và video đầu ra hiện lưu ngoài repo, máy điều phối; chưa tích hợp tải lên GitHub Release hoặc object storage.
- **`P9-03D` đạt 26/33 bước; `P9-03E` đã sửa 7 bước lỗi và đạt 33/33** (xem §2 bước 6). Runner chỉ kiểm tra có ít nhất một vùng mask (`mask_count > 0`), không kiểm tra mọi giá trị nhạy cảm đều đã được che. Vì vậy ảnh vẫn phải được người xem trực quan (`P9-05`).

---

## 4. Việc chờ Owner quyết định

1. **Duyệt PR `P9-03E`** (chạm `apps/web/app/provider-accounts/page.tsx`, chỉ thêm thuộc tính `data-capture-mask`). Quyết định có mask thêm dòng "Lệnh duyệt" trên `/approvals` (digest đầy đủ) hay không.
2. **TTS provider (`P9-04B`):** Chốt engine TTS (cục bộ/offline hay dịch vụ ngoài), giọng đọc chuẩn và quy tắc xử lý thời lượng cảnh khi audio dài hơn `duration_s`.
3. **Nơi publish & lưu trữ:** Chốt vị trí lưu `video.mp4`, `subtitles.srt`, `manifest.json` đã duyệt (ví dụ GitHub Release asset theo quyết định `D-2026-12-20-14` hay object storage riêng).
4. **Duyệt nội dung theo `P9-05`:** **`UNVERIFIED`** — Chờ Owner kiểm tra trực quan toàn bộ ảnh chụp (đảm bảo dữ liệu nhạy cảm đã được mask và không có dữ liệu thật) và duyệt manifest video theo quy trình `P9-05A`/`P9-05B` trước khi xuất bản.
