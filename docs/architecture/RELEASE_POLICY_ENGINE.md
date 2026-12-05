# Release Policy Engine (P6-01)

> **Trạng thái:** `IMPLEMENTATION_PENDING` — đã có schema, bộ đánh giá thuần, loader và `PolicyService`/`PolicyModule`; các endpoint và luồng duyệt release thuộc P6-02 trở đi.

## 1. Cách nạp policy
- **Đường dẫn:** nếu cấu hình `APPROVAL_POLICY_FILE` (đường dẫn tuyệt đối, tuỳ chọn), loader đọc file đó; mặc định dùng `path.resolve(process.cwd(), "policies/approval-policy.yaml")` (trong Docker image nằm tại `/app/policies/approval-policy.yaml`).
- **Parse an toàn (`apps/api/src/policy/policy-loader.ts`):**
  - Giới hạn kích thước tối đa **64 KiB**.
  - Dùng `parseDocument` (`customTags: []`, `uniqueKeys: true`, `strict: true`) và `doc.toJS` (`maxAliasCount: 16`) của gói `yaml@2.9.1` (kiểm tra cả `doc.errors` và `doc.warnings` để chặn custom tag như `!!js/function`; tham chiếu tài liệu `https://eemeli.org/yaml/#options` cần đối chiếu khi có mạng — `UNVERIFIED` ở môi trường offline).
- **Vòng đời (`PolicyService` / `PolicyModule`):**
  - Nạp **một lần** lúc khởi động, đóng băng sâu (`deepFreeze`) và trả qua `getActivePolicy()`.
  - Ghi đúng một dòng log: `policy_loaded version=1.0.1` hoặc `policy_unavailable reason=<mã>`, không in nội dung file hay đường dẫn tuyệt đối.
  - App vẫn khởi động bình thường khi policy lỗi và không đổi `/health/ready`; các tính năng release phải kiểm tra `getActivePolicy().ok === true` và từ chối khi `false`.

## 2. Phiên bản hỗ trợ
- `SUPPORTED_POLICY_VERSIONS = ["1.0.1"]` (`packages/contracts/src/release-policy.ts`).
- Bản đề xuất `1.0.2` hiện chưa có file (`SOURCE_MISSING`) và chưa có quyết định hiệu lực của Owner, nên bị từ chối theo nguyên tắc fail closed (O-03).

## 3. Các lý do fail closed
`parseReleasePolicy(raw)` trả về `{ ok: false, reason, message }` với đúng 4 mã:

| Mã lỗi | Điều kiện kích hoạt |
|---|---|
| `policy_missing` | File không tồn tại (`ENOENT`), `raw` là `null`/`undefined`, mảng, hoặc kiểu không phải object |
| `policy_version_missing` | Thiếu `policy_version` hoặc không phải chuỗi khác rỗng |
| `policy_version_unsupported` | `policy_version` không thuộc `SUPPORTED_POLICY_VERSIONS` (kể cả `"1.0.2"`, `"1.0.1 "`) |
| `policy_invalid` | File > 64 KiB, YAML hỏng/custom tag/alias quá giới hạn/khóa trùng, hoặc sai `ReleasePolicyV1_0_1Schema` (khóa lạ do `.strict()`, `policy_id` sai, nới bất kỳ quy tắc an toàn nào được khoá ở §3b, `execution_time_local` sai `HH:MM`, `ttl_minutes <= 0`) |

## 3b. Quy tắc an toàn bị khoá (v1.0.1)
- File vẫn giữ `policy_version: 1.0.1` nhưng bị sửa yếu đi thì vẫn bị từ chối (`policy_invalid`). Muốn đổi một trong các giá trị dưới đây phải ra phiên bản policy mới, có schema riêng và quyết định của Owner.
- Giá trị bị khoá:
  - `defaults`: `fail_closed=true`, `production_deploy_by_agents=false`, `bypass_branch_protection=false`, `approval_is_bound_to_exact_artifact=true`;
  - `owner_decision.sev1_sev2_requires_separate_owner_approval=true`;
  - `release_train`: `require_owner_approval_before_production=true`, `allow_unapproved_items=false`;
  - `emergency_hotfix`: `require_separate_owner_approval_before_production=true`, `auto_approve=false`, `approval_reuse_from_release_train=false`;
  - `high_risk_changes.require_separate_owner_approval=true`;
  - `approval_record`: `reject_on_manifest_change`, `reject_on_target_sha_change`, `reject_on_expiry` đều `true`;
  - `github_controls`: `require_code_ci_checks`, `do_not_treat_bot_review_as_human_approval`, `no_self_approval_by_ai` đều `true`;
  - `audit.append_only=true`.

## 4. Ánh xạ gate và high-risk triggers
- **`evaluateReleaseGates(policy, kind, evidence)`** (`kind` ∈ `"release_train" | "emergency_hotfix"`):
  - Đọc danh sách `required_gates` động từ `policy[kind].required_gates` (không hard-code).
  - Ánh xạ từng gate: `true` → `PASS`, `false` → `FAIL`, `undefined`/thiếu → `MISSING`.
  - Key trong `evidence` không nằm trong `required_gates` được bỏ qua và ghi vào `ignoredEvidence` (không ảnh hưởng `eligible`).
  - Loại release đang `enabled: false` trong policy luôn có blocker `release_kind_disabled` và `eligible: false`.
  - `release_train` khi `execution_time_local === null` luôn có `blockers: ["train_execution_time_unset"]` và `eligible: false` kể cả khi mọi gate `PASS` (CLAUDE.md §2-1).
- **`classifyHighRiskTriggers(policy, triggers)`**:
  - Phân loại theo `policy.high_risk_changes.triggers` thành `known` và `unknown`.
  - Trả `requiresSeparateOwnerApproval = true` khi có trigger `unknown` (kể cả nếu `require_separate_owner_approval` là `false`, theo O-11) hoặc khi có trigger `known` và `require_separate_owner_approval === true`; danh sách rỗng trả `false`.
