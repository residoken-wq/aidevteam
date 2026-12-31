# Vận hành AGY Loop Poller (`scripts/agy-loop`)

> Tài liệu hướng dẫn vận hành bộ poller tự động lấy GitHub issue, chạy `agy`, kiểm tra trước khi push, mở PR và theo dõi CI.
> **Lưu ý kiểm chứng:** Toàn bộ logic đã được test với git repo tạm và mock GitHub/agy. Việc chạy thực tế với GitHub API thật, `agy` CLI thật và Windows Task Scheduler trên máy 2 hiện ở trạng thái **`UNVERIFIED`**.

---

## 1. Tổng quan & nguyên tắc an toàn

- **Một lượt chạy (`--once`):** mỗi lần Windows Task Scheduler gọi:
  1. Kiểm tra mọi task đang ở `GREEN` (PR đã merge → `DONE`, PR đóng không merge → `BLOCKED`), để task `GREEN` không giữ hàng đợi.
  2. Tiếp tục tối đa **một** task đang chạy (`CLAIMED` / `RUNNING` / `VERIFYING` / `PR_OPEN` / `FIXING`), hoặc nếu chưa có task nào thì nhận issue hợp lệ tiếp theo. Không bao giờ chạy hai job `agy` cùng lúc.
- **Khoá đơn phiên (`poller.lock`):** nằm trong `stateDir`, lưu `pid` và thời điểm bắt đầu. Lần chạy sau thấy `pid` còn sống sẽ thoát `0` ngay; chỉ chiếm lại lock khi `pid` cũ đã chết.
- **Bảo vệ guard trong worktree:** `.agent/` và `.agents/` bị gitignore nên worktree mới không tự có hook/giao thức. Trước **mỗi** lần khởi chạy `agy`, poller sao chép `.agents/hooks.json`, `.agent/AGENT_PROTOCOL.md` và `.agent/bin/agy-settings.json` từ `repoDir` vào worktree; kiểm tra `repoDir/.agent/bin/agy-guard.js` tồn tại, `hooks.json` có lệnh `PreToolUse` gọi `agy-guard.js`, và `git check-ignore` xác nhận cả 3 file copy đều bị ignore (thiếu/sai → `BLOCKED`, không chạy `agy`). Poller lấy SHA-256 của cả 4 file gốc và 3 bản sao trước khi chạy rồi đối chiếu sau khi `agy` kết thúc; bất kỳ thay đổi nào → `BLOCKED`, không push.
- **Giới hạn ghi trên GitHub (`github-client.mjs`):** chỉ cho phép đúng 3 hành động ghi:
  1. Bình luận trên issue (`POST /repos/<owner>/<repo>/issues/<n>/comments`)
  2. Tạo PR (`POST /repos/<owner>/<repo>/pulls`)
  3. `git push` nhánh `refs/heads/ai/<slug>` (không `--force`, không push `main`).
  - Không có code merge, approve, review, sửa label của issue khác, xoá nhánh, đổi cài đặt repo hay kích hoạt workflow.
- **Bảo vệ nhánh `main`:** nhánh `main` được bảo vệ bởi ruleset `main-owner-only`; mọi PR đều ghi rõ do AI viết và yêu cầu con người review, merge.
- **Chống lộ token:** token đọc từ `tokenFile`, không truyền qua argv/URL/env của `agy`, không ghi vào log, state, comment hay error.
- **Log cục bộ (`poller.log`):** Task Scheduler bỏ qua stdout/stderr, nên mọi dòng nhật ký đã được redact và gắn timestamp sẽ ghi nối vào `<stateDir>\poller.log`, xoay vòng 1 lần ở ngưỡng 5 MB (`poller.log.1`). Chế độ `--dry-run` không ghi bất kỳ file nào.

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

### Quy tắc kiểm tra Brief & đường dẫn loại trừ
- `Task: <ID>`: khớp `^[A-Z][A-Z0-9]{1,15}(?:-[A-Z0-9]{1,16}){1,5}$`.
- `Branch: ai/<slug>`: bắt buộc bắt đầu bằng `ai/`, không chứa `..`, `//`, `@{`, không kết thúc bằng `.` hay `.lock`.
- `Files:`: danh sách glob đường dẫn POSIX tương đối (không `..`, không `\`, không đường dẫn tuyệt đối).
- **Từ chối tự động (mục 2 `docs/governance/SELF_MERGE_POLICY.md` + bổ sung bảo vệ repo):** mọi đường dẫn loại trừ được đối chiếu **không phân biệt hoa/thường** (case-insensitive):
  - `CLAUDE.md` (ở mọi thư mục, `**/CLAUDE.md`), `docs/governance/**`, `policies/**`, `docs/operations/RELEASE_POLICY.md`, `docs/operations/proposals/**`, `docs/releases/**`, `deploy/**`, `.github/**`, `.gitleaksignore`, `.gitignore`, `scripts/**`, `packages/db/migrations/**`, `packages/db/src/schema.ts`, `packages/db/src/admin.ts`, `packages/db/src/seed*`, `apps/api/src/auth/**`, `apps/api/src/rbac/**`, `packages/contracts/src/rbac.ts`, `apps/api/src/approvals/**`, `packages/contracts/src/approval.ts`, `apps/api/src/github/**`, `apps/api/src/manager/**`, `apps/api/src/providers/**`, `packages/worker-runtime/**`, `apps/api/src/config.ts`, `apps/api/src/worker-config.ts`, `.env*`, `packages/contracts/src/task.ts`, `docs/architecture/STATE_MACHINES.md`, `package.json`, `**/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `**/.npmrc`, `.agent/**`, `.agents/**`, `**/Dockerfile*`.
- Nếu brief sai định dạng hoặc phạm vào đường dẫn loại trừ, poller bình luận báo lỗi đúng 1 lần (gắn marker ẩn theo SHA-256 của body) và bỏ qua cho tới khi `body` được chỉnh sửa.
- Tiêu đề issue và các comment trên issue **không bao giờ** được đưa vào prompt của `agy`.
- Nội dung `body` (do tác giả trong `allowedAuthorIds` viết) được đưa vào brief như mô tả công việc để agent làm theo nhưng không thể ghi đè hợp đồng thực thi phía trên; brief cũng nhắc agent chạy `pnpm install --frozen-lockfile --prefer-offline` trước tiên vì worktree mới chưa có `node_modules`. Phần log CI thất bại vẫn được đánh dấu `UNTRUSTED DATA`.

---

## 3. Cài đặt cho người vận hành (Máy 2)

> Phần cài đặt thực tế trên máy 2 (`agy` thật, PAT thật, Windows Task Scheduler) hiện là **`UNVERIFIED`**.

1. **Chuẩn bị mã nguồn và thư mục:**
   - Clone repo vào `repoDir` (ví dụ `C:\work\aidevteam`) với nhánh `main` sạch và `origin` trỏ tới GitHub.
   - Đảm bảo trong `repoDir` đã có sẵn bộ guard gitignore: `.agents/hooks.json`, `.agent/AGENT_PROTOCOL.md`, `.agent/bin/agy-settings.json`, `.agent/bin/agy-guard.js`.
   - Guard phải là bản từ chối khi lỗi (từ 31/12/2026). `agy` vẫn chạy lệnh khi hook thoát lỗi hoặc quá giờ, nên bản cũ không an toàn khi chạy không người trực.
   - Poller chạy từ code trong `repoDir`; muốn cập nhật poller thì tạo `STOP`, `git pull` ở `repoDir`, rồi xoá `STOP`.
   - Tạo `worktreeRoot` (nằm ngoài `repoDir`) và `stateDir`.
   - Đảm bảo `node` (v24.x), `git`, `gitleaks` (v8.30.1) và `agy` đã có trên máy.
2. **Tạo GitHub Token (Operator tự tạo — `UNVERIFIED`):**
   - Tài liệu GitHub ghi nhận fine-grained personal access token không hỗ trợ đóng góp ở repository mà người dùng là collaborator và cũng không hỗ trợ Checks API (`https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens`). Vì vậy người vận hành có thể cần dùng **classic personal access token** chỉ bật scope **`public_repo`** và đặt **ngày hết hạn** (`UNVERIFIED`).
   - Nhánh `main` được bảo vệ bởi ruleset `main-owner-only` và bản thân poller không có mã merge PR.
   - Lưu chuỗi token thành **1 dòng duy nhất** vào file `tokenFile` (ví dụ `C:\secrets\agy-loop-token.txt`), hạn chế quyền ACL của file đó chỉ cho tài khoản chạy Task Scheduler.
3. **Tạo file cấu hình `config.json`:**
   - Sao chép [config.example.json](../../scripts/agy-loop/config.example.json) ra ngoài repo (ví dụ `C:\agy-loop\config.json`).
   - Giá trị mặc định mẫu trong `config.example.json`: `agyModel` = `gemini-4-hydrogen-medium`, `agySettings` = `.agent/bin/agy-settings.json`.
   - Điền giá trị thật cho `repo`, `label`, `allowedAuthorIds` (mảng số GitHub user ID của người được phép giao việc), `repoDir`, `worktreeRoot`, `stateDir`, `tokenFile`, `agyBin`, `agyModel`, `agySettings`, `gitleaksBin`.
   - `taskTimeoutMinutes`: mặc định và tối đa `120`.
   - `maxFixRounds`: mặc định `2`, tối đa `2`.
   - Không thêm khoá lạ vào JSON (khoá lạ sẽ gây lỗi fail-closed).
4. **Chạy thử chế độ chỉ đọc (`--dry-run`):**
   ```powershell
   node C:\work\aidevteam\scripts\agy-loop\poller.mjs --config C:\agy-loop\config.json --dry-run
   ```
   Kiểm tra log in ra đúng task sẽ nhận; chế độ này chỉ GET và không ghi bất kỳ file cục bộ hay bình luận nào.
5. **Tạo Windows Task Scheduler (5 phút/lần) — `UNVERIFIED`:**
   - Trigger: lặp mỗi 5 phút (`Repeat task every: 5 minutes`, Indefinitely).
   - Settings: chọn *"Do not start a new instance"* (bổ sung cho `poller.lock`).
   - Chọn *"Run only when user is logged on"*: đăng nhập Google của `agy` từng mất hiệu lực khi chạy ngoài phiên desktop (R-26). Ngắt RDP thay vì sign out.
   - Không đặt giới hạn thời gian chạy của task ngắn hơn 130 phút.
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

- **Claim & attempt:** khi nhận task (hoặc khởi động lại ở `attempt + 1`), poller đăng một comment `claimed` (có `Task`, `Branch`, `Attempt`). Mọi marker bình luận đều gắn số attempt (`<!-- agy-loop:<TASK_ID>:a<N>:<step> -->`).
- **`VERIFYING`:** trước khi push, poller kiểm tra nhánh, working tree sạch, không merge commit, mọi file đổi nằm trong `Files:`, không phạm đường dẫn loại trừ (case-insensitive) và `gitleaks` quét phạm vi `origin/main..HEAD` thoát `0`. Nếu `git push` lỗi: đếm số lần lỗi liên tiếp và chuyển `BLOCKED` sau 3 lần liên tiếp, hoặc `BLOCKED` ngay nếu bị từ chối `non-fast-forward`.
- **`PR_OPEN`:** Đang chờ check `ci` và `e2e` (cho phép `e2e` ở trạng thái `skipped`) từ `github-actions`.
  - Nếu CI đỏ và `fixRound < maxFixRounds`: poller tải log job lỗi, xoá mã màu ANSI, redact bí mật, cắt 200 dòng cuối, ghi vào file có đánh dấu `UNTRUSTED DATA` rồi chạy `agy` sửa lỗi.
- **`GREEN`:** Đủ điều kiện kiểm tra CI; đã báo cáo trên issue. Chờ con người review & merge PR; không giữ hàng đợi của các issue khác.
- **`DONE`:** PR đã được merge; poller đã dọn worktree và báo cáo hoàn tất trên issue.
- **Chờ quota (`notBefore`):** khi `agy` gặp lỗi quota/rate-limit, task không bị `BLOCKED` ngay mà giữ trạng thái để chạy lại sau `now + 60 phút` (`notBefore`; tạo worktree mới nếu là bước đầu, giữ nguyên commit nếu đang ở vòng sửa lỗi và không tiêu tốn thêm `fixRound`). Sau 12 lần chờ vẫn lỗi quota mới chuyển `BLOCKED`. Lỗi xác thực (`401`/chưa đăng nhập) chuyển `BLOCKED` ngay; poller **không bao giờ** đổi tài khoản.
- **`BLOCKED` & tự khởi động lại:** poller ghi rõ mục **Owner action required** trong comment trên issue và trong `<stateDir>\tasks\<TASK_ID>.json`:
  - *Tự khởi động lại khi sửa issue:* nếu task đang `BLOCKED` và **chưa có PR**, khi hash nội dung issue thay đổi so với hash đã lưu, poller tự nhận lại ở `attempt + 1` (không cần xoá file state).
  - *Body issue thay đổi sau khi claim (`blocked-body-changed`):* poller lưu luôn hash mới khi block, để tránh tự chạy lại ngay ở lần poll kế tiếp; chỉ một lần sửa tiếp theo (nếu chưa có PR) mới kích hoạt `attempt + 1`.
  - *Issue bị đóng hoặc gỡ label (`blocked-issue-unavailable`):* khi ở `CLAIMED`, `RUNNING` hoặc `FIXING` mà issue không còn trong danh sách issue mở có label, poller chuyển `BLOCKED` mà không chạy `agy`.
  - *Lỗi guard (`blocked-guard-*`, `blocked-guard-tamper-*`):* thiếu file guard, `hooks.json` thiếu `PreToolUse` gọi `agy-guard.js`, bản sao không bị gitignore, hoặc SHA-256 thay đổi sau khi chạy `agy`.
  - *Agent báo `blocked`/`failed` (`blocked-status-*`):* comment `BLOCKED` đính kèm `summary` và `questions` từ status JSON của agent (không yêu cầu `commit`).
  - *Xác minh trước push / push thất bại (`blocked-verify`, `blocked-push`):* đụng file ngoài `Files:`/loại trừ, có merge commit, tree bẩn, `gitleaks` lỗi, `non-fast-forward` hoặc push lỗi 3 lần liên tiếp.
  - *Vượt quá `maxFixRounds` (`blocked-max-fix`):* CI vẫn đỏ sau 2 vòng tự sửa.
  - *PR bị đóng không merge (`blocked-pr-closed`):* Owner kiểm tra lý do đóng PR.
- **Lỗi GitHub 401/403 hoặc Rate Limit:**
  - `401`/`403` (không phải rate limit): poller dừng ngay với mã thoát `1` và không retry vòng lặp.
  - `429` hoặc `403` rate limit: ghi `rate-limit.json` theo `retry-after` / `x-ratelimit-reset` và các lần chạy kế tiếp tự bỏ qua tới hết thời gian chờ.

---

## 6. Giới hạn đã biết

1. **Cách ly tài khoản OS (`UNVERIFIED`):** Nếu poller chạy dưới tài khoản Windows Administrator (hoặc cùng user sở hữu `tokenFile`), tiến trình `agy` do poller sinh ra — dù không nhận token qua biến môi trường hay tham số — vẫn có quyền hệ điều hành để đọc `tokenFile` trên đĩa nếu truy cập trực tiếp. Để giảm thiểu triệt để hơn cần tách tài khoản OS không phải admin và phân quyền ACL riêng cho `tokenFile` (`UNVERIFIED`).
2. **Quyền merge luôn thuộc về con người:** Nhánh `main` được bảo vệ bởi ruleset `main-owner-only`; poller chỉ dừng ở `GREEN` và không bao giờ tự merge PR.
3. **Chưa kiểm thử tích hợp thật (`UNVERIFIED`):** Tương tác với `api.github.com`, `agy` CLI thật, `gitleaks` thật trong luồng poller và Windows Task Scheduler chưa được chạy trên môi trường thật; mới kiểm thử qua unit test với git repo tạm và mock.
