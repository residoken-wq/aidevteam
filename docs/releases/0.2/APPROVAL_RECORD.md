# Release 0.2: Approval record

> **Trạng thái: `RECORDED`** · Người vận hành/Owner (`228839459`) xác nhận nội dung trong phiên lúc 2026-12-05T06:25:10Z ("xác nhận tại đây", trả lời yêu cầu xác nhận APPROVAL_RECORD.md).
> Claude soạn giá trị từ đối chiếu GitHub API và `deploy.log` do Owner gửi. Claude **không** tự duyệt và không giả lập approval (CLAUDE.md §2-2, §2-6).
> Bản ghi chỉ có hiệu lực khi người vận hành (con người) xác nhận nội dung, giống `docs/releases/0.1/APPROVAL_RECORD.md`.
> Nguồn duy nhất là comment trên PR manifest #105. Teams/chat không phải nguồn approval (§2-7).
> Các trường lấy theo `approval_record.required_fields` của `policies/approval-policy.yaml` v1.0.1; ánh xạ sang cột DB như bản 0.1 §1.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả (Claude, GitHub API 05/12/2026) |
|---|---|
| Comment do đúng tài khoản Owner viết (so **ID số**) | ✅ cả hai comment: `user.id = 228839459`, `author_association = OWNER` |
| Comment chưa bị sửa sau khi đăng | ✅ `created_at = updated_at` ở cả hai |
| Digest trong comment = digest manifest tính lại | ✅ `sha256:355b58c7…a39c3` = SHA-256 của `docs/releases/0.2/RELEASE_MANIFEST.md` tại `d1b2265` |
| `target_sha` + image trong manifest = thứ đã deploy | ✅ lệnh deploy dùng đúng 2 digest image của manifest (theo lệnh Claude gửi; Owner báo `result=OK`) |
| `pipeline_run_id` là run xanh của đúng `target_sha` | ✅ ci `47461651176` success trên `0602ce1` |
| Deploy trong TTL 120 phút (D-2026-12-02-07) | ✅ comment 05:49:16Z → deploy 06:00:17Z (11 phút) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| `approval_id` | `rel-0.2-uat-20261205` | `rel-0.2-prod-20261205` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-05T06:18:27Z` | `2026-12-05T05:49:16Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:355b58c711bc877a7018bae62eeccb296d15a9e6e8f8ca2cfae8ac3aaf5a39c3` | `sha256:355b58c711bc877a7018bae62eeccb296d15a9e6e8f8ca2cfae8ac3aaf5a39c3` |
| `target_sha` | `0602ce1afe40ea2c9e6f71f8b48c15df566a94a2` | `0602ce1afe40ea2c9e6f71f8b48c15df566a94a2` |
| `pipeline_run_id` | `47461651176` | `47461651176` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/105#issuecomment-7433253427 | https://github.com/residoken-wq/aidevteam/pull/105#issuecomment-7432904156 |
| `recorded_at` | `2026-12-05T06:25:10Z` | `2026-12-05T06:25:10Z` |
| Người vận hành ghi (GitHub user ID số) | `228839459` | `228839459` |

Thứ tự: production 05:49:16Z → deploy 06:00:17Z → UAT 06:18:27Z. UAT ký sau deploy theo biện pháp bù ở manifest §6.

Ghi chú: bản ghi chưa được chèn vào bảng `release_approvals`, vì approval service thuộc P6-05. Chèn vào DB production là thao tác trên hệ thống thật, cần Owner duyệt riêng.
