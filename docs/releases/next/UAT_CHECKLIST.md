# Release `CHƯA CẤU HÌNH` (sau 0.3) — Checklist UAT

> **Người ký UAT:** `residoken-wq` (CLAUDE.md §4). Agent chỉ soạn bản nháp checklist, **không** thực hiện hay ký UAT.
> **Môi trường & phiên bản:** Phiên bản release **`CHƯA CẤU HÌNH`**, `target_sha` **`CHƯA CẤU HÌNH`**. Staging phải chạy **đúng** `target_sha` + image digest ghi trong `RELEASE_MANIFEST.md` sau khi chốt.
> **Dữ liệu:** Chỉ dùng dữ liệu giả (`Học viên Test 01`, `@example.com`, GitHub ID `900000001`–`900000099`). **Không** dùng dữ liệu khách hàng thật, không dán secret thật vào màn hình nào.
> **Hướng dẫn cách ghi kết quả:** Điền từng dòng ở cột **Kết quả** bằng `PASS` / `FAIL` / `N/A` kèm ghi chú (nếu có). Một dòng `FAIL` thuộc nhóm **(Chặn)** → UAT không đạt.

---

## 0. Điều kiện trước khi bắt đầu

| # | Kiểm tra | Nguồn | Kết quả |
|---|---|---|---|
| U0-1 | Staging chạy đúng image digest `api`, `web` (và `notifier` nếu bật kiểm tra) khớp với `RELEASE_MANIFEST.md` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-1`), PR #134 (`OPS-06`) | |
| U0-2 | `GET /health/ready` của `api` trả `200` (kiểm tra `checks.database` và `checks.migrations`), `GET /health` của `web` trả `200` | `docs/operations/OPS_RUNBOOK.md` §2.1, `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-2`) | |
| U0-3 | Trạng thái migration trên DB staging ở bản **`0040_support_kb_documents`** (`pnpm --filter @aidevteam/db migrate status` hoặc tương đương trên container) | PR #126–#161 (`0033`–`0040`) | |
| U0-4 | OAuth App staging trỏ đúng callback staging; client secret và các secret khác chỉ nằm trong secret manager / `/etc/aidevteam/app.env` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-4`) | |
| U0-5 | Chuẩn bị 4 tài khoản GitHub thử trong allowlist của `org-test-a`: `org_admin`, `maintainer`, `viewer`, `project_member` (chỉ gán 1 project) + 1 tài khoản `org_admin` thuộc `org-test-b` (dùng **GitHub user ID số** giả `9000000xx`, không ghi email thật) | `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-5`), `tests/e2e/support-registry.e2e.cjs` | |
| U0-6 | Chuẩn bị 1 tài khoản GitHub **không** nằm trong allowlist để kiểm tra ca âm đăng nhập | `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-6`) | |
| U0-7 | Xác nhận trạng thái các cờ tắt mặc định trên staging trước khi bắt đầu (`SUPPORT_GATEWAY_ENABLED=false`, `NOTIFICATION_EMAIL_ENABLED=false`, `NOTIFICATION_RULES_ENABLED=false`, `RELEASE_APPROVAL_VERIFY_ENABLED=false`) | `SCOPE_SINCE_0.3.md` §3, `.env.example` | |
| U0-8 | Toàn bộ CI (`ci`, `e2e`, `build-image`) trên `target_sha` đã hoàn tất thành công | `docs/releases/0.1/UAT_CHECKLIST.md` (`U0-7`) | |

---

## 1. Đăng nhập, Allowlist và Phiên — ADR-005 (Chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U1-1 | Mở URL staging ở trình duyệt ẩn danh khi chưa có cookie phiên | Chuyển hướng về `/login`; header response giữ `X-Frame-Options: DENY` và `Content-Security-Policy` có `frame-ancestors 'none'` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U1-1`), PR #162 (`tests/e2e/support-embed.e2e.cjs`) | |
| U1-2 | Đăng nhập bằng tài khoản GitHub trong allowlist (chỉ xin scope đọc định danh, không xin `repo`/ghi) | Chuyển về trang chủ/org; cookie phiên có cờ `HttpOnly`, `Secure`, `SameSite` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U1-2`, `U1-4`) | |
| U1-3 | *(Ca âm)* Đăng nhập bằng tài khoản GitHub **ngoài allowlist** | Bị từ chối tại `/login` với thông báo cố định (không phản chiếu input); có sự kiện audit từ chối đăng nhập | `docs/releases/0.1/UAT_CHECKLIST.md` (`U1-3`), `docs/ux/UX_FLOWS.md` (`F-01`) | |
| U1-4 | Đăng xuất rồi bấm nút Back trên trình duyệt hoặc dùng lại tab cũ | Phiên bị huỷ phía server; thao tác hoặc tải lại bị yêu cầu đăng nhập lại | `docs/releases/0.1/UAT_CHECKLIST.md` (`U1-5`) | |
| U1-5 | *(Ca âm)* Đăng nhập bằng tài khoản trong allowlist nhưng chưa được gán role nào | Hiển thị thông báo liên hệ quản trị, không thấy dữ liệu của org nào | `docs/releases/0.1/UAT_CHECKLIST.md` (`U1-6`), `docs/ux/UX_FLOWS.md` (`F-02`) | |

---

## 2. Phân quyền RBAC và Cách ly Org / Project (Chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U2-1 | *(Ca âm)* Đăng nhập bằng tài khoản **`viewer`**, mở `/projects`, `/approvals`, `/support`, `/portfolio`, `/metrics`, `/usage`, `/releases/calendar` | Xem được các màn hình đọc tương ứng; **không** thấy nút/form tạo, sửa, lưu trữ, kéo thả Kanban, "Chạy mock" hoặc nút ghi quyết định duyệt; gọi API ghi trả `403` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U2-1`), PR #145 (`D-2026-12-07-01`), PR #160 (`tests/e2e/support-registry.e2e.cjs`) | |
| U2-2 | *(Ca âm)* Đăng nhập bằng tài khoản **`viewer`** (không có `audit:read`), truy cập `/audit` và thử tải `/api/approvals/receipts/export` | Trang `/audit` báo chưa có quyền (`audit:read`), không hiện link tải JSON/CSV và API export trả `403` | PR #145 (`D-2026-12-07-02`), PR #147 (`apps/web/app/audit/audit-view.tsx`) | |
| U2-3 | *(Ca âm)* Đăng nhập bằng tài khoản **`project_member`** (chỉ được gán vào 1 project của `org-test-a`), mở menu chính, `/support` và dán URL tới project khác cùng org chưa được gán | Menu không có link `Hỗ trợ khách hàng`; `/support` hiện thông báo chưa có quyền xem (`support_product:read`); URL project chưa được gán trả `404` | PR #160 (`tests/e2e/support-registry.e2e.cjs`), PR #167 (`docs/reports/ISOLATION_REPORT.md` §3) | |
| U2-4 | *(Ca âm — Cross-org)* Đăng nhập bằng `org_admin` của `org-test-b`, dán URL hoặc gọi GET tới slug/ID tài nguyên của `org-test-a` (`/projects/:slug/tasks`, `/support/:slug`, `/runs/:id`) và kiểm tra `/portfolio`, `/approvals`, `/audit` | Các route tham số trực tiếp của `org-test-a` trả `404`; các danh sách/dashboard của `org-test-b` hoàn toàn không chứa dữ liệu của `org-test-a` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U2-3`), PR #160 (`support-registry.e2e.cjs`), PR #167 (`isolation-regression.test.ts`) | |
| U2-5 | *(Ca âm)* Đăng nhập bằng `org_admin` hoặc `maintainer` (không phải `platform_admin`), mở `/platform/orgs` | Không thấy link trong menu; truy cập trực tiếp bị từ chối | `docs/releases/0.1/UAT_CHECKLIST.md` (`U2-4`), PR #167 (`ISOLATION_REPORT.md` §2) | |

---

## 3. Approval Center chỉ đọc (`/approvals`, `/inbox`) và Hàng đợi Release — O-07 (Chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U3-1 | Mở `/approvals` trên org chưa có manifest, biên nhận, train hay hotfix | Hiện banner `"Chỉ hiển thị. Quyết định được thực hiện bằng comment /approve-* trên PR."`, các thông báo trống tương ứng cho manifest, biên nhận, 14 ngày train, hotfix đang mở, và ghi chú `"Chỉ để xem. Deploy vẫn phải qua gate lúc deploy."`; không có `<form>` hay `<button>` trong `<main>` | PR #138 (`tests/e2e/approvals.e2e.cjs`) | |
| U3-2 | Sau khi có dữ liệu giả (1 manifest + 1 biên nhận `uat` + 1 `release_train` + 1 `hotfix` kèm text giải trình giả `TEST_JUSTIFICATION_SECRET_MARKER`), tải lại `/approvals` và `/inbox` | Thẻ release hiện digest, SHA rút gọn, lệnh `/approve-production sha256:...` và chỉ có nút `"Sao chép lệnh"`; mục **Release train** hiện trạng thái train; mục **Hotfix đang mở** hiện mã `INC-...` và **không** lộ chuỗi giải trình chi tiết; mục **Hạn hiệu lực approval** chỉ hiển thị; khi `APPROVAL_REPO` chưa cấu hình thì không có link tới `github.com` | PR #138 (`tests/e2e/approvals.e2e.cjs`), `apps/web/app/inbox/page.tsx` | |
| U3-3 | *(Ca âm — O-07)* Kiểm tra toàn bộ `/approvals`, `/inbox` và `/releases/calendar` với mọi role (`org_admin`, `maintainer`, `viewer`) | **Không** có nút phê duyệt, từ chối hay form gửi quyết định nào từ giao diện web | `docs/releases/0.1/UAT_CHECKLIST.md` (`U6-4`), PR #138 (`approvals.e2e.cjs`), PR #147 (`calendar-view.tsx`) | |

---

## 4. Support Product Registry (`/support`), Support Gateway (`/embed`) và KB (Chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U4-1 | Với cấu hình mặc định `SUPPORT_GATEWAY_ENABLED=false`, mở `/support` bằng `org_admin` / `viewer` trên org đã có product giả + environment `staging` + release `1.0.0` | Menu có mục `"Hỗ trợ khách hàng"`; trang hiện banner `"Gateway hỗ trợ đang tắt mặc định (SUPPORT_GATEWAY_ENABLED)"`; danh sách hiện đúng project, mã sản phẩm, tên, trạng thái, số environment; có link chuyển xem/ẩn mục đã lưu trữ; **không** có `<form>` hay `<button>` trong `<main>` | PR #160 (`tests/e2e/support-registry.e2e.cjs`), `docs/ux/UX_FLOWS.md` (`F-08`) | |
| U4-2 | Bấm vào chi tiết product `/support/:slug` và kiểm tra mã HTML trang | Bảng environment hiện `allowed_origins`, `publishable_key_id` (`pk_stg_*`), trạng thái bật/tắt, và trạng thái `secret_ref` chỉ ghi `"Đã cấu hình"` / `"Chưa cấu hình"`; bảng release hiện `release_version` và digest rút gọn; **chuỗi `identity_verification_secret_ref` tuyệt đối không xuất hiện** trong giao diện hay mã nguồn HTML | PR #160 (`tests/e2e/support-registry.e2e.cjs`) | |
| U4-3 | *(Ca âm — Gateway tắt mặc định)* Khi `SUPPORT_GATEWAY_ENABLED=false`, gọi trực tiếp `GET /embed?publishable_key_id=...` trên web và `GET /support/embed/frame-policy?...` hoặc `POST /support/embed/handshake` trên API | Cả web `/embed` và API `/support/embed/**` trả `404 Not Found`; header `/embed` có `frame-ancestors 'none'` | PR #158 (`docs/operations/SUPPORT_GATEWAY.md` §1), PR #162 (`tests/e2e/support-embed.e2e.cjs`) | |
| U4-4 | *(Chỉ chạy nếu Owner đồng ý bật thử nghiệm `SUPPORT_GATEWAY_ENABLED=true` trên staging)* Nhúng `/embed` vào trang host giả thuộc `allowed_origins` qua `@aidevteam/support-sdk` với `identity_token` giả ký bởi `env:AIDEV_SECRET_SUPPORT_*` | Trang host nhận sự kiện `ready`; gửi tin nhắn chứa `<img src=x onerror=alert(1)>` hiển thị dạng chữ thuần (không thực thi script), nhận phản hồi hệ thống cố định; bấm `"Tải lại"` vẫn thấy lịch sử hội thoại; kiểm tra DevTools thấy `localStorage`, `sessionStorage` và cookie trên origin Control Center hoàn toàn trống | PR #162 (`tests/e2e/support-embed.e2e.cjs`), `docs/operations/SUPPORT_GATEWAY.md` §6 | |
| U4-5 | *(Ca âm — Khi bật gateway)* Nhúng `/embed` từ một origin **không** nằm trong `allowed_origins` | Trình duyệt chặn tải iframe theo header CSP `Content-Security-Policy: frame-ancestors <allowed_origins>`; sự kiện `ready` không phát sinh | PR #162 (`tests/e2e/support-embed.e2e.cjs`) | |
| U4-6 | *(Kiểm tra API/Operator — P8-03A)* Tạo draft KB chứa chuỗi giống email/token giả; duyệt draft sang `approved`; thử sửa/xoá bản `approved`; gọi `GET /support/products/:id/kb/search` | Nội dung chứa dữ liệu nhạy cảm bị từ chối `422 kb_content_contains_sensitive_data`; bản `approved` không sửa/xoá được (trigger DB chặn); tra cứu chỉ trả bản `approved` khớp product/version | PR #161 (`docs/operations/SUPPORT_GATEWAY.md` §7) | |

---

## 5. Vận hành, Migration `0033`–`0040`, Notifier và Rollback (Chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U5-1 | Kiểm tra backup trước migrate và chạy `deploy/release.sh --manual-approval --dry-run` (hoặc diễn tập migrate `0033`–`0040` trên staging) | Có file backup kèm `.sha256`; dry-run hiển thị đúng cấu hình không báo lỗi tham số; DB staging lên đủ `0040` | `docs/releases/0.1/UAT_CHECKLIST.md` (`U8-1`, `U8-2`), PR #131 (`P6-08`), PR #135 (`P6-11`) | |
| U5-2 | Chạy `deploy/collect-evidence.sh` và kiểm tra log `api`, `web`, `notifier` | Thư mục bằng chứng không chứa giá trị secret/password/token/cookie; khi `NOTIFICATION_EMAIL_ENABLED=false`, log `notifier` báo idle an toàn và không gửi email ra ngoài | PR #134 (`OPS-06`), PR #135 (`P6-11`), `docs/operations/OPS_RUNBOOK.md` §2.5 | |
| U5-3 | Diễn tập rollback container về bản trước (`deploy.sh --rollback`) trên staging mà **không** chạy `migrate down` (kèm `docker compose stop notifier` nếu quay về image 0.3) | Dịch vụ quay về bản trước thành công, `GET /health/ready` và `smoke.sh` đều thành công; dữ liệu DB nguyên vẹn | `docs/releases/0.1/UAT_CHECKLIST.md` (`U8-3`), `docs/reports/PHASE_6_REPORT.md` §4 | |
| U5-4 | Kiểm tra `audit_events` trên DB / `/audit` sau các thao tác UAT | Có bản ghi audit tương ứng cho đăng nhập bị từ chối, thao tác tạo/sửa, xuất biên nhận; metadata không chứa plaintext secret | `docs/releases/0.1/UAT_CHECKLIST.md` (`U8-5`), PR #147 (`P7-05`) | |

---

## 6. Giám sát Agent & Worker trực tiếp (`/agents/monitor`) (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U6-1 | Mở `/agents/monitor` bằng `viewer` trở lên (từ menu hoặc link trên `/agents`) | Hiển thị bảng trạng thái worker & agent với nhãn trạng thái rõ ràng (`running`, `unknown`, `queued`, `offline`, `idle`, `disabled`) và mốc thời gian cả UTC lẫn giờ Việt Nam (`UTC+7`) | PR #141 (`apps/web/app/agents/monitor/monitor-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |
| U6-2 | Giữ tab `/agents/monitor` mở trên màn hình quá 15 giây (hoặc thay đổi trạng thái worker giả rồi chờ chu kỳ kế tiếp) | Giao diện tự động gọi lại `GET /api/agents/monitor` mỗi 15 giây khi tab đang hiển thị mà không cần tải lại toàn trang | PR #141 (`monitor-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |

---

## 7. Số liệu thực thi Run & Cảnh báo chỉ hiển thị (`/metrics`) (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U7-1 | Mở `/metrics` (hoặc từ link `"Số liệu thực thi run"` trên `/dashboard`), chuyển đổi qua lại giữa cửa sổ `24 giờ (24h)` và `7 ngày (7d)` | Trang tải đúng dữ liệu theo cửa sổ `?window=24h` và `?window=7d`, hiển thị tỉ lệ lỗi, độ trễ chờ/chạy, backlog, run kẹt, top mã lỗi và mốc thời gian tính số liệu | PR #142 (`apps/web/app/metrics/metrics-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |
| U7-2 | Kiểm tra bảng cảnh báo trên `/metrics` khi các biến `RUN_ALERT_*` để trống mặc định | Các luật cảnh báo hiển thị trạng thái `"Chưa cấu hình ngưỡng"`, chỉ hiển thị thông tin trên màn hình, không phát sinh hành động gửi thông báo | PR #142 (`metrics-view.tsx`, `docs/operations/RUN_METRICS.md`) | |

---

## 8. Phân tích Usage & Chi phí ước tính (`/usage`) (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U8-1 | Mở `/usage` bằng `viewer` trở lên (từ link `"Phân tích usage & chi phí ước tính"` trên `/dashboard`) | Luôn hiển thị banner cảnh báo: số tiền là **ước tính** theo bảng giá trong code, không phải hoá đơn nhà cung cấp; mục `"Hoá đơn nhà cung cấp"` hiển thị trạng thái `"Chưa nhập"` | PR #143 (`apps/web/app/usage/usage-view.tsx`), PR #145 (`D-2026-12-07-01`) | |
| U8-2 | Bấm chuyển `"← Tháng trước"` và `"Tháng sau →"` trên `/usage` | Điều hướng bằng link GET `?month=YYYY-MM` theo múi giờ `Asia/Ho_Chi_Minh`, hiển thị đúng bảng phân bổ và thông báo trống khi tháng chưa có dữ liệu | PR #143 (`usage-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |

---

## 9. Danh mục dự án — Portfolio (`/portfolio`) (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U9-1 | Mở `/portfolio` (từ link `"Danh mục dự án"` trên `/dashboard`), thử lọc theo cửa sổ `7d` / `30d` và chọn lọc theo dự án qua GET form | Bảng danh mục dự án cập nhật đúng theo `?window=...&project=...`, hiển thị số task theo trạng thái, run đang chạy/kết thúc, tỉ lệ lỗi, release train, manifest mới nhất, hotfix mở và số approval | PR #146 (`apps/web/app/portfolio/portfolio-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |
| U9-2 | Bấm các link drilldown trên một dòng dự án ở `/portfolio` (tên project, số task, run, cột release/approval) | Điều hướng chính xác tới `/projects/:slug/tasks`, `/metrics` và `/approvals` tương ứng | PR #146 (`portfolio-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-05`) | |

---

## 10. Lịch Release (`/releases/calendar`) và Trình duyệt Audit / Xuất biên nhận (`/audit`) (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U10-1 | Mở `/releases/calendar` (từ link trên `/approvals`), chuyển tháng trước/sau và lọc theo project | Hiển thị banner chỉ hiển thị (không có nút duyệt theo O-07), lưới tháng theo `Asia/Ho_Chi_Minh` đánh dấu đúng ngày có train/manifest/approval/hotfix giả | PR #147 (`apps/web/app/releases/calendar/calendar-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-06`) | |
| U10-2 | Mở `/audit` bằng `org_admin` (có `audit:read`), lọc theo `action`, `actor`, `target_type`, khoảng `from`/`to` và thử phân trang `before_id` | Kết quả lọc đúng các bản ghi thuộc org hiện tại, không lộ giá trị secret trong metadata; nếu khoảng lọc vượt 92 ngày hoặc sai định dạng thì báo lỗi cố định | PR #147 (`apps/web/app/audit/audit-view.tsx`), `docs/ux/UX_FLOWS.md` (`F-06`) | |
| U10-3 | Bấm `"Tải biên nhận JSON"` và `"Tải biên nhận CSV"` trên `/audit` | Tải được file JSON (kèm trường `sha256`) và CSV hợp lệ; ô dữ liệu bắt đầu bằng `=`, `+`, `-`, `@` được xử lý chống formula injection; hành động xuất được ghi lại vào `audit_events` | PR #147 (`audit-view.tsx`, `docs/operations/AUDIT_EXPORT.md`) | |

---

## 11. Giao diện Responsive Desktop/Mobile, Dark Mode & Accessibility (Không chặn)

| # | Bước | Kỳ vọng | Nguồn | Kết quả |
|---|---|---|---|---|
| U11-1 | Mở các route chính (`/dashboard`, `/projects`, `/tasks`, `/runs`, `/approvals`, `/agents/monitor`, `/metrics`, `/usage`, `/support`) ở kích thước **Desktop `1440×900`** | Sidebar `#app-sidebar-nav` hiển thị cố định, nút menu `☰` ẩn, không có thanh cuộn ngang toàn trang (`scrollWidth <= innerWidth`), mọi bảng cuộn gọn trong `.table-wrap` | PR #149 (`tests/e2e/responsive.e2e.cjs`) | |
| U11-2 | Chuyển viewport sang **Mobile `390×844`**, bấm nút menu `☰`, nhấn `Tab` nhiều lần và nhấn `Esc` | Nút `☰` hiển thị (`aria-expanded`), mở drawer điều hướng khóa cuộn nền, vòng `Tab` giữ focus trong drawer (focus trap), nhấn `Esc` đóng drawer và trả focus về nút `☰`; mọi route không bị tràn ngang | PR #149 (`tests/e2e/responsive.e2e.cjs`) | |
| U11-3 | Kiểm tra chuyển đổi giao diện sáng/tối (Dark mode) và điều hướng bàn phím (`Tab` đầu tiên vào trang, `html[lang="vi"]`, `h1` duy nhất) | Giao diện tối giữ đủ độ tương phản, chữ dễ đọc; phím `Tab` đầu tiên nhảy tới skip link `#main-content` | PR #149 (`apps/web/app/theme-contrast.test.ts`), PR #160 (`tests/e2e/support-registry.e2e.cjs`) | |

---

## 12. Kết luận và ký

| Trường | Giá trị |
|---|---|
| Phiên bản | `CHƯA CẤU HÌNH` |
| `target_sha` đã UAT | `CHƯA CẤU HÌNH` |
| Digest api / web | |
| Số dòng đạt / không đạt / N/A | |
| Dòng không đạt thuộc nhóm **(Chặn)** | |
| Lỗi **(Không chặn)** được chấp nhận (link issue) | |
| Kết luận của Owner | Đạt / Không đạt *(Owner ghi theo quy định trên PR manifest)* |
| Người ký | `residoken-wq` — ký bằng comment `/approve-uat <release_manifest_digest>` trên PR manifest |
| Thời điểm (Asia/Ho_Chi_Minh) | |

---

## Owner cần kiểm tra

- [ ] Xác nhận danh sách hạng mục phân loại **(Chặn)** vs **(Không chặn)** trong checklist này đã đúng kỳ vọng cho release kế tiếp sau `0.3`.
- [ ] Quyết định xem trong đợt UAT sắp tới có bật thử `SUPPORT_GATEWAY_ENABLED=true` trên staging để chạy mục `U4-4`, `U4-5` hay giữ mặc định `false` (ghi `N/A` nếu không bật trên staging).
- [ ] Chuẩn bị danh sách GitHub user ID số thử nghiệm và thông số staging trong mục `§0` trước khi bắt đầu UAT.
- [ ] Chỉ tự tay thực hiện và ghi nhận kết quả thật vào cột **Kết quả**; không giao AI điền thay.
