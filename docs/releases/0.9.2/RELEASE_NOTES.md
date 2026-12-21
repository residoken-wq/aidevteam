# Ghi chú phát hành AI Dev Team Control Center 0.9.2

> **Trạng thái: `DRAFT — chờ Owner duyệt`** · Phiên bản `0.9.2` · Ngày đã phát hành: `21/12/2026`

## 1. Thông tin phát hành

| Trường | Giá trị |
|---|---|
| Sản phẩm | AI Dev Team Control Center |
| Phiên bản | `0.9.2` |
| Ngày đã phát hành | `21/12/2026` |
| `target_sha` | `9e700640ccded8fcbed854a612f289a4ddd1b4ba` |
| `release_manifest_digest` | `sha256:d794ad9172fb3eb3ac2ca9723fa4e66c711c61df4db45be68184f63b15628e6f` |
| Trạng thái | `DRAFT — chờ Owner duyệt` |

## 2. Có gì mới

- **Đánh dấu ticket trùng thủ công**: Trong mục **Ticket có thể trùng** trên trang chi tiết **Ticket** của sản phẩm hỗ trợ, người có quyền có thể bấm **Đánh dấu trùng với ticket này** và bấm **Xác nhận** để liên kết ticket hiện tại với một ticket gốc trong cùng sản phẩm, hoặc bấm **Gỡ đánh dấu** để huỷ liên kết. Giao diện cũng hiển thị khối **Các ticket được đánh dấu trùng với ticket này**.
- **Đề xuất sửa KB từ ticket và duyệt bốn mắt (four-eyes)**:
  - Trang chi tiết **Ticket** bổ sung khối **Đề xuất sửa KB từ ticket** với nút **Đề xuất sửa KB**, cho phép chọn từ danh sách **Chọn tài liệu KB**, chọn **Loại phản hồi** (`Thiếu bước hướng dẫn (missing_step)`, `Bước đã lỗi thời (outdated_step)`, `Nội dung chưa rõ ràng (unclear)`, `Sai phạm vi phiên bản (wrong_version)`) và nhập **Trích đoạn phản hồi** (tuỳ chọn; nếu để trống sẽ dùng nội dung mô tả hiện tại của ticket).
  - Bổ sung tab **Đề xuất sửa KB** trong trang sản phẩm hỗ trợ (`/support/<slug>/kb/proposals`) với thanh lọc trạng thái (**Tất cả**, **Chờ duyệt**, **Đã duyệt**, **Đã từ chối**), khung **Phản hồi chưa kiểm chứng** và các nút **Duyệt đề xuất** / **Từ chối** kèm hộp xác nhận (**Xác nhận** / **Huỷ**).
- **Gửi bản nháp phản hồi trạng thái vào widget**: Khối **Bản nháp phản hồi cho người dùng** trên trang chi tiết **Ticket** bổ sung nút **Gửi vào widget** (hiển thị khi người dùng có quyền và bản nháp không bị chặn), kèm hộp xác nhận (`Người dùng cuối sẽ thấy nội dung này trong widget.` và nút **Xác nhận gửi**). Thao tác chỉ gửi mẫu phản hồi trạng thái cố định (không sửa nội dung tự do) thành tin nhắn hệ thống trong hội thoại widget của người gửi ticket.
- **Đưa lời gọi `/api/*` từ trình duyệt qua route handler bảo mật**: Giao diện web chuyển proxy `/api/*` sang route handler nội bộ (`app/api/[...path]/route.ts`) để mọi phản hồi `/api/*` luôn có đầy đủ header bảo mật ngay cả khi máy chủ API gặp lỗi; luồng đăng nhập, tải trang và thao tác dữ liệu giữ nguyên.
- **Cải tiến nội bộ**: Cập nhật contract `doc-artifact` về danh sách người duyệt tài liệu hợp lệ (chưa có giao diện), bổ sung migration `0048` và `0049`, sửa `deploy/release-prepare.sh` để nhận đường dẫn bản vá `X.Y.Z`, bổ sung kiểm thử tự động (migration, integration, E2E), cập nhật ADR-007/ADR-008 và hồ sơ phát hành 0.9.1.

## 3. Lưu ý

- **Phân quyền sử dụng**:
  - `org_admin`: Có toàn quyền đọc và tạo đề xuất ở khối **Đề xuất sửa KB từ ticket** và tab **Đề xuất sửa KB** (`support_kb_proposal:read`, `support_kb_proposal:create`), là **vai trò duy nhất** được phép **Duyệt đề xuất** hoặc **Từ chối** (`support_kb_proposal:review`), đồng thời có quyền đánh dấu/gỡ đánh dấu ticket trùng và bấm **Gửi vào widget** (yêu cầu `support_ticket:read` và `task:write`).
  - `maintainer`: Có thể xem tab **Đề xuất sửa KB**, tạo đề xuất sửa KB từ ticket (`support_kb_proposal:read`, `support_kb_proposal:create`), đánh dấu/gỡ đánh dấu ticket trùng và bấm **Gửi vào widget** (`support_ticket:read` và `task:write`); **không** có quyền **Duyệt đề xuất** hoặc **Từ chối** đề xuất sửa KB.
  - `viewer` và `project_member`: **Không** xem được tab **Ticket** hay tab **Đề xuất sửa KB**, và không thể đánh dấu ticket trùng, gửi phản hồi vào widget hay tạo/duyệt đề xuất sửa KB.
- **Giới hạn nút "Gửi vào widget"**: Chức năng **Gửi vào widget** chỉ có tác dụng khi gateway CSKH đang được bật và khách hàng sử dụng widget; **hiện tại gateway CSKH đang tắt trên production** (trả về `404`), nên tin nhắn gửi từ nút này chưa hiển thị tới người dùng cuối trên production hiện hành. Ngoài ra, nếu bản nháp đang bị chặn (chưa có bằng chứng deploy hoặc chưa có bằng chứng kiểm chứng sau deploy), nút **Gửi vào widget** sẽ không hiển thị.
- **Nguyên tắc bốn mắt khi duyệt đề xuất KB**: Việc **Duyệt đề xuất** hoặc **Từ chối** bắt buộc do một `org_admin` **khác** với người tạo đề xuất thực hiện (`Không thể tự duyệt hoặc tự từ chối đề xuất của chính mình (nguyên tắc bốn mắt).`). Nếu tổ chức chỉ có 1 `org_admin`, đề xuất do người đó tạo sẽ không duyệt được. Đề xuất đã cũ so với phiên bản KB mới hơn (stale) cũng không thể duyệt.
- **Duyệt đề xuất không tự sửa tài liệu KB**: Bấm **Duyệt đề xuất** chỉ chuyển trạng thái đề xuất sang `Đã duyệt (approved)` và **không tự động sửa tài liệu KB**; bạn vẫn cần vào tab **Tài liệu KB** để soạn và duyệt phiên bản (revision) mới theo quy trình.
- **Đánh dấu trùng không tự đổi trạng thái ticket**: Thao tác **Đánh dấu trùng với ticket này** chỉ tạo liên kết tham chiếu giữa hai ticket trong cùng sản phẩm và ghi log kiểm toán; trạng thái ticket (`Mở (open)`, `Đã phân loại (triaged)`, `Đã đóng (closed)`) **không tự động thay đổi** (`Đánh dấu trùng không đóng hay gộp ticket.`).
