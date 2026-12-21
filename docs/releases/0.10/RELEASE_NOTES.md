# Ghi chú phát hành AI Dev Team Control Center 0.10.0

> **Trạng thái: `DRAFT — chờ Owner duyệt`** · Phiên bản `0.10.0` · Ngày dự kiến phát hành: `22/12/2026`

## 1. Thông tin phát hành

| Trường | Giá trị |
|---|---|
| Sản phẩm | AI Dev Team Control Center |
| Phiên bản | `0.10.0` |
| Ngày dự kiến phát hành | `22/12/2026` |
| `target_sha` | `cb775a792a676cbc62a4172dc84064382022445c` |
| `release_manifest_digest` | `sha256:0a48fd12e467be6425c5d847c611e55507ccc33bb9902af07d761872a0dda749` |
| Trạng thái | `DRAFT — chờ Owner duyệt` |

## 2. Có gì mới

- **Mỗi task chỉ có tối đa một lượt chạy đang chờ hoặc đang chạy**: Hệ thống chặn việc giao việc trùng khi task vẫn còn một lượt chạy ở trạng thái chờ (`QUEUED`) hoặc đang chạy (`RUNNING`). Nếu giao việc lần nữa khi lượt trước chưa kết thúc, yêu cầu sẽ bị từ chối và giao diện hiển thị thông báo: `Task đang có một lượt chạy chờ hoặc đang chạy. Chờ lượt đó kết thúc hoặc hủy nó trước khi chạy lại.`
- **Chuyển `/auth/*` sang route handler có header bảo mật**: Các đường dẫn đăng nhập/đăng xuất (`/auth/*`) trên giao diện web được phục vụ qua route handler nội bộ (`app/auth/[...path]/route.ts`) thay cho cơ chế rewrite trước đây, đảm bảo mọi phản hồi luôn có đầy đủ header bảo mật ngay cả khi máy chủ API gặp lỗi. Luồng đăng nhập và đăng xuất của người dùng giữ nguyên.
- **Cập nhật trang hướng dẫn `/guide` cho quy trình CSKH**: Bổ sung các bước hướng dẫn, thuật ngữ và câu hỏi thường gặp cho quy trình CSKH bản 0.9.2, gồm: kiểm tra/sao chép hoặc bấm **Gửi vào widget** (kèm lưu ý `SUPPORT_GATEWAY_ENABLED` đang tắt mặc định trên production và không gửi email), thao tác **Đánh dấu trùng với ticket này** / **Gỡ đánh dấu**, và quy trình **Đề xuất sửa KB** theo nguyên tắc bốn mắt (`org_admin` khác người tạo).
- **Cải tiến nội bộ**:
  - Bổ sung migration `0050` (`0050_agent_runs_one_active_per_task`) ràng buộc mỗi task tối đa 1 run `QUEUED`/`RUNNING` ở tầng cơ sở dữ liệu và cập nhật JSDoc helper proxy API.
  - Bổ sung công cụ kiểm tra tương thích ngược migration và tối ưu thời gian chạy bộ test từng migration.
  - Bổ sung bộ test hồi quy lạm dụng (abuse) cho các endpoint CSKH bản 0.9.1/0.9.2.
  - Bổ sung runner chụp màn hình tài liệu bằng Playwright theo kịch bản `seed_demo_v1` (chưa chạy chụp thật).
  - Bổ sung đề xuất kiến trúc kết nối bằng chứng Sentry/PostHog, kế hoạch nâng cấp đa tổ chức v1.1, công cụ kiểm kê truy vấn theo tenant, bộ test 2 org kiểm tra cô lập tenant và test rò rỉ dạng tổng hợp giữa các org.
  - Cập nhật tài liệu vận hành về giá trị RPO/RTO, ngưỡng cảnh báo run và danh sách vấn đề đã biết.

## 3. Lưu ý

- **Kiểm tra dữ liệu trước khi deploy (migration `0050`)**: Trước khi deploy, operator phải chạy câu `SELECT` kiểm tra số task đang có nhiều hơn 1 run ở trạng thái `QUEUED` hoặc `RUNNING`:
  ```sql
  SELECT COUNT(*) FROM (
    SELECT task_id
    FROM agent_runs
    WHERE status IN ('QUEUED', 'RUNNING')
    GROUP BY task_id
    HAVING COUNT(*) > 1
  ) dup;
  ```
  Kết quả bắt buộc phải bằng `0`. Migration `0050` fail-closed nếu phát hiện dữ liệu vi phạm và **không** tự động hủy hay sửa dữ liệu cũ.
- **Phân quyền sử dụng**: Không có thay đổi phân quyền mới trong bản `0.10.0`; các quy tắc phân quyền theo vai trò (`org_admin`, `maintainer`, `project_member`, `viewer`) và nguyên tắc bốn mắt ở mục CSKH giữ nguyên như bản `0.9.2`.
