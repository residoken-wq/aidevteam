# Release Train hằng ngày theo project (P6-03)

> **Trạng thái:** đã có hàm thuần `planReleaseTrain` (`@aidevteam/contracts`), bảng `release_trains` (migration `0033_release_trains`) và CLI admin `release train open|attach|list`; **chưa** có scheduler chạy nền, HTTP endpoint hay UI.

## 1. Lập lịch & cửa sổ cắt lô (`planReleaseTrain`)

Hàm thuần `planReleaseTrain({ policy, now, timezone })` trong `packages/contracts/src/release-train.ts`:

- Đọc `policy.release_train.enabled`, `policy.release_train.execution_time_local` và `policy.timezone` từ `ReleasePolicyV1_0_2` (không hard-code giờ chạy hay múi giờ).
- Fail closed:
  - `policy.release_train.enabled !== true` → `{ ok: false, reason: "train_disabled" }`.
  - `policy.release_train.execution_time_local === null` → `{ ok: false, reason: "train_execution_time_unset" }`.
  - Giá trị thời gian/múi giờ/`now` không hợp lệ → `{ ok: false, reason: "train_config_invalid" }`.
- Khi hợp lệ:
  - Dùng `Intl.DateTimeFormat` với `timeZone` của policy để tính `trainDate` (`YYYY-MM-DD`) theo giờ địa phương.
  - Tính `cutoffAt` (thời điểm `execution_time_local` của ngày `trainDate` đổi sang UTC `Date`) và `isBeforeCutoff` (`now < cutoffAt`).

## 2. Lược đồ DB & ràng buộc (`0033_release_trains`)

Bảng `release_trains`:

- FK ghép `(project_id, org_id)` tới `projects (id, org_id)` để cô lập tenant.
- **`UNIQUE (project_id, train_date)`**: chốt cứng ở mức DB ngăn tạo quá 1 train mỗi ngày mỗi project.
- `state IN ('open', 'manifest_attached', 'cancelled')` với `CHECK ((state = 'manifest_attached') = (manifest_id IS NOT NULL))`.
- FK ghép `(manifest_id, project_id, org_id)` tới `release_manifests (id, project_id, org_id)`.
- Trigger `release_trains_enforce_transition`:
  - `INSERT` chỉ được bắt đầu ở `open`.
  - `UPDATE` chỉ cho phép chuyển tiến `open → manifest_attached` hoặc `open → cancelled`; các cột định danh (`org_id`, `project_id`, `train_date`, `opened_by_github_user_id`, `created_at`) và `manifest_id` (khi đã gắn) là bất biến.
  - **Kiểm tra `kind = 'release_train'`:** được kiểm tra **cả trong trigger DB** (`release_trains_enforce_transition` truy vấn `release_manifests.kind` theo `(manifest_id, project_id, org_id)`) **lẫn trong transaction** của lệnh `attach`, nên dù gọi CLI hay SQL trực tiếp đều không thể gắn `emergency_hotfix` vào train.
- Trigger `release_trains_no_delete` và `release_trains_no_truncate` dùng `forbid_mutation()` chặn `DELETE` và `TRUNCATE`.

## 3. CLI admin (`packages/db/src/admin-cli.ts`)

Đọc policy qua `loadReleasePolicy` (`packages/db/src/policy-loader.ts`, hỗ trợ `APPROVAL_POLICY_FILE`); mọi thao tác `open`/`attach` yêu cầu `github_user_id` nằm trong `user_allowlist`.

- **Mở train trong ngày:**
  `release train open <org_slug> <project_slug> <github_user_id>`
  - Nếu `planReleaseTrain` từ chối: ghi audit `release.train_open_refused` (khi đọc được policy v1.0.2 và xác định được org/project/allowlist), in `refused reason=<reason>` và thoát mã `1`, không tạo dòng train. Nếu file policy thiếu/không hợp lệ (`loadReleasePolicy` lỗi), fail closed ngay với `refused reason=<reason>` và thoát mã `1`.
  - Nếu chưa có train ngày `trainDate`: chèn `open`, ghi audit `release.train_opened`, in `opened train=<id> date=<train_date> state=open`.
  - Nếu đã có train ngày `trainDate`: không chèn thêm, không ghi audit mới, in `exists train=<id> state=<state> date=<train_date>`.
- **Gắn manifest vào train đang mở:**
  `release train attach <org_slug> <project_slug> <train_date> <manifest_digest> <github_user_id>`
  - Yêu cầu train đang `open`, manifest thuộc cùng `(org_id, project_id)` và `kind = 'release_train'`; ghi audit `release.train_manifest_attached`.
- **Liệt kê train (mới nhất trước):**
  `release train list <org_slug> <project_slug>`
