# P0-07 — UX flows (chỉ phạm vi Release 0.1, CLAUDE.md §5.2)

> Ngày: 26/11/2026 · Trạng thái: `PROPOSED`. Giao diện tiếng Việt. Mọi màn hình (trừ đăng nhập) yêu cầu session; nút/ô nhập chỉ hiện khi role có quyền (RBAC_MATRIX), nhưng **quyền luôn được kiểm tra ở api**.

## 1. Danh sách màn hình

| # | Màn hình | Đường dẫn | Quyền | Trạng thái |
|---|---|---|---|---|
| S-01 | Đăng nhập | `/login` | Công khai | **Đã có** (P1-05G) |
| S-02 | Trang chủ / chọn tổ chức | `/` | Đã đăng nhập | **Đã có** (P1-06) |
| S-03 | Dashboard tổng quan | `/dashboard` | `dashboard:read` | **Đã có** (P2-02; E2E xanh trong CI) |
| S-03b | Phân tích usage & chi phí ước tính | `/usage` | `provider_account:read` | **Đã có** (P7-03; chỉ đọc, tách bạch hoá đơn) |
| S-04 | Project: danh sách, tạo/sửa | `/projects` | `project:read` / `project:write` | **Đã có** (P2-10) |
| S-05 | Agent | `/agents` | `agent:read` / `agent:write` | **Đã có** (P2-05; mô hình dữ liệu đề xuất, chờ xác nhận) |
| S-06 | Provider account (chỉ `secret_ref`) | `/provider-accounts` | `provider_account:*` | **Đã có** (P2-07) |
| S-07 | Worker (chỉ loại mock) | `/workers` | `worker:*` | **Đã có** (P2-08) |
| S-08 | Task: Kanban + chi tiết | `/projects/:slug/tasks` | `task:*` | **Đã có** (P3-02/P3-04) |
| S-09 | Dispatch + danh sách run + log | trong S-08, `/runs/:id` | `dispatch:execute`, `run:read` | **Đã có** (P4-01/03/07; E2E xanh trong CI) |
| S-10 | Approval Center (chỉ đọc) | `/approvals` | `approval:read` | **Đã có** (P6-06 + P6-06b; gồm danh sách release chờ duyệt, lịch sử biên nhận, và 3 phần chỉ đọc: *Release train*, *Hotfix đang mở*, *Hạn hiệu lực approval*; link PR/comment chỉ hiện khi cấu hình `APPROVAL_REPO` — CHƯA CẤU HÌNH) |
| S-11 | Audit log & explorer | `/audit` | `audit:read` | **Đã có** (API P1-06 + tìm kiếm/xuất biên nhận P7-05) |
| S-12 | Quản trị tổ chức (platform admin) | `/platform/orgs` | `platform:org:*` | **Đã có** (P2-03) — chờ Owner duyệt (D-2026-11-26-13) |
| S-13 | Giám sát agent & worker (chỉ đọc) | `/agents/monitor` | `agent:read` | **Đã có** (P7-01) |
| S-14 | Số liệu thực thi Run & cảnh báo (chỉ đọc) | `/metrics` | `dashboard:read` | **Đã có** (P7-02) |
| S-15 | Danh mục dự án (Portfolio, chỉ đọc) | `/portfolio` | `dashboard:read` | **Đã có** (P7-04; lọc cửa sổ/dự án bằng GET form, drilldown tới bằng chứng) |
| S-16 | Lịch release & approval (chỉ hiển thị) | `/releases/calendar` | `approval:read` | **Đã có** (P7-05; lưới tháng `Asia/Ho_Chi_Minh`, không có nút duyệt theo O-07) |
| S-17 | Trình duyệt audit & xuất biên nhận bất biến | `/audit` | `audit:read` | **Đã có** (P7-05; lọc theo action/actor/target/thời gian, phân trang `before_id`, link tải JSON/CSV biên nhận) |
| S-18 | Hỗ trợ khách hàng — Support Product Registry | `/support`, `/support/:slug` | `support_product:read` / `support_product:write` | **Đã có** (P8-02C; danh sách product, chi tiết product/environment/release; không hiển thị giá trị `identity_verification_secret_ref`; người chỉ có `support_product:read` không thấy form/nút ghi; P8-UI-02 thêm form cấu hình cho người có `support_product:write` — xem F-08b; kèm ghi chú tĩnh `SUPPORT_GATEWAY_ENABLED` tắt mặc định; P8-UI-01 thêm link sang S-19 và link sang S-20 chỉ hiện khi có `support_product:write`) |
| S-19 | Hỗ trợ khách hàng — Knowledge Base | `/support/:slug/kb` | `support_product:read` / `support_product:write` | **Đã có** (P8-UI-01; danh sách tài liệu mới nhất mỗi `doc_key`, lọc trạng thái, xem nội dung văn bản thuần `<pre>`, xem trước tra cứu KB với `release_version` và snippet văn bản thuần; `org_admin` tạo bản nháp, duyệt và lưu trữ có hộp xác nhận) |
| S-20 | Hỗ trợ khách hàng — Ticket (chỉ xem) | `/support/:slug/tickets`, `/support/:slug/tickets/:ticketId` | `support_ticket:read` | **Đã có** (P8-UI-01; chỉ hiện và chỉ gọi API khi có `support_ticket:read` — `org_admin`, `maintainer` theo D-2026-12-11-02; lọc trạng thái, phân trang `limit`/`offset`, hiển thị nhãn "chưa xác minh", chi tiết mô tả & evidence JSON đã che PII dạng `<pre>`, rút gọn `tenant_hash`/`end_user_ref` còn 8 ký tự + `…`; chưa có thao tác ghi) |

## 2. Luồng chính

**F-01 Đăng nhập** — S-01 → GitHub → (ngoài allowlist: S-01 kèm thông báo) → S-02. Quá 5 lần/15 phút: thông báo thử lại sau.

**F-02 Chọn tổ chức** — S-02: không có role → thông báo liên hệ quản trị; 1 org → vào thẳng; nhiều org → chọn.

**F-03 Thiết lập project** (maintainer) — S-04 tạo project → S-05 tạo agent → S-06 tạo provider account (nhập `env:AIDEV_SECRET_…`; dán secret thật → báo lỗi, không hiển thị lại giá trị) → S-07 tạo worker mock (đường dẫn workspace không trùng).

**F-04 Làm việc với task** (maintainer) — S-08 tạo task → kéo thả giữa cột theo STATE_MACHINES §1 (chuyển không hợp lệ → hoàn tác + thông báo) → dispatch tới worker mock → S-09 xem trạng thái/log (log hiển thị dạng text, đã redact).

**F-05 Theo dõi** (viewer trở lên) — S-03 dashboard số liệu thật của org → (từ S-03 sang S-15 xem danh mục dự án `/portfolio?window=7d|30d` có lọc dự án và drilldown tới `/projects/:slug/tasks`, `/tasks?project=...`, `/metrics`, `/approvals`; hoặc sang S-03b xem usage/token/chi phí **ước tính** theo tháng `Asia/Ho_Chi_Minh`, luôn kèm banner ước tính và mục hoá đơn "Chưa nhập", chọn tháng bằng link) → S-14 xem số liệu thực thi run (`/metrics?window=24h|7d`: tỉ lệ lỗi, độ trễ chờ/chạy, backlog, run kẹt, top mã lỗi và bảng cảnh báo chỉ hiển thị) → S-13 giám sát trạng thái live và heartbeat của worker/agent (chỉ đọc, tự tải lại mỗi 15 giây khi tab hiển thị) → S-10 xem approval, link sang PR GitHub, cùng 3 phần hàng đợi chỉ đọc (*Release train* 14 ngày gần nhất, *Hotfix đang mở* chỉ hiện trạng thái có/không của giải trình/bằng chứng, và *Hạn hiệu lực approval* kèm ghi chú chỉ để xem, deploy vẫn qua gate `admin release gate`) — **tuân thủ O-07: không có nút duyệt hay ghi quyết định**.

**F-07 Quản trị tổ chức** (platform admin, cấp bằng CLI) — S-02 → S-12 tạo org → (gán role bằng CLI) → đổi tên / lưu trữ (xác nhận; thành viên mất truy cập, dữ liệu giữ nguyên) / khôi phục.

**F-06 Kiểm tra audit & xuất biên nhận** (org_admin) — S-11 / S-17: lọc sự kiện của org (`action`, `actor`, `target_type`, `from`/`to` tối đa 92 ngày, phân trang `before_id`; không lộ `metadata`); xuất bản sao biên nhận approval (JSON có `sha256`, hoặc CSV chống formula injection) qua link GET chỉ hiện khi có `audit:read`. Từ S-10 (`/approvals`) cũng có thể mở S-16 (`/releases/calendar`) để xem lịch release/manifest/approval/hotfix theo tháng `Asia/Ho_Chi_Minh` (chỉ hiển thị, O-07).

**F-08 Xem Support Product Registry (chỉ đọc)** (viewer trở lên, có `support_product:read`) — Menu "Hỗ trợ khách hàng" → S-18 (`/support`) xem danh sách product của org đang chọn (project, tên, trạng thái, số environment, tuỳ chọn xem mục đã lưu trữ qua GET link) → `/support/:slug` xem thông tin product, bảng environment (`environment`, `allowed_origins`, `publishable_key_id`, trạng thái bật/tắt theo product, và trạng thái `secret_ref` chỉ hiển thị "Đã cấu hình"/"Chưa cấu hình", không bao giờ lộ giá trị) và bảng release theo từng environment (`release_version`, `release_manifest_digest` rút gọn, ngày tạo). Người chỉ có `support_product:read` không thấy form hoặc nút ghi; luôn hiển thị ghi chú tĩnh gateway tắt mặc định (`SUPPORT_GATEWAY_ENABLED`). Từ S-18 có link sang S-19 (Tài liệu KB) và link sang S-20 (Ticket, chỉ hiện với `support_product:write`).

**F-08b Cấu hình sản phẩm hỗ trợ** (P8-UI-02, chỉ người có `support_product:write` — `org_admin`) — Ở S-18 (`/support`) có mục "Dự án chưa có sản phẩm hỗ trợ" liệt kê dự án đang hoạt động chưa có product, mỗi dòng link "Tạo sản phẩm hỗ trợ" tới `/support/:slug`. Khi dự án chưa có product, `/support/:slug` hiển thị form tạo (`product_slug`, `display_name`) thay cho 404 (người không có quyền ghi vẫn nhận 404). Khi đã có product (chưa lưu trữ): form sửa `display_name` và trạng thái `active`/`disabled`, nút "Lưu trữ sản phẩm" có hộp xác nhận; form thêm môi trường (chỉ liệt kê environment chưa cấu hình, `allowed_origins` mỗi dòng một origin, ô tham chiếu `identity_verification_secret_ref` kèm ghi chú chỉ nhập dạng `env:AIDEV_SECRET_SUPPORT_…`/`file:/run/secrets/support-…`, không nhập secret); mỗi môi trường có form sửa `allowed_origins` và tham chiếu secret mới (ô để trống, không bao giờ điền sẵn giá trị đang lưu; để trống = giữ nguyên), nút "Xoá môi trường" có hộp xác nhận (API trả `409 environment_in_use` khi đã có release/hội thoại → hiện thông báo lỗi), và form đăng ký release (`release_version`, `target_sha`, `release_manifest_digest` tuỳ chọn, `deployed_at` theo giờ máy người dùng, gửi dạng ISO UTC). Product đã lưu trữ không hiện form nào. Mọi kiểm tra định dạng vẫn do API thực hiện.

**F-09 Quản trị Knowledge Base & xem ticket hỗ trợ** (P8-UI-01) — Từ S-18 chọn "Tài liệu KB" → S-19 (`/support/:slug/kb`): mọi role có `support_product:read` xem bảng tài liệu mới nhất mỗi `doc_key`, lọc theo trạng thái, xem nội dung dạng văn bản thuần (`<pre>`, không render markdown thành HTML) và dùng ô xem trước tra cứu (`q`, `release_version`, `environment` → snippet dạng văn bản thuần, giữ nguyên dấu `**` và `content_sha256` rút gọn). Người có `support_product:write` (`org_admin`) thấy thêm form tạo bản nháp (báo lỗi rõ cho `422 kb_content_contains_sensitive_data`) và nút "Duyệt" / "Lưu trữ" kèm hộp xác nhận (báo lỗi rõ cho `409 kb_document_superseded`). Chọn "Ticket" (`support_ticket:read`: `org_admin`, `maintainer`) → S-20 (`/support/:slug/tickets`): lọc trạng thái, phân trang `limit`/`offset`, mở chi tiết xem mô tả và evidence JSON đã che PII dạng `<pre>` kèm ghi chú "Nội dung đã được che PII tự động"; `tenant_hash` và `end_user_ref` chỉ hiển thị 8 ký tự đầu + `…`. Thiếu `support_product:write` hiển thị thông báo không có quyền và không gọi API ticket.

## 3. Nguyên tắc giao diện
- Không hiển thị số liệu giả; org rỗng → trạng thái rỗng.
- Thông báo lỗi cố định, không phản chiếu input.
- Không có nút ghi approval (O-07); không có UI sửa role (P2-04 sau 0.1).

## Xem thêm
- [Vòng đời hợp đồng task (soạn → duyệt → giao việc)](./CONTRACT_LIFECYCLE.md)
