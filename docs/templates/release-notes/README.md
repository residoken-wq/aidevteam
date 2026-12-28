# Mẫu Release Notes & Changelog (P9-02A)

Thư mục này chứa hai mẫu tài liệu bản nháp release notes sinh từ `manifest.json` của đợt phát hành:

- [`internal.md`](./internal.md): Bản nháp cho đội ngũ kỹ thuật / vận hành (`--audience internal`, mặc định). Bao gồm đầy đủ khối định danh (`version`, `target_sha`, digest image `api`/`web`, `pipeline_run_id`, `release_manifest_digest`, ngày tạo, trạng thái `DRAFT — chưa được duyệt`), các PR nhóm theo Conventional Commit (`feat`, `fix`, `perf`, `docs`, `test`, `chore`, `khác`) kèm link PR trên GitHub, và mục `Migration` riêng.
- [`end-user.md`](./end-user.md): Bản nháp cho người dùng cuối (`--audience end-user`). Giữ khối định danh đối chiếu phiên bản / SHA / digest, chỉ liệt kê nhóm `feat`, `fix`, `perf`, và loại bỏ số PR, link nội bộ, tên nhánh, mã task.

## Cách sinh bản nháp (chỉ đọc cục bộ, không gọi mạng, không dùng AI)

```bash
pnpm release:notes --manifest docs/releases/<version>/manifest.json --out docs/releases/<version>/RELEASE_NOTES_INTERNAL.md --audience internal
pnpm release:notes --manifest docs/releases/<version>/manifest.json --out docs/releases/<version>/RELEASE_NOTES.md --audience end-user
```

Tuỳ chọn bổ sung:
- `--prs <file.json>`: nạp danh sách tiêu đề PR cục bộ (nếu chưa có trong lịch sử `git log` hoặc `RELEASE_MANIFEST.md` cùng thư mục).
- `--repo <owner/repo>`: chỉ định repo để dựng link `https://github.com/<repo>/pull/<n>` (chỉ dùng cho `internal`).
- `--json`: xuất tóm tắt JSON ra stdout.

## Quy tắc bắt buộc

1. Mọi bản nháp sinh ra có trạng thái `DRAFT — chưa được duyệt` và **không** phải approval. Bản nháp **bắt buộc phải được người duyệt (Owner / người phụ trách phát hành)** rà soát trước khi công bố.
2. Script từ chối ghi đè file `--out` đã tồn tại (`exit 1`) và từ chối manifest sai schema / thiếu `target_sha` 40 hex / thiếu digest `@sha256:...` (`exit 2`).
3. Mọi văn bản từ PR đều được coi là dữ liệu không tin cậy và đi qua bước escape Markdown trước khi ghi file.

## Xem thêm (P9-02B)

- [`../RELEASE_FAQ_TEMPLATE.md`](../RELEASE_FAQ_TEMPLATE.md): mẫu FAQ phát hành cho người dùng, điền từ bản nháp `--audience end-user`.
- [`../USER_DOC_CHANGE_TEMPLATE.md`](../USER_DOC_CHANGE_TEMPLATE.md): mẫu đối chiếu thay đổi trong release với tài liệu người dùng.
- [`../../guides/USER_GUIDE.md`](../../guides/USER_GUIDE.md): hướng dẫn sử dụng theo từng màn hình.
