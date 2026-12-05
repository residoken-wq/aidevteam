# Release 0.3: Approval record

> **Trạng thái: `RECORDED`** · Người vận hành/Owner (`228839459`) xác nhận nội dung trong phiên lúc 2026-12-05T10:47:47Z ("xác nhận approval record").
> Claude soạn từ đối chiếu GitHub API và khối tóm tắt `release.sh` do Owner gửi. Claude **không** tự duyệt và không giả lập approval (CLAUDE.md §2-2, §2-6).
> Bản ghi chỉ có hiệu lực khi người vận hành (con người) xác nhận nội dung trong phiên.
> Nguồn duy nhất là comment trên PR manifest #121. Teams/chat không phải nguồn approval (§2-7).
> Các trường lấy theo `approval_record.required_fields` của `policies/approval-policy.yaml` **v1.0.2**.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả (Claude, GitHub API 05/12/2026) |
|---|---|
| Comment do đúng tài khoản Owner viết (so **ID số**, `allowed_approver_user_ids`) | ✅ cả hai comment: `user.id = 228839459`, `user.type = User` (không phải bot/app) |
| Comment chưa bị sửa sau khi đăng (`edited_comment_is_invalid`) | ✅ `created_at = updated_at` ở cả hai |
| Lệnh đúng cú pháp, một dòng (`command_must_be_exact`) | ✅ `/approve-production <digest>`, `/approve-uat <digest>` |
| Digest trong comment = digest manifest tính lại | ✅ `sha256:1c6ed2d3…43fb54` = SHA-256 của `docs/releases/0.3/RELEASE_MANIFEST.md` tại `39d0954` (head PR #121) |
| Image đã deploy = image trong manifest | ✅ khối tóm tắt `release.sh`: api `sha256:7493203c…`, web `sha256:6e0d7834…` |
| `pipeline_run_id` là run xanh của đúng `target_sha` | ✅ ci `47507033606` success trên `0c31870` |
| Production duyệt **trước** deploy (`production_approval_before_deploy`) | ✅ comment 10:34:23Z → deploy 10:36:10Z |
| Deploy trong `ttl_minutes: 120` | ✅ 1 phút 47 giây sau comment |
| UAT duyệt **sau** deploy (`uat_approval_after_deploy`) | ✅ deploy 10:36:10Z → UAT 10:45:16Z |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| `approval_id` | `rel-0.3-uat-20261205` | `rel-0.3-prod-20261205` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-05T10:45:16Z` | `2026-12-05T10:34:23Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:1c6ed2d33b4397b8d192b4201166b2dcfd3496e29ea3593971cbba782c43fb54` | `sha256:1c6ed2d33b4397b8d192b4201166b2dcfd3496e29ea3593971cbba782c43fb54` |
| `target_sha` | `0c31870baade43123a206dbe6c6dce6d0e72d9d3` | `0c31870baade43123a206dbe6c6dce6d0e72d9d3` |
| `pipeline_run_id` | `47507033606` | `47507033606` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/121#issuecomment-7436678022 | https://github.com/residoken-wq/aidevteam/pull/121#issuecomment-7436546335 |
| `recorded_at` | `2026-12-05T10:47:47Z` | `2026-12-05T10:47:47Z` |
| Người vận hành ghi (GitHub user ID số) | `228839459` | `228839459` |

Ghi chú: bản ghi chưa được chèn vào bảng `release_approvals`. Approval service (P6-05) đang tắt, và chèn vào DB production là thao tác trên hệ thống thật, cần Owner duyệt riêng.
