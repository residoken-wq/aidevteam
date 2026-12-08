# Release 0.4: Approval record

> **Trạng thái: `RECORDED`** · Người vận hành/Owner (`228839459`) xác nhận nội dung trong phiên lúc 2026-12-08T07:28:29Z ("xác nhận approval record").
> Claude soạn 08/12/2026 từ đối chiếu GitHub API và khối tóm tắt `release.sh` do Owner gửi. Claude **không** tự duyệt và không giả lập approval (CLAUDE.md §2-2, §2-6).
> Bản ghi chỉ có hiệu lực khi người vận hành (con người) xác nhận nội dung trong phiên.
> Nguồn duy nhất là comment trên PR manifest #178. Teams/chat không phải nguồn approval (§2-7).
> Các trường lấy theo `approval_record.required_fields` của `policies/approval-policy.yaml` **v1.0.2**. Digest là digest JSON của `manifest.json` (D-2026-12-06-02, áp dụng từ release đầu tiên sau P6-08, tức 0.4).

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả (Claude, GitHub API 08/12/2026) |
|---|---|
| Comment do đúng tài khoản Owner viết (so **ID số**) | ✅ `user.id = 228839459` ở cả hai comment dùng làm approval |
| Comment chưa bị sửa sau khi đăng | ✅ `created_at = updated_at` |
| Lệnh đúng cú pháp, một dòng | ✅ `/approve-production <digest>`, `/approve-uat <digest>` |
| Digest trong comment = digest manifest tính lại | ✅ `sha256:442e343c…f5bc` = `computeReleaseManifestDigest(docs/releases/0.4/manifest.json)` tại head PR #178 (`manifest.json` không đổi qua các commit `6debd45` → `8445492`, SHA-256 file `654f8c03…`) |
| Image đã deploy = image trong manifest | ✅ khối tóm tắt `release.sh` + `docker compose ps`: api `sha256:fff02444…`, web `sha256:c3af543e…`; `notifier` cùng image api |
| `pipeline_run_id` là run xanh của đúng `target_sha` | ✅ ci `47959664816`, build-image `47959664803` success trên `2c96348` |
| Production duyệt **trước** deploy | ✅ comment 06:42:22Z → deploy 06:56:20Z |
| Deploy trong `ttl_minutes: 120` | ✅ 13 phút 58 giây sau comment |
| UAT duyệt **sau** deploy | ✅ deploy 06:56:20Z → UAT 07:04:18Z |

**Comment không dùng làm approval:** [#issuecomment-7505933358](https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7505933358) (`/approve-production`, 04:28:29Z). Hợp lệ về cú pháp và digest nhưng **hết hạn** lúc 06:28:29Z, trước giờ deploy. Owner comment lại theo đề xuất của Claude.

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| `approval_id` | `rel-0.4-uat-20261208` | `rel-0.4-prod-20261208` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-08T07:04:18Z` | `2026-12-08T06:42:22Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc` | `sha256:442e343c998a449d4115a8af11d8840abccf4b38209d52002a0345ae1c12f5bc` |
| `target_sha` | `2c96348ed055ca32fadab6f81d1b5fd9c6aa5149` | `2c96348ed055ca32fadab6f81d1b5fd9c6aa5149` |
| `pipeline_run_id` | `47959664816` | `47959664816` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7509048779 | https://github.com/residoken-wq/aidevteam/pull/178#issuecomment-7508552942 |
| `recorded_at` | `2026-12-08T07:28:29Z` | `2026-12-08T07:28:29Z` |
| Người vận hành ghi (GitHub user ID số) | `228839459` | `228839459` |

Ghi chú:
- Bản ghi **chưa** được chèn vào bảng `release_approvals`. Approval service (P6-05) đang tắt; chèn vào DB production cần Owner duyệt riêng.
- Comment `/approve-production` cũng được tính là Owner duyệt các thay đổi rủi ro cao ở manifest §6.1 (D-2026-12-08-07).
- Như 0.3, bản ghi này soạn **sau** deploy; policy 1.0.2 §4 yêu cầu ghi trước khi deploy khi backend xác minh đang tắt. Claude đã đối chiếu comment qua GitHub API trước khi Owner chạy C1 (06:44Z), nhưng chưa thành file. Xem báo cáo sau release §7.
