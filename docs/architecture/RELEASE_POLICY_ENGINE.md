# Release Policy Engine (P6-01 / P6-01b)

> **Trạng thái:** `IMPLEMENTATION_PENDING` — đã có schema v1.0.2, bộ đánh giá thuần (kể cả post-deploy gates), loader và `PolicyService`/`PolicyModule`; các endpoint và luồng duyệt release thuộc P6-02 trở đi.

## 1. Cách nạp policy
- **Đường dẫn:** nếu cấu hình `APPROVAL_POLICY_FILE` (đường dẫn tuyệt đối, tuỳ chọn), loader đọc file đó; mặc định dùng `path.resolve(process.cwd(), "policies/approval-policy.yaml")` (trong Docker image nằm tại `/app/policies/approval-policy.yaml`).
- **Parse an toàn (`apps/api/src/policy/policy-loader.ts`):**
  - Giới hạn kích thước tối đa **64 KiB**.
  - Dùng `parseDocument` (`customTags: []`, `uniqueKeys: true`, `strict: true`) và `doc.toJS` (`maxAliasCount: 16`) của gói `yaml@2.9.1` (kiểm tra cả `doc.errors` và `doc.warnings` để chặn custom tag như `!!js/function`; tham chiếu tài liệu `https://eemeli.org/yaml/#options` cần đối chiếu khi có mạng — `UNVERIFIED` ở môi trường offline).
- **Vòng đời (`PolicyService` / `PolicyModule`):**
  - Nạp **một lần** lúc khởi động, đóng băng sâu (`deepFreeze`) và trả qua `getActivePolicy()`.
  - Ghi đúng một dòng log: `policy_loaded version=1.0.2` hoặc `policy_unavailable reason=<mã>`, không in nội dung file hay đường dẫn tuyệt đối.
  - App vẫn khởi động bình thường khi policy lỗi và không đổi `/health/ready`; các tính năng release phải kiểm tra `getActivePolicy().ok === true` và từ chối khi `false`.

## 2. Phiên bản có hiệu lực & tương thích manifest
- **Evaluator chỉ nạp đúng một phiên bản có hiệu lực:** `EFFECTIVE_POLICY_VERSION = "1.0.2"` (`packages/contracts/src/release-policy.ts`).
- Bản cũ `1.0.1` (`policies/archive/approval-policy-v1.0.1.yaml`) hoặc mọi phiên bản khác (`"1.0.3"`, `"1.0.2 "`) bị từ chối fail closed với `policy_version_unsupported`.
- **Release manifest (`packages/contracts/src/release-manifest.ts`):**
  - `ReleaseManifestV1Schema.policy_version` kiểm tra theo `KNOWN_POLICY_VERSIONS = ["1.0.1", "1.0.2"]` để vẫn đọc và kiểm digest cho các manifest lịch sử (`1.0.1`) mà không đổi hàm canonicalize/digest.
  - Dùng `manifestMatchesEffectivePolicy(manifest, policy)` (trả `true` chỉ khi trùng `EFFECTIVE_POLICY_VERSION` và `policy.policy_version`) để chặn manifest của policy cũ khi xét duyệt/triển khai.

## 3. Các lý do fail closed
`parseReleasePolicy(raw)` trả về `{ ok: false, reason, message }` với đúng 4 mã:

| Mã lỗi | Điều kiện kích hoạt |
|---|---|
| `policy_missing` | File không tồn tại (`ENOENT`), `raw` là `null`/`undefined`, mảng, hoặc kiểu không phải object |
| `policy_version_missing` | Thiếu `policy_version` hoặc không phải chuỗi khác rỗng |
| `policy_version_unsupported` | `policy_version !== EFFECTIVE_POLICY_VERSION` (kể cả `"1.0.1"`, `"1.0.3"`, `"1.0.2 "`) |
| `policy_invalid` | File > 64 KiB, YAML hỏng/custom tag/alias quá giới hạn/khóa trùng, hoặc sai `ReleasePolicyV1_0_2Schema` (khóa lạ ở gốc hoặc bất kỳ object con nào do `.strict()`, `policy_id` sai, nới bất kỳ quy tắc an toàn nào ở §3b, `execution_time_local` sai `HH:MM`, `ttl_minutes <= 0`, `allowed_approver_user_ids` rỗng/>10/trùng/không dương, `alternate_approver` không phải số nguyên dương hoặc `null`, thiếu hoặc sai định dạng ISO `YYYY-MM-DD` ở `effective_date`/`confirmed_on`) |

## 3b. Quy tắc an toàn bị khoá (v1.0.2)
- File giữ `policy_version: 1.0.2` nhưng bị sửa yếu đi ở bất kỳ khoá `z.literal(...)` nào đều bị từ chối (`policy_invalid`). Muốn đổi phải ra phiên bản policy mới và quyết định của Owner.
- Giá trị bị khoá:
  - `policy_id = "ai-dev-team-release-governance"`, `policy_version = "1.0.2"`;
  - `defaults`: `fail_closed=true`, `production_deploy_by_agents=false`, `bypass_branch_protection=false`, `approval_is_bound_to_exact_artifact=true`;
  - `owner_decision.sev1_sev2_requires_separate_owner_approval=true`;
  - `release_train`: `require_owner_approval_before_production=true`, `allow_unapproved_items=false`;
  - `emergency_hotfix`: `require_separate_owner_approval_before_production=true`, `auto_approve=false`, `approval_reuse_from_release_train=false`;
  - `high_risk_changes.require_separate_owner_approval=true`;
  - `approval_channel`: `kind="pr_comment"`, `command_must_be_exact=true`, `edited_comment_is_invalid=true`, `approver_identity="github_numeric_user_id"`, `bot_or_app_comments_are_invalid=true`, `gui_records_decisions=false`, `chat_or_notification_is_approval=false`;
  - `approval_record`: `reject_on_manifest_change=true`, `reject_on_target_sha_change=true`, `reject_on_pipeline_run_change=true`, `reject_on_expiry=true`, `production_approval_before_deploy=true`;
  - `github_controls`: `require_code_ci_checks=true`, `do_not_treat_bot_review_as_human_approval=true`, `no_self_approval_by_ai=true`;
  - `audit`: `append_only=true`, `notification_required_before_automated_verification=true`.

## 4. Ánh xạ gate và high-risk triggers
- **`evaluateReleaseGates(policy, kind, evidence)`** (`kind` ∈ `"release_train" | "emergency_hotfix"`):
  - Đọc danh sách `required_gates` động từ `policy[kind].required_gates` (v1.0.2: `release_train` có 8 gate thay `staging_verified`; `emergency_hotfix` có 7 gate gồm cả `pre_deploy_backup_taken`).
  - Ánh xạ từng gate: `true` → `PASS`, `false` → `FAIL`, `undefined`/thiếu → `MISSING`.
  - Key trong `evidence` không nằm trong `required_gates` (ví dụ `staging_verified` cũ) được bỏ qua và ghi vào `ignoredEvidence`.
  - Loại release đang `enabled: false` trong policy luôn có blocker `release_kind_disabled` và `eligible: false`.
  - `release_train` khi `execution_time_local === null` luôn có blocker `train_execution_time_unset` và `eligible: false` kể cả khi mọi gate `PASS` (CLAUDE.md §2-1); với file thật (`"14:00"`), không có blocker này.
- **`evaluatePostDeployGates(policy, evidence)`**:
  - Đọc danh sách `policy.release_train.post_deploy_gates` động (`production_healthcheck_passed`, `uat_signed_off`).
  - Trả `{ policyVersion, passed, gates, ignoredEvidence, blockers }`; thiếu hoặc `false` ở bất kỳ gate nào (hoặc `release_train.enabled === false`) đều cho `passed: false`.
- **`classifyHighRiskTriggers(policy, triggers)`**:
  - Phân loại theo `policy.high_risk_changes.triggers` (8 trigger trong v1.0.2, gồm cả `payment_or_billing` và `multi_tenant_isolation`) thành `known` và `unknown`.
  - Trả `requiresSeparateOwnerApproval = true` khi có trigger `unknown` (kể cả nếu `require_separate_owner_approval` là `false`, theo O-11) hoặc khi có trigger `known` và `require_separate_owner_approval === true`; danh sách rỗng trả `false`.
