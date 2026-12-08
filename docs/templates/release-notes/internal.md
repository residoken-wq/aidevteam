# Release Notes `<VERSION>` (Internal)

> **Trạng thái: `DRAFT — chưa được duyệt`** · Sinh tự động từ `manifest.json` (chỉ đọc dữ liệu cục bộ, không gọi mạng). Bản nháp phải được người duyệt trước khi phát hành.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `<X.Y.Z>` |
| Dự án | `<project_slug>` |
| `target_sha` | `<40-char lowercase hex SHA>` |
| Image `api` | `<ghcr.io/owner/aidevteam-api@sha256:...>` |
| Digest `api` | `<sha256:...>` |
| Image `web` | `<ghcr.io/owner/aidevteam-web@sha256:...>` |
| Digest `web` | `<sha256:...>` |
| `pipeline_run_id` | `<run_id> (ci) · <run_id> (build-image)` |
| `release_manifest_digest` | `<sha256:...>` |
| Ngày tạo | `<YYYY-MM-DD>` |
| Trạng thái | `DRAFT — chưa được duyệt` |

## 2. Thay đổi theo nhóm Conventional Commit

### Tính năng mới (`feat`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Sửa lỗi (`fix`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Hiệu năng (`perf`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Tài liệu (`docs`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Kiểm thử (`test`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Bảo trì (`chore`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

### Thay đổi khác (`khác`)

- [#<PR_NUMBER>](https://github.com/<owner>/<repo>/pull/<PR_NUMBER>) — `<tiêu đề đã escape>`

## 3. Migration

- `<0001_example_migration>` *(hoặc `- (không có)`)*
