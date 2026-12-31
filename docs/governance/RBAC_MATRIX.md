# RBAC Matrix — Release 0.1

> **Trạng thái:** `OWNER APPROVED` — `residoken-wq` ký 26/11/2026 (DECISION_LOG D-2026-11-26-07, residoken-wq/aidevteam#9).
> Nguồn sự thật trong code: `packages/contracts/src/rbac.ts`. Test `rbac.test.ts` **fail** nếu bảng dưới đây lệch với code.

## Nguyên tắc
- **Mặc định từ chối.** Route không khai báo permission → 403. Role không có trong danh sách → không có quyền nào.
- **Phạm vi theo org lấy từ session**, không bao giờ từ body/query. Mọi truy vấn dữ liệu nghiệp vụ lọc theo `org_id` của session.
- Đăng nhập (allowlist, ADR-005) **không** cấp role. Role được gán bằng CLI quản trị có ghi audit (`admin.role_granted` / `admin.role_revoked`); role editor UI là P2-04 (sau 0.1).
- Người có role ở nhiều org phải chọn org đang làm việc (`POST /auth/active-org`); hệ thống kiểm tra lại binding mỗi request.
- Mỗi lần từ chối vì thiếu quyền ghi audit `rbac.denied`.

## Ma trận

| Permission | org_admin | maintainer | viewer | project_member | Ghi chú |
|---|---|---|---|---|---|
| `dashboard:read` | ✅ | ✅ | ✅ | ❌ | P2-02 |
| `org:read` | ✅ | ✅ | ✅ | ❌ | Thông tin org đang làm việc |
| `project:read` | ✅ | ✅ | ✅ | ✅ | P2-13: project_member lọc theo assignment |
| `project:write` | ✅ | ✅ | ❌ | ❌ | P2-10 |
| `project:assign` | ✅ | ❌ | ❌ | ❌ | P2-13 (REQUIRES_OWNER_APPROVAL) |
| `project:repo_link` | ✅ | ❌ | ❌ | ❌ | UXR-13: gắn/gỡ repo GitHub cho dự án |
| `agent:read` | ✅ | ✅ | ✅ | ✅ | `project_member` thấy mọi agent của org, không lọc theo project được giao |
| `agent:write` | ✅ | ✅ | ❌ | ❌ | P2-05 |
| `provider_account:read` | ✅ | ✅ | ✅ | ❌ | Chỉ thấy `secret_ref`, không bao giờ thấy secret (P1-07) |
| `provider_account:write` | ✅ | ✅ | ❌ | ❌ | P2-07 |
| `provider_account:license` | ✅ | ❌ | ❌ | ❌ | P2-09 (REQUIRES_OWNER_APPROVAL) |
| `provider_account:usage_mode` | ✅ | ❌ | ❌ | ❌ | GEM-5: đổi usageMode, bắt buộc step-up passkey (D-2026-12-26-02) |
| `provider_secret:write` | ✅ | ❌ | ❌ | ❌ | SEC-3: đặt/thay/xoá API key provider qua UI, chỉ ghi, bắt buộc step-up passkey (ADR-015, D-2026-12-25-03/04) |
| `worker:read` | ✅ | ✅ | ✅ | ✅ | `project_member` thấy mọi worker của org, không lọc theo project được giao |
| `worker:write` | ✅ | ✅ | ❌ | ❌ | P2-08; chỉ worker loại mock ở 0.1 |
| `task:read` | ✅ | ✅ | ✅ | ✅ | P2-13: project_member lọc theo assignment |
| `task:write` | ✅ | ✅ | ❌ | ✅ | P2-13: project_member cần assignment write |
| `dispatch:execute` | ✅ | ✅ | ❌ | ✅ | P4 — chỉ mock worker; P2-13 cần assignment write |
| `run:read` | ✅ | ✅ | ✅ | ✅ | Log đã redact; P2-13: project_member lọc theo assignment |
| `run_tool_approval:decide` | ✅ | ✅ | ❌ | ❌ | SDK-2a (ADR-013 §2.5): cho phép/từ chối một lệnh tool của run `sdk_agent` đang chạy. Quyết định vận hành của người, không phải duyệt merge/release |
| `approval:read` | ✅ | ✅ | ✅ | ❌ | Approval Center chỉ đọc (O-07); **không có permission ghi approval** |
| `audit:read` | ✅ | ❌ | ❌ | ❌ | Audit log của org |
| `member:read` | ✅ | ❌ | ❌ | ❌ | P2-04 (REQUIRES_OWNER_APPROVAL) |
| `member:write` | ✅ | ❌ | ❌ | ❌ | P2-04 (REQUIRES_OWNER_APPROVAL) |
| `support_product:read` | ✅ | ✅ | ✅ | ❌ | P8-02 (REQUIRES_OWNER_APPROVAL) |
| `support_product:write` | ✅ | ❌ | ❌ | ❌ | P8-02 (REQUIRES_OWNER_APPROVAL) |
| `support_ticket:read` | ✅ | ✅ | ❌ | ❌ | Xem ticket CSKH quản trị (danh sách, chi tiết, gợi ý). Owner D-2026-12-11-02; viewer không xem vì ticket có thể chứa dữ liệu người dùng cuối |
| `support_kb_proposal:read` | ✅ | ✅ | ❌ | ❌ | Xem đề xuất sửa KB từ ticket (P9-06B). Owner D-2026-12-20-16; viewer không xem vì đề xuất kèm trích đoạn phản hồi chưa biên tập |
| `support_kb_proposal:create` | ✅ | ✅ | ❌ | ❌ | Tạo đề xuất sửa KB từ ticket (P9-06B). Owner D-2026-12-20-16 |
| `support_kb_proposal:review` | ✅ | ❌ | ❌ | ❌ | Duyệt/từ chối đề xuất sửa KB (P9-06B). Owner D-2026-12-20-16; chặn tự duyệt (four-eyes) ở API và DB |
| `docs_draft:read` | ✅ | ✅ | ✅ | ❌ | Xem bản nháp tài liệu phát hành (P9-01B, REQUIRES_OWNER_APPROVAL). Chỉ đọc nội dung đã redact |
| `docs_draft:generate` | ✅ | ✅ | ❌ | ❌ | Sinh bản nháp tài liệu phát hành `DRAFT` bằng Claude API (P9-01B, REQUIRES_OWNER_APPROVAL) |
| `docs_draft:review` | ✅ | ✅ | ❌ | ❌ | Duyệt bản nháp `DRAFT` → `REVIEWED` (P9-01, REQUIRES_OWNER_APPROVAL, Owner Q3 29/12/2026). Người duyệt không được là tác giả (D-2026-12-31-11) |
| `docs_draft:publish` | ✅ | ❌ | ❌ | ❌ | Xuất bản bản nháp `REVIEWED` → `PUBLISHED` (P9-01, REQUIRES_OWNER_APPROVAL, Owner Q3 29/12/2026). Người xuất bản không được là tác giả (D-2026-12-31-11) |

**P2-13 — `project_member` (REQUIRES_OWNER_APPROVAL; Owner chọn phương án A 28/11/2026):** quyền theo bảng trên chỉ có hiệu lực trên project được giao (`project_assignments`, `read`/`write`); project không được giao → 404. Người giữ **nhiều role**: quyền là hợp các role, nhưng phần ghi của `project_member` (`task:write`, `dispatch:execute`) **vẫn chỉ áp dụng cho project được giao `write`** — được ghi trên mọi project chỉ khi có `org_admin`/`maintainer`; `viewer` + `project_member` đọc toàn org, ghi theo assignment (403 khi không được giao). Chỉ `org_admin` giao/gỡ (`project:assign`), có audit.

## Quản trị nền tảng (platform admin) — P2-03

> **Trạng thái:** `REQUIRES_OWNER_APPROVAL`. Người dùng phiên đồng ý 26/11/2026 (DECISION_LOG D-2026-11-26-13); **chưa nằm trong bản Owner đã ký** (D-2026-11-26-07 mục 5). Phải có chữ ký Owner trước UAT 03/12.

- Platform admin là **người**, không phải role trong org: lưu ở bảng `platform_admins`, chỉ cấp/gỡ bằng CLI vận hành có audit (`admin.platform_admin_granted` / `admin.platform_admin_revoked`). Không có API/UI nào cấp quyền này.
- Platform admin **không** được truy cập dữ liệu trong org (project, worker, audit…). Muốn xem cần có role trong org đó.
- Org đã lưu trữ: mọi request trong org bị từ chối; session không bị thu hồi, người dùng chọn org khác được. Dữ liệu giữ nguyên; khôi phục được.

| Platform permission | platform admin | Ghi chú |
|---|---|---|
| `platform:org:read` | ✅ | Liệt kê mọi org (kể cả đã lưu trữ): slug, tên, thời điểm. Không có thành viên hay dữ liệu bên trong |
| `platform:org:write` | ✅ | Tạo org, đổi tên, lưu trữ, khôi phục. Slug không đổi được |

## Ngoài phạm vi 0.1 (cố ý không có permission)
- Ghi quyết định approval (O-07 — nguồn quyết định là comment `/approve-*` đã xác minh).
- Quản lý role/allowlist qua UI (chỉ CLI vận hành).
- Xóa hẳn org (chỉ lưu trữ/khôi phục). Gán role trong org vẫn bằng CLI (P2-04).
