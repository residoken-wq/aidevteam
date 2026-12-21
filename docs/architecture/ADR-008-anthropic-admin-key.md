# ADR-008: Lưu và sử dụng Anthropic Admin key cho đối soát chi phí

- **Trạng thái:** `PROPOSED` (chờ Owner kiểm tra và quyết định các mục ở §6–§7)
- **Ngày:** 20/12/2026
- **Người soạn:** Antigravity (theo yêu cầu từ quyết định `D-2026-12-20-05`)
- **Liên quan:** [ADR-007](ADR-007-multi-claude-api-keys.md) (Q5 = B, MK-4), [SECRETS.md](SECRETS.md), `D-2026-12-20-01..05`, `CLAUDE.md §9`

---

## 1. Bối cảnh và mục tiêu

Trong [ADR-007](ADR-007-multi-claude-api-keys.md), Owner đã quyết định:
- **Q1 = A (`D-2026-12-20-01`):** dùng nhiều API key trong **một** workspace trên Claude Console.
- **Q2 = B (`D-2026-12-20-02`):** khi agent có tài khoản provider nhưng không đọc được key thì fallback sang key mặc định (`ANTHROPIC_API_KEY`).
- **Q5 = B (`D-2026-12-20-05`):** có lưu Anthropic Admin key trong Control Center để đối soát chi phí, nhưng tách thành ADR riêng (chỉ đọc, chạy tay) trước khi triển khai MK-4.

Mục tiêu của ADR này là xác định kiến trúc và ràng buộc an toàn cho việc lưu tham chiếu tới Anthropic Admin key và sử dụng key đó để **đối soát chi phí / usage thực tế** từ Anthropic Admin API với số liệu ước tính trong `provider_usage` (bao gồm phát hiện phần chi phí rơi vào key mặc định khi xảy ra fallback).

---

## 2. Ràng buộc thiết kế bắt buộc

1. **Chỉ lưu `secret_ref`, không lưu plaintext:**
   - Tuân thủ [SECRETS.md](SECRETS.md) và `CLAUDE.md §9`: Control Center chỉ lưu con trỏ `secret_ref`, tuyệt đối không lưu, không trả qua API, không hiển thị trên UI và không ghi log giá trị Admin key.
   - Ví dụ định dạng `secret_ref`: `vault://example/anthropic-admin` (hoặc theo cơ chế resolver được phép trên host như `file:/run/secrets/anthropic-admin`, tách biệt với `app.env`).
   - Form/API cấu hình phải áp dụng kiểm tra từ chối chuỗi giống secret thật (`secret_like`), thông báo lỗi cố định không lặp lại input.
2. **Chỉ đọc báo cáo usage/cost (Read-only):**
   - Admin key trong Control Center chỉ được dùng cho thao tác **đọc** dữ liệu usage và chi phí phục vụ đối soát.
   - **Cấm** gọi bất kỳ thao tác ghi/quản trị nào (tạo/sửa/xoá/thu hồi key, đổi giới hạn workspace, quản lý thành viên hoặc cấu hình org trên Anthropic).
3. **Chạy tay, không có job nền tự động:**
   - Thao tác đối soát chỉ chạy khi người có thẩm quyền kích hoạt thủ công (từ UI hoặc lệnh CLI/admin).
   - **Không** tạo cron job, worker polling định kỳ hay tự động gọi Admin API khi có run/webhook.
4. **Ghi audit đầy đủ:**
   - Ghi audit cho mọi thao tác liên quan: tạo/cập nhật/gỡ/kích hoạt/vô hiệu hoá `secret_ref` của Admin key, và mỗi lần chạy đối soát thủ công (người thực hiện, `org_id` từ session, khoảng thời gian đối soát, trạng thái thành công/thất bại).
   - Metadata audit qua `RedactingLogger` / redaction chuẩn; không ghi giá trị secret hay đường dẫn nhạy cảm.
5. **Phân quyền chặt (`platform_admin` hoặc `org_admin`):**
   - Chỉ `platform_admin` hoặc `org_admin` được phép cấu hình, kích hoạt và chạy đối soát bằng Admin key.
   - Không cấp quyền này cho `maintainer`, `project_member`, `viewer` hay runner.
   - `org_id` luôn lấy từ session đã xác thực (trừ thao tác cấp platform nếu Owner chọn mô hình `platform_admin`); không tin `org_id` từ request body/query.

---

## 3. Tích hợp Anthropic Admin API

- Phần đặc tả kỹ thuật chi tiết của Admin API (tên endpoint, phiên bản API, tên header/beta flag, tên scope/permission, tham số truy vấn và cấu trúc response):
  - **`UNVERIFIED` — kiểm tra tài liệu chính thức tại https://docs.anthropic.com** trước khi viết code MK-4.
- Không khẳng định tên endpoint, scope hay flag khi chưa đối chiếu trực tiếp tài liệu chính thức tại thời điểm triển khai.
- Khi triển khai MK-4, client gọi Admin API chỉ được phép gửi yêu cầu HTTP `GET` (chỉ đọc) tới endpoint đối soát đã xác minh, có timeout rõ ràng và không lưu cache giá trị secret.

---

## 4. Rủi ro và biện pháp giảm rủi ro

### 4.1 Rủi ro chính
- **Mức độ nghiêm trọng cao hơn API key thường:** Admin key có quyền quản trị trên toàn bộ organization Anthropic. Nếu lộ Admin key, kẻ tấn công có thể xem dữ liệu toàn tổ chức hoặc thực hiện các thay đổi quản trị ngoài phạm vi một workspace hay một dự án (tuỳ theo quyền của key).
- **Rủi ro cấu hình nhầm / lộ qua env chung:** nếu đặt Admin key chung vào `app.env` cùng các biến môi trường ứng dụng thông thường, nguy cơ lộ qua debug, backup env hoặc tiến trình con cao hơn.

### 4.2 Biện pháp giảm rủi ro
1. **Phạm vi quyền tối thiểu (Least Privilege):** nếu Anthropic hỗ trợ tạo Admin key có phạm vi chỉ đọc (read-only) hoặc giới hạn chỉ xem usage/cost, bắt buộc dùng loại key giới hạn đó thay vì key toàn quyền.
2. **Lưu tách khỏi `app.env`:** ưu tiên lưu secret ở hệ thống quản lý secret tách biệt (ví dụ secret store như `vault://example/anthropic-admin` hoặc file secret mount chỉ đọc riêng biệt trên host Control Center), không nhét chung vào `app.env` của API/worker thông thường và tuyệt đối không đưa lên VPS runner.
3. **Rotation định kỳ:** đặt lịch xoay vòng (rotate) Admin key định kỳ và thu hồi key cũ ngay sau khi xác nhận key mới hoạt động.
4. **Resolve theo yêu cầu (on-demand), không cache:** chỉ đọc giá trị từ `secret_ref` ngay tại thời điểm người có quyền bấm chạy đối soát thủ công; xoá tham chiếu trong bộ nhớ ngay sau khi xong request; không ghi log, không trả về UI/API.
5. **Kiểm soát truy cập và audit:** chỉ `platform_admin` hoặc `org_admin` được kích hoạt/chạy, mọi lượt chạy đều ghi audit để phát hiện truy cập bất thường.

---

## 5. Phạm vi dự kiến cho MK-4 (chỉ làm sau khi ADR-008 được duyệt)

- Không thay đổi code hay database trong phạm vi ADR này.
- Khi ADR-008 được duyệt, MK-4 dự kiến gồm:
  - Lưu `secret_ref` Admin key (tách biệt với key chạy agent) và trạng thái kích hoạt theo quyền đã chốt.
  - Endpoint/hành động chạy tay đối soát usage/cost (chỉ đọc, ghi audit, rate-limit hợp lý).
  - Giao diện báo cáo đối soát cho `org_admin` / `platform_admin` (so sánh ước tính `provider_usage` với số liệu đọc về từ Anthropic, làm rõ phần `default_fallback`).

---

## 6. Owner cần kiểm tra

1. **Tài liệu chính thức Anthropic:** kiểm tra tại https://docs.anthropic.com các endpoint Admin API phục vụ đọc usage/cost, header/phiên bản bắt buộc và giới hạn rate limit (`UNVERIFIED`).
2. **Khả năng phân quyền key trên Claude Console:** kiểm tra xem Anthropic Console có hỗ trợ tạo Admin key **chỉ đọc** (read-only usage/cost) hay bắt buộc dùng Admin key toàn quyền organization.
3. **Hạ tầng lưu secret thực tế:** xác nhận nơi đặt secret tách khỏi `app.env` trên VPS/host hiện tại (secret vault hoặc file secret mount chỉ đọc riêng).

---

## 7. Câu hỏi cho Owner

1. **Ai được phép cấu hình, kích hoạt và chạy đối soát Admin key?**
   - Phương án A: Cả `platform_admin` và `org_admin` (theo từng org mà `org_admin` quản lý).
   - Phương án B: Chỉ `platform_admin` (vì Admin key có phạm vi toàn organization Anthropic).
   - Phương án C: Chỉ `org_admin` của org sở hữu key.
2. **Chu kỳ rotation Admin key:** Owner dự kiến đặt chu kỳ xoay vòng bao lâu một lần (ví dụ 90 ngày) và có cần nhắc hạn trên UI không?
3. **Lưu kết quả đối soát:** Sau mỗi lần chạy tay đối soát, có cần lưu snapshot kết quả vào DB để xem lại lịch sử (kèm audit), hay chỉ hiển thị trực tiếp kết quả lần chạy hiện tại?
