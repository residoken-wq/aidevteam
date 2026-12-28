# FAQ phát hành `<VERSION>` (mẫu P9-02B)

> **Trạng thái: `DRAFT — chưa được duyệt`** · Mẫu điền cho từng release, dành cho người dùng Control Center.
> Bản này **không** phải approval. Người phụ trách phát hành / Owner rà soát trước khi công bố.
> Cách dùng: sao chép file này thành `docs/releases/<X.Y>/RELEASE_FAQ.md`, thay mọi `<…>`; giá trị chưa có ghi
> `CHƯA CẤU HÌNH`, giá trị chưa kiểm chứng ghi `UNVERIFIED`. Không ghi tên người thật, email, số điện thoại, IP, domain
> hay hostname; ví dụ dùng dữ liệu giả (`org-demo`, `Học viên Test 01`, `@example.com`).

## 1. Định danh

Sao chép từ khối **Định danh** của bản nháp end-user do `pnpm release:notes` sinh ra (không gõ tay SHA/digest).

| Trường | Giá trị |
|---|---|
| Phiên bản | `<X.Y.Z>` |
| `target_sha` | `CHƯA CẤU HÌNH` |
| Digest `api` | `CHƯA CẤU HÌNH` |
| Digest `web` | `CHƯA CẤU HÌNH` |
| `release_manifest_digest` | `CHƯA CẤU HÌNH` |
| Khung release train | `<09:00 \| 17:00>` ngày `<YYYY-MM-DD>` (`Asia/Ho_Chi_Minh`) |
| Bản nháp release notes end-user | `docs/releases/<X.Y>/RELEASE_NOTES.md` |
| Trạng thái | `DRAFT — chưa được duyệt` |

Lệnh sinh bản nháp release notes (chỉ đọc cục bộ, xem [release-notes/README.md](./release-notes/README.md)):

```bash
pnpm release:notes --manifest docs/releases/<X.Y>/manifest.json --out docs/releases/<X.Y>/RELEASE_NOTES.md --audience end-user
```

## 2. Thay đổi đối với người dùng

Tóm tắt từ mục **Điểm mới & Cải thiện** của bản nháp end-user, viết lại theo góc nhìn người dùng. Mỗi dòng nói rõ
**màn hình** (đường dẫn) và **vai trò** bị ảnh hưởng. Không ghi số PR, tên nhánh, mã task.

| Màn hình | Vai trò ảnh hưởng | Thay đổi | Người dùng cần làm gì |
|---|---|---|---|
| `<ví dụ: /projects/:slug/tasks>` | `<org_admin / maintainer / viewer / project_member / platform admin>` | `<mô tả ngắn>` | `<không cần làm gì / thao tác cần làm>` |

Thay đổi về quyền (RBAC) hoặc màn hình mới/bị bỏ: `<liệt kê hoặc ghi "Không có">`.

## 3. Câu hỏi thường gặp

Mỗi câu hỏi gắn với một thay đổi ở mục 2. Câu trả lời chỉ mô tả hành vi đã kiểm chứng trên staging/UAT; chưa kiểm
chứng thì ghi `UNVERIFIED`. Không bịa phản hồi người dùng.

**H: `<câu hỏi>`**
Đ: `<câu trả lời>`

**H: `<câu hỏi>`**
Đ: `<câu trả lời>`

Câu hỏi chung nên giữ lại khi còn đúng:

- **Vì sao không có nút duyệt release trên giao diện?** Duyệt release là comment `/approve-*` trên PR manifest; Control
  Center chỉ hiển thị và dẫn link tới PR.
- **API key đã nhập có xem lại được không?** Không. Secret không bao giờ hiển thị lại.

## 4. Vấn đề đã biết

| Mô tả | Màn hình / vai trò | Cách xử lý tạm | Dự kiến sửa |
|---|---|---|---|
| `<mô tả hoặc "Không có">` | `<…>` | `<…>` | `<phiên bản hoặc CHƯA CẤU HÌNH>` |

## 5. Ghi chú rollback

- Phiên bản rollback về: `<X.Y.Z trước>` (`target_sha` trước: `CHƯA CẤU HÌNH`).
- Ảnh hưởng tới người dùng khi rollback: `<ví dụ: màn hình mới ở mục 2 biến mất; dữ liệu đã nhập vẫn giữ / không giữ>`.
- Migration trong release: `<có / không>`; nếu có, rollback migration có xoá dữ liệu không: `<…>` (đối chiếu bản nháp
  `--audience internal`, mục `Migration`).
- Kế hoạch rollback chi tiết nằm trong `RELEASE_MANIFEST.md` của release, không chép lại ở đây.

## 6. Tài liệu người dùng đã cập nhật

- [ ] `docs/guides/USER_GUIDE.md` (điền [USER_DOC_CHANGE_TEMPLATE.md](./USER_DOC_CHANGE_TEMPLATE.md))
- [ ] Trang `/guide` trong ứng dụng (`apps/web/lib/guide-content.ts`), nếu quy trình hoặc FAQ thay đổi
- [ ] Không cần cập nhật (ghi lý do): `<…>`

## Người duyệt cần kiểm tra

- Định danh khớp `manifest.json` và bản nháp `pnpm release:notes`.
- Mục 2 không sót thay đổi về quyền hay màn hình bị bỏ.
- Không có dữ liệu cá nhân, secret, IP, domain hay hostname trong file.
