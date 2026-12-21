# Release kế tiếp (sau 0.9.2) — Checklist UAT

> **Lưu ý lịch sử:** Bản checklist cũ (sau 0.3, migration tới `0040`, 160 dòng) vẫn còn trong lịch sử git (`git log -p -- docs/releases/next/UAT_CHECKLIST.md`).
> **Mốc hiện tại trên production:** `0.9.2` (`9e70064`, migration tới `0049`). Phiên bản release kế tiếp: **`0.10.0 (dự kiến)`** (khung 09:00 ngày 22/12/2026, migration tới `0050`), `target_sha`: **`cb775a792a676cbc62a4172dc84064382022445c`** (`release_manifest_digest` `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749`, hồ sơ `docs/releases/0.10/`).
> **Người ký UAT:** `residoken-wq` (GitHub ID `228839459`) — ký bằng comment `/approve-uat <release_manifest_digest>` trên PR manifest. Agent chỉ soạn checklist, **không** thực hiện hay ký UAT.
> **Dữ liệu:** Chỉ dùng dữ liệu giả (`Test User 01`, `@example.com`, GitHub ID `900000001`–`900000099`, tên task thử `UAT Test …`). **Không** dùng dữ liệu khách hàng thật, không dán secret thật vào màn hình nào.
> **Cách ghi kết quả:** Điền từng dòng ở cột **Kết quả** bằng `PASS` / `FAIL` / `N/A` kèm ghi chú (nếu có). Bất kỳ dòng `FAIL` nào thuộc nhóm **(Chặn)** → UAT không đạt.

**Kiểm tra trước deploy (Bắt buộc — migration `0050`):** Trước khi deploy, operator chạy câu `SELECT` sau trên database production. Kết quả **phải là `0`**; nếu **khác `0`**, **dừng release**:

```sql
SELECT count(*) FROM (SELECT task_id FROM agent_runs WHERE status IN ('QUEUED','RUNNING') GROUP BY task_id HAVING count(*) > 1) d;
```

---

## Phần A: Smoke sau mỗi deploy (Chặn — tối đa 5 phút trên production)

| # | Hạng mục / Route | Thao tác & Kỳ vọng | Tự động | Kết quả |
|---|---|---|---|---|
| A1 | Đăng nhập / Đăng xuất (`/login`) | Mở trình duyệt ẩn danh → chuyển về `/login`, đăng nhập bằng tài khoản GitHub trong allowlist thành công; bấm `"Đăng xuất"` ở header → phiên bị huỷ phía server, tải lại bị yêu cầu đăng nhập lại | `tests/e2e/app-shell.e2e.cjs` | |
| A2 | Dashboard (`/dashboard`) | Mở `/dashboard` → tải bình thường, hiển thị số liệu dự án và task (không lỗi 5xx/rỗng bất thường) | `tests/e2e/dashboard.e2e.cjs` | |
| A3 | Trang danh sách task (`/tasks`) | Mở `/tasks` → hiển thị bảng thống kê theo dự án (`project-stats-section`) và danh sách task, lọc theo trạng thái hoạt động bình thường | `tests/e2e/task-search.e2e.cjs` | |
| A4 | Thao tác ghi an toàn, hoàn tác được (`/projects/<slug>/tasks`) | Trên dự án thử, mở form `"Tạo task"` (`toggle-create-task-panel`), tạo task tên `UAT Test <YYYYMMDD>` ở `BACKLOG`, sau đó chuyển sang `"Đã hủy"` với lý do `"UAT smoke test"` để hoàn tác trạng thái | `tests/e2e/tasks.e2e.cjs` | |
| A5 | Không có lỗi `403` CSRF (`/api/*`) | Trong khi thao tác ghi ở `A4` và chuyển trang, kiểm tra Network không phát sinh lỗi `403` CSRF hay `502` từ route handler `/api/*` | `tests/e2e/tasks.e2e.cjs` | |
| A6 | Trang CSKH (`/support`) | Mở `/support` → tải danh sách sản phẩm hỗ trợ (chỉ đọc, không có `<form>`/`<button>` trong `<main>`) và hiện banner trạng thái gateway nếu đang tắt | `tests/e2e/support-registry.e2e.cjs` | |
| A7 | Approval Center chỉ đọc (`/approvals`) | Mở `/approvals` → thấy banner `"Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR."`, không có nút phê duyệt/từ chối hay `<form>` | `tests/e2e/approvals.e2e.cjs` | |
| A8 | Trang hướng dẫn (`/guide`) | Mở `/guide` → tải đầy đủ 7 bước quy trình chính, mục `"Hỗ trợ khách hàng (CSKH)"` (8 bước), thuật ngữ và FAQ | `tests/e2e/guide.e2e.cjs` | |

---

## Phần B: Ca cho thay đổi của 0.9.1 và 0.9.2 (Chặn khi release chứa thay đổi)

| # | Thay đổi (PR) | Vai trò | Bước làm | Kết quả mong đợi | Tự động | Kết quả |
|---|---|---|---|---|---|---|
| B1-1 | `/api/*` đi qua route handler (#297) | `maintainer` hoặc `org_admin` | Mở DevTools → Network, tải `/tasks` rồi tạo và huỷ task `UAT Test …` trên `/projects/<slug>/tasks` | Request `/api/*` đi qua route handler `app/api/[...path]/route.ts`, trả `200`/`201`, không lỗi `403` CSRF hay mất session | `tests/e2e/tasks.e2e.cjs` | |
| B1-2 | `/api/*` giữ header bảo mật khi upstream lỗi (#297) | `viewer` trở lên | Gọi 1 đường dẫn API trả lỗi (vd `GET /api/projects/khong-ton-tai-uat`) và kiểm tra response headers | Response `404`/`403`/`5xx` vẫn có `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy` (`frame-ancestors 'none'`) | `—` *(unit: `apps/web/app/api/[...path]/route.test.ts`)* | |
| B2-1 | Đánh dấu ticket trùng (#292) | `maintainer` hoặc `org_admin` | Mở `/support/<slug>/tickets/<ticketId>` (ticket giả), tại mục `"Ticket có thể trùng"` (`suggestions-duplicates`), bấm `"Đánh dấu trùng với ticket này"` → xác nhận ở `duplicate-confirm-box`; sau đó bấm `"Gỡ đánh dấu trùng"` (`duplicate-unlink-btn`) để hoàn tác | Hiện banner `"Trùng với ticket #<id>"` (`duplicate-of-current`) và ghi chú `"Đánh dấu trùng không đóng hay gộp ticket."`; trạng thái ticket không tự đổi; gỡ liên kết thành công | `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B2-2 | *(Ca âm)* Quyền đánh dấu ticket trùng (#292) | `viewer` hoặc `project_member` chưa gán | Truy cập `/support/<slug>/tickets/<ticketId>` và kiểm tra trang | Bị từ chối (`tickets-forbidden-message` hoặc `404`), không thấy `suggestions-duplicates` hay nút đánh dấu trùng; API `duplicate-of` trả `403` | `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B3-1 | Đề xuất sửa KB, duyệt four-eyes (#296) | `maintainer` (tạo) + `org_admin` khác người tạo (duyệt) | Người tạo mở `/support/<slug>/tickets/<ticketId>` → bấm `"Đề xuất sửa KB"` (`propose-kb-edit-toggle`), điền trích đoạn giả (`Test User 01 …`), gửi; tài khoản duyệt khác mở `/support/<slug>/kb/proposals`, kiểm tra khung `"Phản hồi chưa kiểm chứng"` (`proposal-untrusted-box-*`) và bấm `"Duyệt đề xuất"` → xác nhận | Đề xuất chuyển `"Đã duyệt"`; tài liệu KB gốc không tự thay đổi. **Lưu ý:** Cần **2 tài khoản `org_admin` khác nhau** (hoặc `maintainer` tạo + `org_admin` duyệt); nếu chỉ có 1 tài khoản `org_admin`, ghi `N/A` kèm lý do | `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B3-2 | *(Ca âm four-eyes)* Tự duyệt đề xuất KB (#296) | `org_admin` | Dùng cùng 1 tài khoản `org_admin` tạo đề xuất trên `/support/<slug>/tickets/<ticketId>`, rồi mở `/support/<slug>/kb/proposals` | Nút `"Duyệt đề xuất"` (`proposal-approve-btn-*`) và từ chối (`proposal-reject-btn-*`) bị khoá (`disabled`), hiện `"Không thể tự duyệt hoặc tự từ chối đề xuất của chính mình (nguyên tắc bốn mắt)."` (`proposal-self-review-reason-*`); API trả `403 self_review_forbidden` | `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B3-3 | *(Ca âm RBAC)* Xem đề xuất sửa KB (#296) | `viewer` hoặc `project_member` chưa gán | Mở `/support/<slug>/kb/proposals` | Hiện thông báo thiếu quyền (`kb-proposals-forbidden`) hoặc `404`, không thấy thẻ đề xuất/nút duyệt; API trả `403` | `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B4-1 | Nút `"Gửi vào widget"` (#295) | `maintainer` hoặc `org_admin` | Trên **staging có `SUPPORT_GATEWAY_ENABLED=true`**, mở `/support/<slug>/tickets/<ticketId>` có bản nháp hợp lệ, bấm `"Gửi vào widget"` (`status-feedback-publish-btn`) → bấm `"Xác nhận gửi"` (`status-feedback-confirm-publish-btn`) | Hiện `"Đã gửi vào widget lúc … bởi GitHub ID …"` (`status-feedback-published-info`), hội thoại widget nhận tin nhắn `system` dạng chữ thuần. **Chỉ chạy được trên staging có gateway bật; trên production ghi `N/A` khi gateway tắt** | `tests/e2e/support-embed.e2e.cjs` | |
| B4-2 | Gateway tắt & chặn gửi khi thiếu bằng chứng (#295) | `viewer` / `org_admin` | Kiểm tra `GET /embed` khi `SUPPORT_GATEWAY_ENABLED=false`; mở `/support/<slug>/tickets/<ticketId>` với ticket có `Lý do chưa thể báo đã sửa:` | `/embed` trả `404` kèm CSP `frame-ancestors 'none'`; bản nháp bị chặn không hiện nút `"Gửi vào widget"` | `tests/e2e/support-embed.e2e.cjs`, `tests/e2e/support-kb-tickets.e2e.cjs` | |
| B5-1 | Chặn dispatch `remote_coding` khi hợp đồng chưa duyệt (#280, 0.9.1) | `maintainer` | Mở `/projects/<slug>/tasks/<number>` của task `TODO`/`IN_PROGRESS` chưa có hợp đồng hoặc hợp đồng `Chờ duyệt`, chọn worker `remote_coding` | Nút giao việc (`dispatch-submit-btn-<number>`) bị khoá (`disabled`), hiện `"Cần hợp đồng trước"` hoặc `"Hợp đồng chưa được duyệt"` (`dispatch-guard-reason-<number>`); chọn worker `mock` vẫn bật | `tests/e2e/remote-coding-lock.e2e.cjs` | |
| B5-2 | Mở khoá `remote_coding` sau khi duyệt & khoá lại khi sửa hợp đồng (#280, 0.9.1) | `maintainer` hoặc `org_admin` | Duyệt hợp đồng tại `/projects/<slug>/contracts` (hoặc `/projects/<slug>/tasks/<number>/contract`), quay lại trang task chọn `remote_coding`; sửa lại hợp đồng rồi lưu | Sau khi duyệt, nút `remote_coding` mở khoá (không cần bấm chạy thật); sửa hợp đồng làm trạng thái về `Chờ duyệt` và khoá nút `remote_coding` trở lại | `tests/e2e/remote-coding-lock.e2e.cjs` | |
| B6-1 | Nút sao chép lệnh duyệt có fallback (#305) | `viewer` trở lên | Mở `/approvals` (hoặc `/inbox`) có release card, bấm `"Sao chép lệnh"` (thử cả lúc clipboard cho phép và lúc trình duyệt chặn clipboard) | Clipboard cho phép → hiện `"Đã sao chép"` và chép đúng `/approve-production sha256:…`; clipboard bị chặn → hiện `"Đã chọn — nhấn Ctrl+C để sao chép"` và bôi đen vùng `<code>` | `tests/e2e/approvals.e2e.cjs`, `tests/e2e/inbox.e2e.cjs` *(fallback unit: `apps/web/app/approvals/copy-command-button.test.ts`)* | |
| B6-2 | Nút sao chép patch có fallback & tải `.patch` (#303) | `viewer` trở lên có quyền đọc run | Mở `/runs/<id>` có patch proposal, bấm `"Sao chép patch"` (bật/chặn clipboard) và bấm `"Tải file .patch"` | Clipboard bật → `"Đã sao chép patch"`; clipboard chặn → chọn vùng `<pre>` của patch và hiện `"Đã chọn — nhấn Ctrl+C để sao chép"`; `"Tải file .patch"` tải đúng file `.patch` | `tests/e2e/run-patch-actions.e2e.cjs` | |
| B7-1 | Mục CSKH trên `/guide` (#304, #322) | `viewer` trở lên | Mở `/guide`, cuộn tới mục `"Hỗ trợ khách hàng (CSKH)"` (`guide-support-steps`) và bấm link bước 1 (`guide-support-step-1-link`) | Hiển thị đủ 8 bước CSKH (gồm đánh dấu ticket trùng và đề xuất sửa KB bốn mắt), mỗi bước có link tới `/support`; bấm link bước 1 mở `/support` với đúng 1 `<h1>` | `tests/e2e/guide.e2e.cjs` | |

---

## Phần B (0.10.0): Ca cho thay đổi của 0.10.0 (Chặn khi release chứa thay đổi)

| # | Thay đổi (PR) | Vai trò | Bước làm | Kết quả mong đợi | Tự động | Kết quả |
|---|---|---|---|---|---|---|
| B8-1 | `/auth/*` đi qua route handler — đăng nhập/đăng xuất (#326) | `viewer` trở lên (tài khoản giả trong allowlist, vd `Test User 01`, GitHub ID `900000001`) | Mở trình duyệt ẩn danh (kèm DevTools → Network) tới `/login`, đăng nhập GitHub OAuth qua `/auth/github/login` → `/auth/github/callback`; sau khi vào `/`, bấm `"Đăng xuất"` ở header (`POST /auth/logout`) | Đăng nhập chuyển hướng về `/` có session `__Host-cc_session` (tải `/dashboard` không lỗi `502`/`504`); bấm `"Đăng xuất"` trả `303` về `/login`, xoá cookie phiên, tải lại `/` bị chuyển về `/login` | `tests/e2e/app-shell.e2e.cjs` *(unit: `apps/web/app/auth/[...path]/route.test.ts`)* | |
| B8-2 | Header bảo mật trên `/auth/me` khi chưa đăng nhập (#326) | Chưa đăng nhập (ẩn danh, không cookie) | Gọi `GET /auth/me` không gửi cookie phiên (bằng trình duyệt ẩn danh hoặc `curl -i` tới web host) và kiểm tra HTTP status + response headers | Trả `401` (không rò rỉ URL nội bộ), kèm đầy đủ header bảo mật: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Content-Security-Policy` (`frame-ancestors 'none'`). Nếu API lỗi/timeout, route handler trả `502`/`504` vẫn kèm các header này | `—` *(unit proxy/header: `apps/web/app/auth/[...path]/route.test.ts`)* | |
| B9-1 | Chặn dispatch lần 2 khi task đang có run `QUEUED`/`RUNNING` (#327, #334) | `maintainer` hoặc `org_admin` | Trên dự án thử, mở task `UAT Test …` ở `TODO` (hoặc `IN_PROGRESS`), chọn worker `mock` và bấm `"Giao việc"` (`dispatch-submit-btn-<number>`) → `"Xác nhận"` để tạo run đầu; khi run đầu đang `QUEUED`/`RUNNING`, thử bấm `"Giao việc"` / `"Chạy mock"` → `"Xác nhận"` lần nữa cho cùng task | API `POST /api/projects/<slug>/tasks/<number>/dispatch` trả `409` (`task_run_active`); không tạo run thứ 2 và form dispatch hiển thị thông báo tiếng Việt: `"Task đang có một lượt chạy chờ hoặc đang chạy. Chờ lượt đó kết thúc hoặc hủy nó trước khi chạy lại."` | `—` *(integration: `apps/api/test/integration/runs.test.ts`; unit: `apps/web/lib/api-errors.test.ts`)* | |
| B9-2 | Cho phép dispatch lại sau khi run đầu kết thúc hoặc bị hủy (#327) | `maintainer` hoặc `org_admin` | Từ ca `B9-1`, mở `/runs/<id>` của run đầu, bấm `"Hủy"` → `"Xác nhận hủy"` để đưa run về `CANCELLED` (hoặc chờ run kết thúc `DONE`/`FAILED`); quay lại task `UAT Test …` (vẫn ở `TODO`/`IN_PROGRESS`) và bấm `"Giao việc"` → `"Xác nhận"` | Dispatch mới thành công (`201`), điều hướng tới `/runs/<id_moi>` ở trạng thái `QUEUED`; hoàn tác cuối ca bằng cách hủy run mới (nếu cần) và chuyển task thử sang `"Đã hủy"` | `—` *(integration: `apps/api/test/integration/runs.test.ts`)* | |

---

## Phần C: Hồi quy định kỳ (Không chặn)

| # | Nhóm (theo bản cũ) | Ca chính & Kỳ vọng | Tự động | Kết quả |
|---|---|---|---|---|
| C1 | Nhóm 6 — Giám sát Agent & Worker (`/agents/monitor`) | Mở `/agents/monitor`, thấy bảng trạng thái worker/agent, mốc thời gian UTC + `UTC+7` và tự gọi lại `/api/agents/monitor` mỗi 15 giây mà không tải lại trang | `tests/e2e/responsive.e2e.cjs` *(layout/bảng)* | |
| C2 | Nhóm 7 — Số liệu thực thi Run (`/metrics`) | Mở `/metrics`, chuyển đổi cửa sổ `24h` / `7d`, kiểm tra tỉ lệ lỗi, độ trễ, backlog và bảng cảnh báo chỉ hiển thị (`"Chưa cấu hình ngưỡng"` khi mặc định) | `tests/e2e/responsive.e2e.cjs` *(layout/bảng)* | |
| C3 | Nhóm 8 — Usage & Chi phí ước tính (`/usage`) | Mở `/usage`, thấy banner cảnh báo số tiền là **ước tính** (không phải hoá đơn nhà cung cấp) và điều hướng `"← Tháng trước"` / `"Tháng sau →"` (`?month=YYYY-MM`) | `tests/e2e/responsive.e2e.cjs` *(layout/bảng)* | |
| C4 | Nhóm 9 — Portfolio (`/portfolio`) | Mở `/portfolio`, lọc theo cửa sổ `7d`/`30d` và dự án, kiểm tra số liệu task/run/release và các link drilldown sang `/projects/<slug>/tasks`, `/metrics`, `/approvals` | `—` | |
| C5 | Nhóm 10 — Lịch Release & Audit (`/releases/calendar`, `/audit`) | Mở `/releases/calendar` (chỉ hiển thị theo O-07); dùng `org_admin` mở `/audit`, lọc sự kiện (không lộ secret) và tải thử biên nhận JSON/CSV | `—` | |
| C6 | Nhóm 11 — Responsive, Dark mode & Accessibility | Kiểm tra Desktop `1440×900` và Mobile `390×844` (mở drawer `☰`, `Tab` focus trap, `Esc` đóng, không tràn ngang), chuyển Dark mode giữ tương phản, `Tab` đầu tiên vào `#main-content` | `tests/e2e/responsive.e2e.cjs`, `tests/e2e/a11y.e2e.cjs` | |

---

## Phần D: Kết luận và ký

| Trường | Giá trị |
|---|---|
| Phiên bản | `CHƯA CẤU HÌNH` |
| `target_sha` đã UAT | `CHƯA CẤU HÌNH` |
| Digest `api` / `web` | |
| Số ca đạt / không đạt / `N/A` | |
| Dòng không đạt thuộc nhóm **(Chặn)** | |
| Lỗi **(Không chặn)** được chấp nhận (link issue) | |
| Kết luận của Owner | Đạt / Không đạt *(Owner ghi theo quy định trên PR manifest)* |
| Người ký | `residoken-wq` (GitHub ID `228839459`) — ký bằng comment `/approve-uat <release_manifest_digest>` trên PR manifest *(agent không ký)* |
| Thời điểm (`Asia/Ho_Chi_Minh`) | |
