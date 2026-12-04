# Chính sách tự merge PR rủi ro thấp (D-2026-12-04-05)

> Owner quyết định ngày 04/12/2026, chọn "code rủi ro thấp cũng được". File này là ngoại lệ có giới hạn của CLAUDE.md §2-5 và D-2026-11-27-03. Sửa file này phải qua PR và do Owner merge.

## 1. Điều kiện bắt buộc (phải đạt **tất cả**)
1. Mọi check của PR có trạng thái `pass`. Không check nào `pending`, `fail` hay `cancelled`. `skipped` chỉ chấp nhận được khi workflow cố ý bỏ qua theo `docs/operations/CI.md`, ví dụ `e2e` ở PR chỉ sửa docs.
2. Merge bằng `gh pr merge --match-head-commit <SHA đã kiểm tra>`.
3. Claude đã QA PR: đã đọc diff, đã chạy các lệnh kiểm tra liên quan, có evidence trong mô tả PR.
4. **Không chạm danh sách loại trừ ở mục 2.** Đối chiếu bằng `git diff --name-only origin/main...HEAD`. Kết quả được ghi trong mô tả PR, mục "Tự merge: đủ điều kiện".
5. Không thêm hoặc nâng dependency, không đổi `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`.

## 2. Danh sách loại trừ: luôn chờ Owner
PR chạm **bất kỳ** mục nào dưới đây:

| Nhóm | Đường dẫn hoặc chủ đề |
|---|---|
| Quy tắc, governance | `CLAUDE.md`, `docs/governance/**` (DECISION_LOG, RISKS, RBAC_MATRIX, file này), `policies/**`, `docs/operations/RELEASE_POLICY.md`, `docs/operations/proposals/**` |
| Release, production | `docs/releases/**`, `deploy/**`, mọi thứ liên quan approval, deploy, manifest |
| CI, bảo mật repo | `.github/**`, `.gitleaksignore`, `.gitignore`, `scripts/**` chạy trong CI |
| DB | `packages/db/migrations/**`, `packages/db/src/schema.ts`, `packages/db/src/admin.ts`, seed |
| Xác thực, phân quyền | `apps/api/src/auth/**`, `apps/api/src/rbac/**`, `packages/contracts/src/rbac.ts`, session, cookie, CSRF, security headers |
| Approval | `apps/api/src/approvals/**`, `packages/contracts/src/approval.ts` |
| Tích hợp ngoài, ghi ra ngoài | `apps/api/src/github/**`, `apps/api/src/manager/**`, `apps/api/src/providers/**`, `packages/worker-runtime/**`, mọi code gọi GitHub, Claude hay provider khác |
| Cấu hình, secret | `apps/api/src/config.ts`, `apps/api/src/worker-config.ts`, `.env.example`, `secret_ref`, redact |
| Máy trạng thái | `packages/contracts/src/task.ts` (`TASK_TRANSITIONS`), `docs/architecture/STATE_MACHINES.md`, trạng thái run, release |
| Chi phí | mọi thay đổi làm tăng chi phí (Claude API, Actions, hạ tầng) |

Có nghi ngờ thì xếp PR vào nhóm **chờ Owner**.

## 3. Ví dụ PR được tự merge
- Chỉ sửa backlog (`docs/backlog/**`), báo cáo (`docs/reports/**`), tài liệu UX hay hướng dẫn không thuộc mục 2.
- Chỉ thêm hoặc sửa test, không đổi mã chạy, và không nới assert.
- Sửa UI web hiển thị (`apps/web/**`) không đụng đăng nhập, session hay quyền.
- Sửa lỗi nhỏ trong API đọc dữ liệu, không thuộc thư mục ở mục 2, không đổi quyền hay schema.

## 4. Sau khi tự merge
- Theo dõi CI trên `main` cho tới khi xong. Nếu đỏ: báo Owner ngay, mở PR sửa (PR sửa cũng tuân theo file này). **Không** force push.
- Liệt kê mọi PR đã tự merge trong báo cáo kế tiếp gửi Owner.

## 5. Hiệu lực
- Từ khi PR chứa file này được Owner merge, tới khi Owner thu hồi.
- Thu hồi bằng một dòng mới trong DECISION_LOG, hoặc chỉ cần nói trong phiên.
