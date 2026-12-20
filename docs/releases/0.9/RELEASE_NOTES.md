# Ghi chú phát hành AI Dev Team Control Center 0.9.0

> **Trạng thái: `DRAFT — chờ Owner duyệt`** · Phiên bản `0.9.0` · Ngày dự kiến: `20/12/2026`

## 1. Thông tin phát hành

| Trường | Giá trị |
|---|---|
| Sản phẩm | AI Dev Team Control Center |
| Phiên bản | `0.9.0` |
| Ngày dự kiến | `20/12/2026` |
| `target_sha` | `03e2df3b263623d6fea23adca78c64547ae9574c` |
| `release_manifest_digest` | `sha256:e36d87b4835357e5c0c5f09dff8b90b2d4d723f31eb5db41a5a893652a3ff867` |
| Trạng thái | `DRAFT — chờ Owner duyệt` |

## 2. Có gì mới

- **Tab Hợp đồng của dự án**: Bổ sung tab **Hợp đồng** ngay trong trang dự án để xem danh sách hợp đồng và lọc nhanh theo trạng thái (`Chờ duyệt`, `Đã đổi sau khi duyệt`, `Đã duyệt`, `Chưa có hợp đồng`). Người có quyền có thể kiểm tra cảnh báo và bấm **Duyệt** trực tiếp từng hợp đồng.
- **Mẫu "Tính năng lớn" và cảnh báo chất lượng hợp đồng**: Khi tạo task mới ở tab **Task**, bạn có thể chọn mẫu **Tính năng lớn** với các câu hỏi gợi ý sẵn về phân quyền, dữ liệu cá nhân, migration, kiểm thử và hiệu năng (có hộp xác nhận trước khi áp mẫu). Hệ thống cũng hiển thị cảnh báo vàng khi hợp đồng thiếu giới hạn file, có ít hơn 3 tiêu chí nghiệm thu, dùng câu mẫu chung chung, thiếu lệnh test hoặc có dấu hiệu thu thập dữ liệu cá nhân mà chưa ghi rõ lưu trữ và quyền truy cập.
- **Trạng thái hợp đồng trên trang task và khoá giao việc agent coding**: Trang chi tiết task hiển thị rõ 4 trạng thái hợp đồng. Nút **Giao việc** cho worker `remote_coding` sẽ tự động khoá nếu task chưa có hợp đồng đã duyệt (hoặc hợp đồng đã bị chỉnh sửa sau khi duyệt).
- **Cảnh báo khi sửa hợp đồng đã duyệt**: Khi chỉnh sửa một hợp đồng đang ở trạng thái đã duyệt, giao diện hiển thị banner cảnh báo và yêu cầu xác nhận qua nút **Lưu và huỷ duyệt**. Sau khi lưu, hợp đồng cần được duyệt lại trước khi giao việc cho worker code thật.
- **Xem patch agent đề xuất trên trang Lượt chạy**: Trang chi tiết **Lượt chạy** bổ sung mục **Patch agent đề xuất** để bạn xem diff thay đổi do worker `remote_coding` tạo ra, kèm nút **Sao chép patch** và **Tải file .patch** để kiểm tra và áp dụng thủ công (hệ thống không tự áp patch; các dòng thêm có dấu hiệu chứa secret được che bằng `[REDACTED]`).
- **Đồng bộ repo từ GitHub App và thẻ Tình trạng kết nối GitHub**: Tab **GitHub** của dự án có thêm nút **Đồng bộ từ GitHub** để cập nhật danh sách repository từ GitHub App vào khối **Gắn repo**. Thẻ **Tình trạng kết nối GitHub** hiển thị trạng thái cấu hình GitHub App, webhook, số repo khả dụng/đã gắn và thời gian đồng bộ hoặc sự kiện gần nhất.
- **Bản nháp phản hồi trạng thái ticket hỗ trợ**: Trang chi tiết ticket bổ sung mục **Bản nháp phản hồi cho người dùng** hỗ trợ chọn ngôn ngữ (`Tiếng Việt (vi)` hoặc `English (en)`) và nút **Sao chép**. Đây chỉ là bản nháp để người hỗ trợ đọc và kiểm tra; hệ thống không tự gửi thông báo cho người dùng cuối.
- **Cập nhật hướng dẫn `/guide`**: Trang `/guide` đã được bổ sung hướng dẫn các bước, thuật ngữ và câu hỏi thường gặp cho tab **Hợp đồng**, mẫu **Tính năng lớn**, **Đồng bộ từ GitHub**, cảnh báo huỷ duyệt hợp đồng và **Patch agent đề xuất**.
- **Cải tiến nội bộ**: Bổ sung kiểm thử tự động (bao gồm E2E và khả năng truy cập), cập nhật tài liệu vận hành và công cụ kiểm tra quy trình phát hành.

## 3. Lưu ý

- **Phân quyền sử dụng**:
  - `org_admin`: Có quyền sử dụng nút **Đồng bộ từ GitHub** và gắn/gỡ repository trên tab **GitHub**, đồng thời thực hiện đầy đủ các thao tác quản lý dự án và duyệt hợp đồng.
  - `maintainer`: Có thể tạo/sửa task, soạn và duyệt hợp đồng, giao việc cho worker, xem lượt chạy cùng **Patch agent đề xuất** và xem bản nháp phản hồi ticket hỗ trợ (theo quyền tổ chức).
  - `viewer`: Chỉ có quyền xem (chế độ chỉ đọc), gồm cả lượt chạy và **Patch agent đề xuất** (log và patch đã che secret); không thể đồng bộ GitHub, sửa hoặc duyệt hợp đồng, giao việc cho worker, và không xem được ticket hỗ trợ.
  - Thành viên dự án (`project_member`) có quyền theo dự án được giao, xem `docs/governance/RBAC_MATRIX.md`.
- **Điều kiện đồng bộ GitHub**: Chức năng **Đồng bộ từ GitHub** yêu cầu GitHub App đã được cấu hình trên máy chủ. Nếu chưa cấu hình, thẻ **Tình trạng kết nối GitHub** sẽ hiển thị `GitHub App: Chưa cấu hình` và thao tác đồng bộ sẽ không thực hiện được.
- **Huỷ duyệt khi sửa hợp đồng**: Mọi thay đổi nội dung trên hợp đồng đã duyệt đều tự động huỷ duyệt; bạn cần kiểm tra lại và duyệt lại hợp đồng ở tab **Hợp đồng** hoặc trang hợp đồng trước khi giao việc cho worker `remote_coding`.
- **Phản hồi ticket hỗ trợ**: Bản nháp phản hồi chỉ phục vụ người hỗ trợ xem và sao chép nội bộ, không tự động gửi ra ngoài.
