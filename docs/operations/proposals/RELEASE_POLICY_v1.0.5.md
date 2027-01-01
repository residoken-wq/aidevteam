# Đề xuất chính sách Release & Human Approval (v1.0.5)

| Thuộc tính | Giá trị |
|---|---|
| Policy ID | `ai-dev-team-release-governance` |
| Phiên bản đề xuất | `1.0.5` (thay `1.0.4` khi được kích hoạt) |
| Trạng thái | **ĐỀ XUẤT (PROPOSED) — CHƯA CÓ HIỆU LỰC** |
| File YAML đề xuất | [`approval-policy-v1.0.5.yaml`](../../../policies/proposals/approval-policy-v1.0.5.yaml) |
| Bản đang hiệu lực | [`approval-policy.yaml`](../../../policies/approval-policy.yaml) và [`RELEASE_POLICY.md`](../RELEASE_POLICY.md) (`1.0.4`) |
| Tham chiếu | Owner chọn "Bỏ yêu cầu này" cho `claude-review` ngày 01/01/2027; D-2026-12-21-02 (ruleset `main-protection`) |

> **Không thuộc release 0.17.0.** Manifest 0.17.0 ghi policy `1.0.4`. Kích hoạt `1.0.5` trước khi release xong sẽ làm gate từ chối với `policy_version_mismatch`.

## 1. Vì sao

Policy 1.0.4 bắt buộc check `claude-review`, nhưng check này chưa chạy trên PR của repo. Nếu đưa vào ruleset GitHub, mọi PR sẽ chờ một check không bao giờ tới. Ruleset thật đang bắt buộc `ci` và `e2e`.

## 2. Thay đổi so với 1.0.4

| Thành phần | `1.0.4` | Đề xuất `1.0.5` |
|---|---|---|
| `policy_version` / `supersedes` | `1.0.4` / `1.0.3` | `1.0.5` / `1.0.4` |
| `effective_date`, `owner_decision.confirmed`, `confirmed_on` | Đã điền | `null`, `false`, `null` tới khi kích hoạt |
| `github_controls.required_status_checks` | `[claude-review]` | `[ci, e2e]` |
| `implementation.policy_document_approved`, `notes` | `true`, ghi chú 1.0.4 | `false`, ghi chú đề xuất |
| Mọi mục khác | | **Không đổi** |

**Vì sao ghi `ci` và `e2e` thay vì để trống:** danh sách trống hợp lệ theo schema, nhưng đọc như "không cần check nào", trong khi ruleset đang bắt buộc đúng hai check này.

Quy tắc "review của Claude hay bot không phải approval của người" giữ nguyên.

## 3. Ảnh hưởng

- Không đổi ai duyệt, hạn duyệt, khung giờ, hotfix hay điều kiện của gate.
- Code hiện chỉ kiểm tra kiểu dữ liệu của `required_status_checks`, không dùng giá trị để chặn merge. Việc chặn do ruleset GitHub làm.
- Bản đề xuất **fail closed** nếu nạp nhầm: parser chỉ nhận `1.0.4` và trả `policy_version_unsupported`.

## 4. Kế hoạch kích hoạt

1. **PR đề xuất (hiện tại):** thêm 2 file đề xuất. Không đổi policy đang hiệu lực, không đổi code.
2. **Owner trả lời mục 5**, ghi vào `DECISION_LOG.md`.
3. **PR hỗ trợ `1.0.5`** trong parser, loader, manifest và test.
4. **PR kích hoạt riêng**, sau khi 0.17.0 phát hành xong và không còn manifest `1.0.4` đang chờ. Chuyển `1.0.4` vào `archive/`; điền ngày và xác nhận; sửa `RELEASE_POLICY.md` §8 và bảng lịch release. **Owner tự merge.**

## 5. Câu hỏi cho Owner

| # | Câu hỏi | Đề xuất |
|---|---|---|
| Q1 | `release_train.required_gates` vẫn có `claude_review_status_passed`. Bản này giữ nguyên vì quyết định chỉ nói về required checks. Có bỏ luôn không? | **Bỏ cùng lần kích hoạt.** Giữ lại thì policy vẫn đòi một check không chạy, và mỗi hồ sơ phải ghi ngoại lệ |
| Q2 | Khi nào kích hoạt? | Sau khi 0.17.0 phát hành và UAT xong |
