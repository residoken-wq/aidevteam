# Kịch bản Demo cho Owner — Release `CHƯA CẤU HÌNH` (sau 0.3)

> **Thời lượng dự kiến:** 25–30 phút · **Đối tượng:** Owner (`residoken-wq`).
> **Phạm vi:** Các tính năng bổ sung từ sau Release 0.3 (`0c31870`), gồm Phase 6 (hàng đợi duyệt), Phase 7 (giám sát, metrics, usage, portfolio, lịch release, audit), `UX-01` (responsive & dark mode) và Phase 8 (Support Product Registry & Gateway).
> **Thông số phiên bản:** `release_version`: `CHƯA CẤU HÌNH` · `target_sha`: `CHƯA CẤU HÌNH`.
> **Nguyên tắc dữ liệu:** Chỉ dùng dữ liệu giả hoàn toàn. **Không** dùng thông tin khách hàng thật, **không** dán secret thật lên màn hình chia sẻ.

---

## 1. Dữ liệu giả cần chuẩn bị trước buổi demo (trên staging)

| Hạng mục | Giá trị giả gợi ý | Ghi chú |
|---|---|---|
| Tổ chức thử | `org-test-a` (chính), `org-test-b` (đối chứng cross-org) | Đã seed và gán role qua CLI |
| Tài khoản trong allowlist | `900000001` (`org_admin` ở `org-test-a`), `900000002` (`maintainer`), `900000003` (`viewer`), `900000004` (`project_member` chỉ gán `demo-erp-01`), `900000005` (`org_admin` ở `org-test-b`) | Chỉ dùng **GitHub ID số** giả |
| Tài khoản ngoài allowlist | 1 tài khoản GitHub thử không nằm trong `user_allowlist` | Dùng cho ca âm đăng nhập |
| Project & task giả | `demo-erp-01` (và `demo-erp-02` không gán cho `900000004`), 2–3 task của `Học viên Test 01` (`uat-demo@example.com`), 1–2 lượt chạy mock | Không dùng nội dung sản phẩm thật |
| Provider account | `secret_ref = env:AIDEV_SECRET_UAT_01` | Không dùng key thật |
| Dữ liệu release giả | 1 manifest giả (`release_version: 0.0.0-uat`), 1 biên nhận `uat`, 1 `release_train` hôm nay, 1 `hotfix` (`INC-20261208-001`, `SEV1`) | Phục vụ `/approvals` và `/releases/calendar` |
| Dữ liệu Support Registry giả | Product `demo-erp-support` gắn `demo-erp-01`, environment `staging` (`allowed_origins: ["https://staging.example.com"]`, `identity_verification_secret_ref: env:AIDEV_SECRET_SUPPORT_DEMO_ERP_STAGING`), release `1.0.0` | Không dùng domain hay secret thật |

---

## 2. Lịch trình & Thứ tự màn hình (25–30 phút)

### Chặng 1 — Đăng nhập, Chọn Org & Tổng quan (`0:00 – 03:00`)
1. Mở URL staging ở cửa sổ ẩn danh → xác nhận tự chuyển về `/login`.
2. Trình bày nhanh: đăng nhập GitHub OAuth với tài khoản `org_admin` (`900000001`) trong allowlist → vào `/` chọn tổ chức `org-test-a` → chuyển vào `/dashboard`.
3. Chỉ ra các liên kết mới ngay đầu `/dashboard`: **Danh mục dự án** (`/portfolio`), **Số liệu thực thi run** (`/metrics`), **Phân tích usage & chi phí ước tính** (`/usage`).

### Chặng 2 — Lớp quan sát & chi phí Phase 7 (`03:00 – 11:00`)
1. **`/portfolio` (Danh mục dự án):**
   - Xem tổng quan nhiều project (`demo-erp-01`, `demo-erp-02`) trên cùng bảng: task theo trạng thái, run đang chạy/kết thúc, tỉ lệ lỗi, release train, manifest, hotfix.
   - **Điểm dừng để Owner tự thao tác (1–2 phút):** Owner tự đổi bộ lọc cửa sổ `7d` ↔ `30d`, chọn lọc một project cụ thể, rồi bấm thử link drilldown ở cột số task hoặc run để thấy trang nhảy đúng sang `/projects/:slug/tasks` hoặc `/metrics`.
2. **`/usage` (Phân tích usage & chi phí ước tính):**
   - Quay lại `/usage`: chỉ rõ banner cảnh báo **"Số tiền là ước tính theo bảng giá trong code. Không phải hoá đơn của nhà cung cấp"** và thẻ **Hoá đơn nhà cung cấp: Chưa nhập**.
   - **Điểm dừng để Owner tự thao tác (1 phút):** Owner bấm `← Tháng trước` / `Tháng sau →` để kiểm tra điều hướng theo tháng `Asia/Ho_Chi_Minh`.
3. **`/metrics` (Số liệu thực thi Run & Cảnh báo):**
   - Mở `/metrics`: xem tỉ lệ lỗi, độ trễ chờ/chạy, backlog, run kẹt, top mã lỗi và bảng cảnh báo (mặc định trạng thái `"Chưa cấu hình ngưỡng"` vì chỉ hiển thị, không gửi thông báo).
   - Chuyển nhanh giữa `24 giờ (24h)` và `7 ngày (7d)`.
4. **`/agents/monitor` (Giám sát Agent & Worker trực tiếp):**
   - Mở `/agents/monitor`: chỉ rõ nhãn trạng thái live (`running`, `unknown`, `queued`, `offline`, `idle`, `disabled`), hiển thị song song giờ UTC và Việt Nam (`UTC+7`), và cơ chế tự tải lại mỗi 15 giây khi tab hiển thị.

### Chặng 3 — Quản trị Release, Lịch & Audit (`11:00 – 17:00`)
1. **`/approvals` và `/inbox` (Approval Center chỉ đọc):**
   - Mở `/approvals`: nhấn mạnh quy tắc **O-07** — banner chỉ hiển thị, **không** có bất kỳ nút duyệt/từ chối hay form ghi quyết định nào.
   - Chỉ ra 3 phần hàng đợi mới: **Release train**, **Hotfix đang mở** (`INC-20261208-001` không lộ nội dung giải trình), **Hạn hiệu lực approval** kèm ghi chú chỉ để xem (deploy vẫn qua gate CLI).
   - **Điểm dừng để Owner tự thao tác (1–2 phút):** Owner tự rà soát thẻ release, bấm nút `"Sao chép lệnh"` (`/approve-production sha256:...`), kiểm tra `/inbox`, và xác nhận không có form hay nút duyệt nào trên màn hình.
2. **`/releases/calendar` (Lịch release & approval):**
   - Bấm link từ `/approvals` sang `/releases/calendar`: xem lưới tháng theo `Asia/Ho_Chi_Minh`, thử lọc theo project và chuyển tháng.
3. **`/audit` (Trình duyệt Audit & Xuất biên nhận):**
   - Mở `/audit`: lọc theo `action`, `actor`, `target_type`, khoảng `from`/`to` (tối đa 92 ngày).
   - **Điểm dừng để Owner tự thao tác (1–2 phút):** Owner tự nhập một tiền tố `action` để lọc, sau đó bấm `"Tải biên nhận JSON"` và `"Tải biên nhận CSV"` để kiểm tra file tải về (có `sha256` trong JSON, và hoạt động xuất được ghi lại vào audit).

### Chặng 4 — Support Product Registry & Gateway (`17:00 – 23:00`)
1. **`/support` và `/support/demo-erp-01` (Support Product Registry chỉ đọc):**
   - Chọn `"Hỗ trợ khách hàng"` trên menu: chỉ rõ banner **"Gateway hỗ trợ đang tắt mặc định (SUPPORT_GATEWAY_ENABLED)"** và kiểm tra trang không có form/nút ghi.
   - **Điểm dừng để Owner tự thao tác (1–2 phút):** Owner bấm vào `demo-erp-support` → xem bảng environment (`allowed_origins`, `pk_stg_*`, cột `secret_ref` chỉ ghi `"Đã cấu hình"`, **không** lộ chuỗi `env:AIDEV_SECRET_SUPPORT_...`) và bảng release `1.0.0`.
2. **Kiểm tra trạng thái mặc định của `/embed` (và demo có điều kiện):**
   - Với cờ mặc định `SUPPORT_GATEWAY_ENABLED=false`, mở `/embed?publishable_key_id=pk_stg_...` → xác nhận trả `404`.
   - *(Tuỳ chọn — chỉ thực hiện nếu Owner cho phép bật thử `SUPPORT_GATEWAY_ENABLED=true` trên staging):* mở trang host giả thuộc `allowed_origins` nhúng widget qua `@aidevteam/support-sdk`, gửi tin nhắn thử `"Học viên Test 01 cần hỗ trợ"` (kèm chuỗi `<img src=x onerror=alert(1)>`), xác nhận hiển thị dạng chữ thuần, nhận phản hồi hệ thống cố định và `localStorage`/`sessionStorage`/cookie của Control Center vẫn trống.

### Chặng 5 — Responsive Mobile, Kiểm tra Ca âm & Tổng kết (`23:00 – 30:00`)
1. **Responsive Mobile (`UX-01`):**
   - **Điểm dừng để Owner tự thao tác (2 phút):** Mở DevTools chuyển kích thước về `390×844` (hoặc mở trên điện thoại thật) tại `/dashboard` và `/portfolio`:
     - Bấm nút `☰` mở drawer điều hướng, nhấn `Esc` để đóng;
     - Cuộn ngang bảng dữ liệu trong `.table-wrap` và xác nhận toàn trang không vỡ khung;
     - Thử chuyển chế độ Sáng/Tối (Dark mode).
2. **Kiểm tra nhanh các ca âm bắt buộc:**
   - Mở phiên bằng `viewer` (`900000003`): xác nhận xem được `/usage`, `/metrics`, `/portfolio`, `/support` nhưng **không** có quyền xuất biên nhận ở `/audit` và **không** có nút ghi ở bất kỳ đâu.
   - Mở phiên bằng `org_admin` của `org-test-b` (`900000005`): dán URL `/support/demo-erp-01` của `org-test-a` → xác nhận trả `404`.
3. **Tổng kết & chốt hành động tiếp theo:**
   - Rà lại danh sách câu hỏi/quyết định còn mở trong `SCOPE_SINCE_0.3.md` §4 (`release_version`, `target_sha`, trạng thái các cờ tắt mặc định, kết quả UAT).

---

## Owner cần kiểm tra

- [ ] Xác nhận kịch bản 25–30 phút và các **Điểm dừng để Owner tự thao tác** đã bao phủ đủ những luồng Owner muốn trực tiếp kiểm tra.
- [ ] Quyết định trước buổi demo có bật thử nghiệm `SUPPORT_GATEWAY_ENABLED=true` trên staging cho phần Chặng 4 mục 2 hay giữ `false` để kiểm tra mặc định tắt.
- [ ] Chuẩn bị sẵn 5 tài khoản thử (`900000001`–`900000005`) + 1 tài khoản ngoài allowlist và xác nhận lịch chạy demo/UAT với người vận hành staging.
