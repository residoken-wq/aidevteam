# Ghi chú phát hành AI Dev Team Control Center 0.9.1

> **Trạng thái: `DRAFT — chờ Owner duyệt`** · Phiên bản `0.9.1` · Ngày đã phát hành: `21/12/2026`

## 1. Thông tin phát hành

| Trường | Giá trị |
|---|---|
| Sản phẩm | AI Dev Team Control Center |
| Phiên bản | `0.9.1` |
| Ngày đã phát hành | `21/12/2026` |
| `target_sha` | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` |
| `release_manifest_digest` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` |
| Trạng thái | `DRAFT — chờ Owner duyệt` |

## 2. Có gì mới

- **Chặn giao việc `remote_coding` ngay từ lúc tạo và thử lại lượt chạy khi hợp đồng chưa duyệt**: Khi giao việc cho worker `remote_coding` (qua nút **Giao việc** trong mục **Giao việc cho agent**) hoặc thử lại lượt chạy, máy chủ kiểm tra ngay trạng thái hợp đồng thay vì chờ tới khi worker nhận việc. Nếu hợp đồng chưa được duyệt hoặc đã đổi sau khi duyệt, hệ thống từ chối ngay và giao diện hiển thị thông báo tiếng Việt (`Hợp đồng chưa được duyệt, không thể giao việc cho agent coding.`).
- **Sao chép có phương án dự phòng khi trình duyệt chặn clipboard**: Trên trang chi tiết **Lượt chạy** (nút **Sao chép patch** trong mục **Patch agent đề xuất**) và tại trang **Duyệt release** / **Việc chờ tôi** (nút **Sao chép lệnh**), nếu trình duyệt chặn quyền ghi clipboard, hệ thống tự động chọn sẵn đoạn văn bản và hiển thị trạng thái `Đã chọn — nhấn Ctrl+C để sao chép` để bạn sao chép thủ công.
- **Hướng dẫn sử dụng bổ sung quy trình Hỗ trợ khách hàng (CSKH)**: Trang **Hướng dẫn sử dụng** (`/guide`) bổ sung mục **Hỗ trợ khách hàng (CSKH)** gồm 6 bước thao tác từ cấu hình sản phẩm, soạn và duyệt **Tài liệu KB**, xem **Ticket**, chốt mức SEV, tạo task kỹ thuật tới kiểm tra **Bản nháp phản hồi cho người dùng**, kèm thuật ngữ (`SEV1–SEV4`, `KB`, `Ticket`, `Bản nháp phản hồi`) và các câu hỏi thường gặp liên quan.
- **Cải tiến nội bộ**: Sửa lỗi thư mục tạm `repo-mirror` trong `worker-runtime`, gắn thuộc tính `data-capture-mask` lên các trường nhạy cảm để phục vụ chụp ảnh tài liệu, bổ sung công cụ phát hành 3 bước (`deploy/release-prepare.sh`, `deploy/release-run.sh`), bổ sung kiểm thử tự động (unit, integration, E2E, khả năng truy cập) và cập nhật tài liệu vận hành.

## 3. Lưu ý

- **Phân quyền sử dụng**: Bản `0.9.1` không bổ sung vai trò hay quyền RBAC mới.
  - `org_admin` và `maintainer`: Có thể xem hướng dẫn `/guide`, dùng nút **Sao chép patch** và **Sao chép lệnh** (kèm cơ chế chọn sẵn văn bản khi clipboard bị chặn), và khi giao việc/thử lại với worker `remote_coding` đều phải có hợp đồng ở trạng thái **Đã duyệt**.
  - `project_member`: Trên các dự án được giao (có quyền `task:write` và `dispatch:execute`), khi giao việc hoặc thử lại với worker `remote_coding` cũng bị chặn nếu hợp đồng chưa duyệt; không xem được trang **Duyệt release** và **Việc chờ tôi**.
  - `viewer`: Chỉ có quyền xem (chế độ chỉ đọc), không thể giao việc cho worker hay sửa/duyệt hợp đồng; vẫn có thể xem trang **Hướng dẫn sử dụng**, dùng nút **Sao chép patch** trên trang **Lượt chạy** và **Sao chép lệnh** trên trang **Duyệt release** / **Việc chờ tôi**.
- **Không có thay đổi cấu hình và cơ sở dữ liệu**: Phiên bản `0.9.1` không chạy migration mới và giữ nguyên các cờ tính năng như bản `0.9.0`.
