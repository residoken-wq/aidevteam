# Vận hành AGY Loop Poller (`scripts/agy-loop`)

> Tài liệu hướng dẫn vận hành bộ poller tự động lấy GitHub issue, chạy `agy`, kiểm tra trước khi push, mở PR và theo dõi CI.
> **Lưu ý kiểm chứng:** Toàn bộ logic đã được test với git repo tạm và mock GitHub/agy. Việc chạy thực tế với GitHub API thật, `agy` CLI thật và Windows Task Scheduler trên máy 2 hiện ở trạng thái **`UNVERIFIED`**.

---

## 1. Tổng quan & nguyên tắc an toàn

- **Một lượt chạy (`--once`):** mỗi lần Windows Task Scheduler gọi, poller xử lý tối đa một bước ngắn (hoặc một lượt chạy `agy` có giới hạn thời gian) rồi thoát.
- **Khoá đơn phiên (`poller.lock`):** nằm trong `stateDir`, lưu `pid` và thời điểm bắt đầu. Lần chạy sau thấy `pid` còn sống sẽ thoát `0` ngay; chỉ chiếm lại lock khi `pid` cũ đã chết.
- **Giới hạn ghi trên GitHub (`github-client.mjs`):** chỉ cho phép đúng 3 hành động ghi:
  1. Bình luận trên issue (`POST /repos/<owner>/<repo>/issues/<n>/comments`)
  2. Tạo PR (`POST /repos/<owner>/<repo>/pulls`)
  3. `git push` nhánh `refs/heads/ai/<slug>` (không `--force`, không push `main`).
  - Không có code merge, approve, review, sửa label của issue khác, xoá nhánh, đổi cài đặt repo hay kích hoạt workflow.
- **Con người merge:** mọi PR đều ghi rõ do AI viết và yêu cầu con người review, merge.
- **Chống lộ token:** token đọc từ `tokenFile`, không truyền qua argv/URL/env của `agy`, không ghi vào log, state, comment hay error.

---

## 2. Mẫu Brief trên GitHub Issue

Poller chỉ nhận các issue **đang mở**, có đúng `label` cấu hình, không phải PR, tác giả có `user.type === "User"` và `user.id` nằm trong `allowedAuthorIds` (lấy từ cũ đến mới).

Nội dung issue (`body`) bắt buộc có 3 mục sau:

```markdown
Task: UI-101
Branch: ai/UI-101-header-alignment
Files:
- apps/web/src/components/**
- docs/backlog/*.md

Mô tả công việc:
- Căn chỉnh lại tiêu đề trên màn hình danh sách project.
- Bổ sung unit test tương ứng và chạy `pnpm lint`, `pnpm typecheck`, `pnpm test`.
```

### Quy tắc kiểm tra Brief
- `Task: <ID>`: khớp `^[A-Z][A-Z0-9]{1,15}(?:-[A-Z0-9]{1,16}){1,5}$`.
- `Branch: ai/<slug>`: bắt buộc bắt đầu bằng `ai/`, không chứa `..`, `//`, `@{`, không kết thúc bằng `.` hay `.lock`.
- `Files:`: danh sách glob đường dẫn POSIX tương đối (không `..`, không `\`, không đường dẫn tuyệt đối).
- **Từ chối tự động (mục 2 `docs/governance/SELF_MERGE_POLICY.md`):** mọi glob `Files:` cho phép chạm `CLAUDE.md`, `docs/governance/**`, `policies/**`, `docs/operations/RELEASE_POLICY.md`, `docs/operations/proposals/**`, `docs/releases/**`, `deploy/**`, `.github/**`, `.gitleaksignore`, `.gitignore`, `scripts/**`, `packages/db/migrations/**`, `packages/db/src/schema.ts`, `packages/db/src/admin.ts`, `packages/db/src/seed*`, `apps/api/src/auth/**`, `apps/api/src/rbac/**`, `packages/contracts/src/rbac.ts`, `apps/api/src/approvals/**`, `packages/contracts/src/approval.ts`, `apps/api/src/github/**`, `apps/api/src/manager/**`, `apps/api/src/providers/**`, `packages/worker-runtime/**`, `apps/api/src/config.ts`, `apps/api/src/worker-config.ts`, `.env*`, `packages/contracts/src/task.ts`, `docs/architecture/STATE_MACHINES.md` đều bị từ chối.
- Nếu brief sai định dạng hoặc phạm vào đường dẫn loại trừ, poller bình luận báo lỗi đúng 1 lần (gắn marker ẩn theo SHA-256 của body) và bỏ qua cho tới khi `body` được chỉnh sửa.
- Tiêu đề issue và các comment trên issue **không bao giờ** được đưa vào prompt của `agy`.

---

## 3. Cài đặt cho người vận hành (Máy 2)

> Phần cài đặt thực tế trên máy 2 (`agy` thật, PAT thật, Windows Task Scheduler) hiện là **`UNVERIFIED`**.

1. **Chuẩn bị mã nguồn và thư mục:**
   - Clone repo vào `repoDir` (ví dụ `C:\work\aidevteam`) với nhánh `main` sạch và `origin` trỏ tới GitHub.
   - Tạo `worktreeRoot` (nằm ngoài `repoDir`) và `stateDir`.
   - Đảm bảo `node` (v24.x), `git`, `gitleaks` (v8.30.1) và `agy` đã có trên máy.
2. **Tạo GitHub Token (Operator tự tạo):**
   - Tạo một Fine-grained Personal Access Token (hoặc token bot riêng, không dùng token có quyền admin/merge nếu không cần; khuyến nghị dùng tài khoản/token chỉ có quyền tối thiểu trên đúng repo: `Contents: Read and write`, `Metadata: Read`, `Issues: Read and write`, `Pull requests: Read and write`, `Checks: Read`, `Actions: Read`).
   - Lưu chuỗi token thành **1 dòng duy nhất** vào file `tokenFile` (ví dụ `C:\secrets\agy-loop-token.txt`), hạn chế quyền ACL của file đó chỉ cho tài khoản chạy Task Scheduler.
3. **Tạo file cấu hình `config.json`:**
   - Sao chép [config.example.json](file:///scripts/agy-loop/config.example.json) ra ngoài repo (ví dụ `C:\agy-loop\config.json`).
   - Điền giá trị thật cho `repo`, `label`, `allowedAuthorIds` (mảng số GitHub user ID của người được phép giao việc), `repoDir`, `worktreeRoot`, `stateDir`, `tokenFile`, `agyBin`, `agyModel`, `agySettings`, `gitleaksBin`.
   - `taskTimeoutMinutes`: mặc định và tối đa `120`.
   - `maxFixRounds`: mặc định `2`, tối đa `2`.
   - Không thêm khoá lạ vào JSON (khoá lạ sẽ gây lỗi fail-closed).
4. **Chạy thử chế độ chỉ đọc (`--dry-run`):**
   ```powershell
   node C:\work\aidevteam\scripts\agy-loop\poller.mjs --config C:\agy-loop\config.json --dry-run
   ```
   Kiểm tra log in ra đúng task sẽ nhận và không có thao tác ghi nào lên GitHub.
5. **Tạo Windows Task Scheduler (5 phút/lần) — `UNVERIFIED`:**
   - Trigger: lặp mỗi 5 phút (`Repeat task every: 5 minutes`, Indefinitely).
   - Settings: chọn *"Do not start a new instance"* (bổ sung cho `poller.lock`).
   - Action: `node.exe` với arguments:
     `C:\work\aidevteam\scripts\agy-loop\poller.mjs --config C:\agy-loop\config.json --once`

---

## 4. Vận hành hằng ngày & dừng khẩn cấp (`STOP`)

- **Chạy thủ công một bước:**
  ```powershell
  node scripts/agy-loop/poller.mjs --config C:\agy-loop\config.json --once
  ```
- **Kiểm tra hàng đợi không ghi gì (`--dry-run`):**
  ```powershell
  node scripts/agy-loop/poller.mjs --config C:\agy-loop\config.json --dry-run
  ```
- **Dừng khẩn cấp (`STOP`):**
  Tạo file rỗng tên `STOP` (không phần mở rộng) trong `stateDir`:
  ```powershell
  New-Item -ItemType File -Path "C:\path\to\agy-state\STOP" -Force
  ```
  Khi có file `STOP`, mọi lần chạy tiếp theo sẽ thoát ngay với mã `0`, không gọi GitHub API và không khởi chạy `agy`. Muốn chạy lại thì xoá file `STOP`.

---

## 5. Đọc trạng thái & xử lý `BLOCKED`

Mỗi task được lưu nguyên tử tại `<stateDir>\tasks\<TASK_ID>.json` với vòng đời:

`CLAIMED` → `RUNNING` → `VERIFYING` → `PR_OPEN` → `FIXING` → `GREEN` → `DONE` (hoặc `BLOCKED`).

- **`PR_OPEN`:** Đang chờ check `ci` và `e2e` (cho phép `e2e` ở trạng thái `skipped`) từ `github-actions`.
  - Nếu CI đỏ và `fixRound < maxFixRounds`: poller tải log job lỗi, xoá mã màu ANSI, redact bí mật, cắt 200 dòng cuối, ghi vào file có đánh dấu `UNTRUSTED DATA` rồi chạy `agy` sửa lỗi.
- **`GREEN`:** Đủ điều kiện kiểm tra CI; đã báo cáo trên issue. Chờ con người review & merge PR.
- **`DONE`:** PR đã được merge; poller đã dọn worktree và báo cáo hoàn tất trên issue. Lần chạy sau sẽ nhận issue tiếp theo.
- **`BLOCKED`:** Poller dừng tự động với task này và ghi rõ mục **Owner action required** trong comment trên issue cũng như trong `<stateDir>\tasks\<TASK_ID>.json`:
  - *Body issue thay đổi sau khi claim (`blocked-body-changed`):* Owner kiểm tra thay đổi, đóng/sửa issue hoặc xoá file state nếu muốn chạy lại từ đầu.
  - *Xác minh trước push thất bại (`blocked-verify`):* Đụng file ngoài `Files:`, đụng đường dẫn loại trừ, có merge commit, working tree bẩn, hoặc `gitleaks` trả về mã lỗi khác 0.
  - *Lỗi `agy` xác thực/quota (`blocked-agy-auth-*`):* Owner kiểm tra đăng nhập/quota của `agy` trên máy 2 (poller **không bao giờ** tự đổi tài khoản).
  - *Vượt quá `maxFixRounds` (`blocked-max-fix`):* CI vẫn đỏ sau 2 vòng tự sửa; Owner xem log CI trên PR để xử lý.
  - *PR bị đóng không merge (`blocked-pr-closed`):* Owner kiểm tra lý do đóng PR và dọn state nếu cần.
- **Lỗi GitHub 401/403 hoặc Rate Limit:**
  - `401`/`403` (không phải rate limit): poller dừng ngay với mã thoát `1` và không retry vòng lặp.
  - `429` hoặc `403` rate limit: ghi `rate-limit.json` theo `retry-after` / `x-ratelimit-reset` và các lần chạy kế tiếp tự bỏ qua tới hết thời gian chờ.

---

## 6. Giới hạn đã biết

1. **Cách ly tài khoản OS (`UNVERIFIED`):** Nếu poller chạy dưới tài khoản Windows Administrator (hoặc cùng user sở hữu `tokenFile`), tiến trình `agy` do poller sinh ra — dù không nhận token qua biến môi trường hay tham số — vẫn có quyền hệ điều hành để đọc `tokenFile` trên đĩa nếu truy cập trực tiếp. Để giảm thiểu triệt để hơn cần tách tài khoản OS không phải admin và phân quyền ACL riêng cho `tokenFile` (`UNVERIFIED`).
2. **Quyền merge luôn thuộc về con người:** Poller chỉ dừng ở `GREEN` và không bao giờ tự merge PR.
3. **Chưa kiểm thử tích hợp thật (`UNVERIFIED`):** Tương tác với `api.github.com`, `agy` CLI thật, `gitleaks` thật trong luồng poller và Windows Task Scheduler chưa được chạy trên môi trường thật; mới kiểm thử qua unit test với git repo tạm và mock.
