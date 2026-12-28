# Thay đổi tài liệu người dùng — release `<VERSION>` (mẫu P9-02B)

> **Trạng thái: `DRAFT — chưa được duyệt`** · Ghi lại tài liệu người dùng phải sửa vì release này.
> Cách dùng: sao chép thành `docs/releases/<X.Y>/USER_DOC_CHANGES.md`, thay mọi `<…>`; giá trị chưa có ghi
> `CHƯA CẤU HÌNH`, chưa kiểm chứng ghi `UNVERIFIED`. Không ghi dữ liệu cá nhân, secret, IP, domain hay hostname.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `<X.Y.Z>` |
| `target_sha` | `CHƯA CẤU HÌNH` |
| `release_manifest_digest` | `CHƯA CẤU HÌNH` |
| Nguồn danh sách thay đổi | Bản nháp `pnpm release:notes --audience internal` (`docs/releases/<X.Y>/RELEASE_NOTES_INTERNAL.md`) |
| Người soạn | `<GitHub user ID số hoặc "agent">` |
| Trạng thái | `DRAFT — chưa được duyệt` |

Lệnh sinh bản nháp nội bộ (liệt kê đủ `feat`/`fix`/`perf`/`docs`/`chore` và mục `Migration`):

```bash
pnpm release:notes --manifest docs/releases/<X.Y>/manifest.json --out docs/releases/<X.Y>/RELEASE_NOTES_INTERNAL.md --audience internal
```

## 2. Đối chiếu thay đổi với tài liệu

Mỗi dòng `feat`/`fix` trong bản nháp nội bộ có ảnh hưởng tới người dùng phải có một dòng ở đây. Dòng không ảnh hưởng
người dùng thì bỏ qua.

| Thay đổi (từ release notes) | Màn hình (đường dẫn) | Vai trò | Mục cần sửa trong `USER_GUIDE.md` | Sửa `/guide` trong app? | Trạng thái |
|---|---|---|---|---|---|
| `<tiêu đề đã escape>` | `<ví dụ: /provider-accounts>` | `<…>` | `<ví dụ: §4.8>` | `<có / không>` | `<chưa sửa / đã sửa / không cần>` |

## 3. Màn hình mới, đổi tên hoặc bị bỏ

| Loại | Đường dẫn | Quyền (theo `packages/contracts/src/rbac.ts`) | Đã thêm/sửa trong `USER_GUIDE.md` và `docs/ux/UX_FLOWS.md`? |
|---|---|---|---|
| `<mới / đổi tên / bỏ>` | `<…>` | `<…>` | `<có / không>` |

## 4. Thay đổi quyền (RBAC)

- Permission mới / đổi vai trò được cấp: `<liệt kê hoặc "Không có">`.
- Đã cập nhật bảng vai trò ở `USER_GUIDE.md` §1.1 và mô tả quyền ở từng màn hình: `<có / không>`.
- Thay đổi RBAC cần Owner duyệt theo `docs/governance/RBAC_MATRIX.md`; mẫu này chỉ ghi nhận, không thay thế việc duyệt.

## 5. Kiểm tra trước khi đóng

- [ ] Mọi mô tả khớp code đã merge ở `target_sha`, không mô tả tính năng chưa có.
- [ ] Không có nút hay luồng duyệt release được mô tả như có trên giao diện (O-07).
- [ ] Secret chỉ được mô tả là "Đã cấu hình" / "Chưa có", không có ví dụ giá trị thật.
- [ ] Ví dụ chỉ dùng dữ liệu giả (`org-demo`, `Học viên Test 01`, `@example.com`).
- [ ] Link Markdown mới trỏ tới file có thật.
- [ ] FAQ của release đã điền theo [RELEASE_FAQ_TEMPLATE.md](./RELEASE_FAQ_TEMPLATE.md).

## Người duyệt cần kiểm tra

- Bảng mục 2 khớp đủ các thay đổi có ảnh hưởng người dùng trong release notes.
- Các điểm `UNVERIFIED` còn lại và lý do.
