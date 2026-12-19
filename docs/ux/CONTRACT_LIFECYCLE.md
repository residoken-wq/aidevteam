# Vòng đời hợp đồng task (Task Contract Lifecycle)

> Tài liệu tra cứu cho người mới và người review về vòng đời hợp đồng task (soạn → duyệt → giao việc → tạo GitHub issue), được tổng hợp từ source code và migration hiện hành của repo.

---

## 1. Các trạng thái hợp đồng

Hàm `computeContractState(contract, approvedAt, approvedSha256)` trong [`packages/contracts/src/project-contracts.ts`](../../packages/contracts/src/project-contracts.ts) xác định trạng thái hợp đồng (`ContractState`) của một task theo 4 giá trị:

| Trạng thái | Điều kiện theo `computeContractState` | Ý nghĩa |
|---|---|---|
| `missing` | `contract` là `null`/`undefined`, hoặc `TaskContractSchema.safeParse(contract)` thất bại | Task chưa có hợp đồng hoặc dữ liệu hợp đồng không hợp lệ (`contractSha256 = null`). |
| `pending` | Hợp đồng hợp lệ theo `TaskContractSchema`, nhưng `approvedAt === null` hoặc `approvedSha256 === null` | Hợp đồng đã soạn xong, đang chờ người có thẩm quyền duyệt (`contractSha256 = canonicalContractSha256(parsed.data)`). |
| `approved` | Hợp đồng hợp lệ, `approvedAt !== null`, `approvedSha256 !== null`, và `approvedSha256 === contractSha256` | Hợp đồng đã được duyệt và nội dung hiện tại khớp chính xác với bản đã duyệt. |
| `stale` | Hợp đồng hợp lệ, `approvedAt !== null`, `approvedSha256 !== null`, nhưng `approvedSha256 !== contractSha256` | Nội dung hợp đồng hiện tại khác với `contract_approved_sha256` đã lưu; cần duyệt lại. |

> **Lưu ý về `stale`:** Trong vận hành bình thường qua ứng dụng, trạng thái `stale` hầu như không xảy ra vì trigger PostgreSQL `tasks_clear_contract_approval_trg` (gọi hàm `tasks_clear_contract_approval_on_change()` trong [`packages/db/migrations/0026_task_contract_approval_issue.up.sql`](../../packages/db/migrations/0026_task_contract_approval_issue.up.sql)) tự động đặt `contract_approved_at`, `contract_approved_by` và `contract_approved_sha256` về `NULL` ngay `BEFORE UPDATE ON tasks` khi `NEW.contract IS DISTINCT FROM OLD.contract` — tức là tự đưa hợp đồng về `pending`. Do đó, `stale` đóng vai trò **lớp phòng thủ** trong trường hợp cột `contract` hoặc các cột duyệt bị sửa trực tiếp ngoài luồng ứng dụng (hoặc có lệch hash).

Ngoài ra, bảng `tasks` có ràng buộc `tasks_contract_approval_group_check` ([`packages/db/migrations/0026_task_contract_approval_issue.up.sql`](../../packages/db/migrations/0026_task_contract_approval_issue.up.sql)) đảm bảo 3 cột `contract_approved_at`, `contract_approved_by`, `contract_approved_sha256` phải cùng `NULL` hoặc cùng khác `NULL`.

---

## 2. Sơ đồ trạng thái và bảng chuyển trạng thái

```mermaid
stateDiagram-v2
    [*] --> missing : Task mới chưa có contract

    missing --> pending : Soạn & lưu hợp đồng hợp lệ\n(PUT .../contract)
    pending --> pending : Cập nhật hợp đồng\n(PUT .../contract)
    pending --> approved : Duyệt hợp đồng\n(POST .../contract/approve)

    approved --> pending : Sửa hợp đồng qua app\n(PUT .../contract + trigger tự huỷ duyệt)
    approved --> pending : Huỷ duyệt thủ công\n(DELETE .../contract/approve)
    approved --> stale : Dữ liệu bị sửa ngoài app\n(contract != approved_sha256)

    stale --> approved : Duyệt lại hợp đồng\n(POST .../contract/approve)
    stale --> pending : Sửa hợp đồng qua app / Huỷ duyệt\n(PUT .../contract hoặc DELETE .../contract/approve)
```

### Bảng chuyển trạng thái

| Từ → Sang | Sự kiện | Ai thực hiện | Quyền / Phạm vi cần có | Endpoint |
|---|---|---|---|---|
| `missing` → `pending` | Soạn và lưu hợp đồng lần đầu | `org_admin`, `maintainer`, hoặc `project_member` có quyền `write` trên project | Permission `task:write` + `verifyProjectScope(..., "write")` | `PUT /projects/:projectSlug/tasks/:number/contract` |
| `pending` → `pending` | Chỉnh sửa nội dung hợp đồng trước khi duyệt | `org_admin`, `maintainer`, hoặc `project_member` có quyền `write` trên project | Permission `task:write` + `verifyProjectScope(..., "write")` | `PUT /projects/:projectSlug/tasks/:number/contract` |
| `pending` → `approved` | Duyệt hợp đồng | `org_admin` hoặc `maintainer` | Permission `task:write` + `requireOrgWideWriteScope` (`hasOrgWideAccess(roles, "write")`) | `POST /projects/:projectSlug/tasks/:number/contract/approve` |
| `approved` → `pending` | Sửa hợp đồng qua app (trigger `tasks_clear_contract_approval_trg` tự xoá dấu duyệt) | `org_admin`, `maintainer`, hoặc `project_member` có quyền `write` trên project | Permission `task:write` + `verifyProjectScope(..., "write")` | `PUT /projects/:projectSlug/tasks/:number/contract` |
| `approved` → `pending` | Huỷ duyệt thủ công | `org_admin` hoặc `maintainer` | Permission `task:write` + `requireOrgWideWriteScope` (`hasOrgWideAccess(roles, "write")`) | `DELETE /projects/:projectSlug/tasks/:number/contract/approve` |
| `approved` → `stale` | Dữ liệu `contract` bị thay đổi ngoài app làm lệch `contract_approved_sha256` | Tác động ngoài app / DB trực tiếp | — | — |
| `stale` → `approved` | Duyệt lại bản hợp đồng hiện tại | `org_admin` hoặc `maintainer` | Permission `task:write` + `requireOrgWideWriteScope` (`hasOrgWideAccess(roles, "write")`) | `POST /projects/:projectSlug/tasks/:number/contract/approve` |
| `stale` → `pending` | Sửa lại hợp đồng hoặc gọi huỷ duyệt | Tương ứng quyền `PUT .../contract` hoặc `DELETE .../contract/approve` | Tương ứng endpoint | `PUT .../contract` hoặc `DELETE .../contract/approve` |

---

## 3. Phân quyền: Ai được xem / soạn / duyệt / huỷ duyệt

Nguồn kiểm tra phía API: [`apps/api/src/tasks/task-contract.controller.ts`](../../apps/api/src/tasks/task-contract.controller.ts), [`apps/api/src/tasks/project-contracts.controller.ts`](../../apps/api/src/tasks/project-contracts.controller.ts) và [`apps/api/src/rbac/project-scope.ts`](../../apps/api/src/rbac/project-scope.ts). Nguồn kiểm tra hiển thị UI: [`apps/web/app/projects/[slug]/contracts/page.tsx`](../../apps/web/app/projects/[slug]/contracts/page.tsx).

| Hành động | Permission & Scope phía API | Role được phép | Ghi chú |
|---|---|---|---|
| **Xem** danh sách hợp đồng project (`GET /projects/:projectSlug/contracts`) | `@RequirePermission("task:read")` + `verifyProjectScope(..., "read")` | `org_admin`, `maintainer`, `viewer`, hoặc `project_member` được gán project (`read`/`write`) | Hỗ trợ lọc `status=pending\|approved\|stale\|missing\|all`, phân trang `cursor`/`limit`. |
| **Xem** hợp đồng & prompt của task (`GET .../contract`, `GET .../contract/prompt`) | `@RequirePermission("task:read")` + `verifyProjectScope(..., "read")` | `org_admin`, `maintainer`, `viewer`, hoặc `project_member` được gán project (`read`/`write`) | Trả về `contract`, `effectiveForbiddenPaths`, `approval`, `githubIssue`, `githubIssuesEnabled`. |
| **Soạn / Sửa** hợp đồng (`PUT .../contract`) | `@RequirePermission("task:write")` + `verifyProjectScope(..., "write")` | `org_admin`, `maintainer`, hoặc `project_member` được gán quyền `write` trên project | Chặn khi task ở trạng thái `DONE` hoặc `CANCELLED` (`409 task_closed`). Kiểm tra đường dẫn cấm (`422 path_forbidden`). |
| **Duyệt** hợp đồng (`POST .../contract/approve`) | `@RequirePermission("task:write")` + `requireOrgWideWriteScope` | Chỉ `org_admin` hoặc `maintainer` (`hasOrgWideAccess(roles, "write")`) | `project_member` (kể cả có gán `write` trên project) bị từ chối với `403 Forbidden`. Trên UI trang `/projects/:slug/contracts`, biến `canApprove` còn kiểm tra `project.archivedAt === null`. |
| **Huỷ duyệt** hợp đồng (`DELETE .../contract/approve`) | `@RequirePermission("task:write")` + `requireOrgWideWriteScope` | Chỉ `org_admin` hoặc `maintainer` | Nếu `contract_approved_at` đã là `NULL` thì không lỗi, trả về trạng thái hiện tại. |

---

## 4. Chống duyệt nhầm phiên bản (`expectedSha256` → `409 contract_changed`)

Trong [`packages/contracts/src/project-contracts.ts`](../../packages/contracts/src/project-contracts.ts), `ApproveTaskContractRequestSchema` cho phép truyền `expectedSha256` (chuỗi SHA-256 hex 64 ký tự viết thường, tuỳ chọn).

Khi gọi `POST /projects/:projectSlug/tasks/:number/contract/approve` trong [`apps/api/src/tasks/task-contract.controller.ts`](../../apps/api/src/tasks/task-contract.controller.ts):
1. API khoá dòng task trong transaction (`FOR UPDATE OF t`) và parse `task.contract` bằng `TaskContractSchema`. Nếu chưa có hợp đồng hợp lệ → trả **`409 contract_missing`**.
2. Tính `sha256 = canonicalContractSha256(parsed.data)`.
3. Nếu client có gửi `expectedSha256` và `expectedSha256 !== sha256` → rollback và trả **`409 contract_changed`** (hợp đồng đã bị sửa sau khi người duyệt tải dữ liệu).
4. Nếu hợp đồng đã được duyệt đúng `sha256` hiện tại → commit và trả về kết quả hiện có (idempotent).
5. Ngược lại → cập nhật `contract_approved_at = now()`, `contract_approved_by`, `contract_approved_sha256 = sha256`, ghi audit `task.contract_approved`.

Trên UI danh sách hợp đồng ([`apps/web/app/projects/[slug]/contracts/contracts-view.tsx`](../../apps/web/app/projects/[slug]/contracts/contracts-view.tsx)), nút **Duyệt** gửi kèm `expectedSha256: item.contractSha256` để tránh duyệt nhầm bản cũ.

---

## 5. Giao việc (Dispatch) cho worker `remote_coding` vs `mock`

### Phía Server
- **Worker `remote_coding`:** Bắt buộc hợp đồng phải ở trạng thái `approved` (có `contract_approved_sha256` khớp với `canonicalContractSha256` của `contract` hiện tại):
  - Trong [`apps/api/src/runs/coding-runner.ts`](../../apps/api/src/runs/coding-runner.ts), hàm `approvedContract(ctx)` kiểm tra `TaskContractSchema.safeParse(ctx.contract)`, `ctx.contractApprovedSha256 !== null`, và `canonicalContractSha256(parsed.data) === ctx.contractApprovedSha256`; nếu không đạt sẽ ném `CodingRunFailure("contract_not_approved")`.
  - Trong [`apps/api/src/runs/worker-run.service.ts`](../../apps/api/src/runs/worker-run.service.ts), phương thức `contract(ctx)` gọi `approvedContract(ctx)` trước khi cấp `proposePatch` và `pullRequest`; nếu thất bại sẽ trả HTTP **`422 contract_not_approved`**.
  - Trong [`apps/api/src/runs/worker-api.controller.ts`](../../apps/api/src/runs/worker-api.controller.ts), endpoint `claim` chỉ trả `contract` khác `null` khi hợp đồng đã được duyệt và khớp SHA-256.
- **Worker `mock`:** Không yêu cầu hợp đồng. Luồng dispatch trong [`apps/api/src/runs/run-dispatch.service.ts`](../../apps/api/src/runs/run-dispatch.service.ts) không kiểm tra trạng thái hợp đồng khi tạo run.

### Phía UI
Trong [`apps/web/app/projects/[slug]/tasks/dispatch-form.tsx`](../../apps/web/app/projects/[slug]/tasks/dispatch-form.tsx), hàm thuần `getDispatchGuardState` khoá nút giao việc khi:
- Không có worker khả dụng, hoặc task không ở trạng thái `TODO` / `IN_PROGRESS`.
- Worker được chọn có `type === "remote_coding"` và `contractState !== "approved"`, kèm lý do tương ứng:
  - `missing`: `"Cần hợp đồng trước"`
  - `pending`: `"Hợp đồng chưa được duyệt"`
  - `stale`: `"Hợp đồng đã sửa sau khi duyệt, cần duyệt lại"`
- Nếu worker được chọn là `mock`, `getDispatchGuardState` không khoá theo trạng thái hợp đồng.

---

## 6. Tạo GitHub issue từ hợp đồng

Endpoint `POST /projects/:projectSlug/tasks/:number/github-issue` trong [`apps/api/src/tasks/task-contract.controller.ts`](../../apps/api/src/tasks/task-contract.controller.ts) yêu cầu:
1. Quyền `task:write` và `requireOrgWideWriteScope` (`org_admin` hoặc `maintainer`).
2. Dịch vụ tạo issue đang bật (`githubIssueService.isEnabled()`, nếu tắt trả `404`).
3. `repoId` thuộc danh sách repo đang gắn với project (`project_repositories` join `github_repositories` với `removed_at IS NULL`, nếu không có trả `404`).
4. Nếu task đã gắn GitHub issue trước đó (`toGithubIssueDto(task) !== null`) → trả về issue hiện có với HTTP `200` (idempotent).
5. Hợp đồng phải parse hợp lệ theo `TaskContractSchema` **và** đang được duyệt với `sha256` khớp bản hiện tại (`task.contract_approved_at !== null`, `task.contract_approved_sha256 !== null`, `task.contract_approved_sha256 === canonicalContractSha256(parsedContract.data)`). Nếu không đạt → trả **`409 contract_not_approved`**.
6. Render nội dung bằng `renderIssueFromContract`, gọi GitHub API tạo issue, lưu thông tin issue vào bảng `tasks` và ghi audit `github.issue_created` (hoặc `github.issue_create_failed` kèm HTTP `502` nếu gọi GitHub lỗi).

---

## 7. Trải nghiệm người dùng (UX)

1. **Tab Hợp đồng của project** ([`apps/web/app/projects/[slug]/project-tabs.tsx`](../../apps/web/app/projects/[slug]/project-tabs.tsx), [`apps/web/app/projects/[slug]/contracts/page.tsx`](../../apps/web/app/projects/[slug]/contracts/page.tsx)):
   - Hiển thị tab **Hợp đồng** (`/projects/:slug/contracts`) cho người dùng có quyền đọc task (`canReadTasks`).
   - Cho phép lọc theo trạng thái (`Chờ duyệt`, `Đã đổi sau khi duyệt`, `Đã duyệt`, `Chưa có hợp đồng`, `Tất cả`) kèm bộ đếm từng trạng thái, xem tóm tắt mục tiêu/tiêu chí/allowedPaths/testCommands và duyệt trực tiếp nếu có `canApprove`.
2. **Bước 1. Hợp đồng trên trang chi tiết task** ([`apps/web/app/projects/[slug]/tasks/[number]/task-detail.tsx`](../../apps/web/app/projects/[slug]/tasks/[number]/task-detail.tsx)):
   - Trong khối **"Giao việc cho agent"**, bước **"1. Hợp đồng"** hiển thị badge trạng thái (`Chưa có`, `Chờ duyệt`, `Đã sửa sau khi duyệt — cần duyệt lại`, `Đã duyệt`), nút **Soạn hợp đồng** / **Sửa hợp đồng**, và nút **Duyệt ở tab Hợp đồng** khi trạng thái là `pending` hoặc `stale`.
3. **Cảnh báo chất lượng hợp đồng (không chặn lưu)** ([`apps/web/lib/contract-warnings.ts`](../../apps/web/lib/contract-warnings.ts)):
   - Hàm `getContractWarnings` đánh giá hợp đồng/bản nháp và hiển thị các cảnh báo gợi ý cải thiện (trong form soạn [`contract-form.tsx`](../../apps/web/app/projects/[slug]/tasks/[number]/contract/contract-form.tsx) và danh sách [`contracts-view.tsx`](../../apps/web/app/projects/[slug]/contracts/contracts-view.tsx)):
     - `empty_allowed_paths`: chưa giới hạn file được phép sửa.
     - `few_acceptance_criteria`: ít hơn 3 tiêu chí nghiệm thu.
     - `template_placeholder_ac`: có tiêu chí trùng nguyên văn câu mẫu chung từ `TASK_TEMPLATES`.
     - `empty_test_commands`: chưa có lệnh test để agent tự chạy xác minh.
     - `personal_data_missing_ac`: mục tiêu có từ khoá liên quan dữ liệu cá nhân (`ip`, `geoip`, `vị trí`, `email`, `số điện thoại`, `cccd`, `visitor`, `tracking`) nhưng thiếu tiêu chí về lưu trữ/thời hạn/quyền truy cập.
4. **Thông báo "lưu sẽ huỷ duyệt" (UXR-22)** ([`apps/web/app/projects/[slug]/tasks/[number]/contract/contract-form.tsx`](../../apps/web/app/projects/[slug]/tasks/[number]/contract/contract-form.tsx)):
   - Khi sửa một hợp đồng đang ở trạng thái đã duyệt (`isApproved`), form hiển thị banner cảnh báo: *"Hợp đồng này đã được duyệt. Lưu thay đổi sẽ huỷ duyệt — cần duyệt lại trước khi giao việc cho agent coding."*
   - Khi người dùng bấm **Lưu hợp đồng**, giao diện mở hộp thoại xác nhận (`ContractReapprovalConfirmDialog`) trước khi gửi `PUT .../contract`.
