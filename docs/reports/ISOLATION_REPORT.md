# Báo cáo Hồi quy Cách ly Cross-Org & Cross-Project (P10-02A)

- **Branch:** `ai/P10-02A-isolation-regression`
- **Phạm vi:** Bề mặt API hiện có trên `main` theo danh sách `API_OPERATIONS` trong `@aidevteam/contracts` (Master Plan P10-02 Phần A; Phần B đầy đủ phụ thuộc P8-11/P9-07 chưa làm).
- **File test:**
  - [isolation-regression.test.ts](../../apps/api/test/integration/isolation-regression.test.ts)
  - [isolation-cases.ts](../../apps/api/test/isolation-cases.ts)

---

## 1. Tóm tắt số liệu kiểm chứng

| Hạng mục | Số lượng | Kết quả |
|---|---|---|
| Tổng số operation trong `API_OPERATIONS` | **123** | Đã đối chiếu 100% qua meta-test |
| Operation miễn trừ (`EXEMPT_OPERATIONS`) | **18** | Có lý do rõ ràng; `auth`/`platform` được kiểm bổ sung |
| Ca cross-org `direct_param` (path params là id/slug thật của Org B) | **76** | 76/76 PASS (`404`, không lộ marker Org B) |
| Ca cross-org `list_no_leak` (GET list/search/export/dashboard/analytics) | **23** | 23/23 PASS (`200`, không chứa dữ liệu Org B) |
| Ca cross-org `session_write` (POST/DELETE cấp org) | **6** | 6/6 PASS (ghi đúng Org A hoặc từ chối ref Org B) |
| Ca bổ sung cross-org (export CSV/project filter, calendar filter, `/auth/me`, `/auth/active-org`, `/platform/orgs`, ref chéo agent/worker) | **4** | 4/4 PASS |
| Kiểm tra bất biến DB Org B (28 bảng `org_id` + `updated_at`) | **1** | 1/1 PASS (0 dòng đổi, `max(updated_at)` giữ nguyên) |
| Ca cross-project cho `project_member` (`pm_a` vs project X chưa được gán) | **59** + **2** | 61/61 PASS (`404`/`403` cho routes project X; list chỉ chứa project được gán) |
| Meta-test bao phủ `API_OPERATIONS` & project-scoped routes | **2** | 2/2 PASS |
| **Tổng số test trong `isolation-regression.test.ts`** | **172** | **172/172 PASS** |

> Kiểm chứng số liệu: chạy `vitest run test/integration/isolation --no-file-parallelism` trên PostgreSQL test thật (`127.0.0.1:55432`).

---

## 2. Danh sách miễn trừ (`EXEMPT_OPERATIONS` — 18 operations)

| Nhóm | Số lượng | Các route | Lý do miễn trừ |
|---|---:|---|---|
| `health` | 2 | `GET /health/live`, `GET /health/ready` | Probe hệ thống công khai, không truy cập dữ liệu tenant. |
| `auth` | 5 | `GET /auth/github/login`, `GET /auth/github/callback`, `GET /auth/me`, `POST /auth/active-org`, `POST /auth/logout` | Luồng xác thực/phiên của chính người dùng. Đã kiểm bổ sung: `GET /auth/me` của `admin_a` không chứa Org B và `POST /auth/active-org` sang `org-test-b` bị chặn `403`. |
| `webhook` | 1 | `POST /webhooks/github` | Receiver công khai xác minh chữ ký HMAC `X-Hub-Signature-256`, không dùng session người dùng hay tham số org. |
| `public_embed` | 4 | `GET /support/embed/frame-policy`, `POST /support/embed/handshake`, `POST /support/embed/messages`, `GET /support/embed/messages` | Gateway widget công khai dùng `publishable_key_id` + HMAC / token hội thoại ngắn hạn, không dùng session nội bộ. |
| `platform` | 6 | `GET /platform/orgs`, `GET /platform/orgs/{slug}`, `POST /platform/orgs`, `PATCH /platform/orgs/{slug}`, `POST /platform/orgs/{slug}/archive`, `POST /platform/orgs/{slug}/restore` | Chỉ dành cho `platform_admin` vận hành org. Đã kiểm bổ sung: `admin_a` (`org_admin`) bị từ chối `403` trên `/platform/orgs` và `/platform/orgs/{orgB.slug}`. |

---

## 3. Quy ước mã trạng thái ghi nhận

1. **Cross-org (`admin_a` gọi route có tham số của Org B):**
   - Toàn bộ **76/76** route `direct_param` trả về **`404`** (ẩn sự tồn tại của tài nguyên Org B).
   - Payload hợp lệ (body + query qua bước Zod validation) được truyền cho mọi `POST`/`PATCH`/`PUT`/`DELETE` để bảo đảm request thực sự đi tới tầng truy vấn `org_id` thay vì bị chặn sớm ở `422`.
2. **Cross-project (`pm_a` có vai trò `project_member`, được gán `write` ở `proj-a-assigned`, không được gán ở `proj-a-unassigned`):**
   - **42/42** route project-scoped mà `project_member` có permission ở RBAC guard (`project:read`, `task:read`, `task:write`, `dispatch:execute`, `run:read`) đều trả **`404`** cho `proj-a-unassigned` (kể cả `contract/approve`, `github-issue`, `reviews`, `reviews/{reviewId}/publish` vì `verifyProjectScope` chạy trước `hasOrgWideAccess`).
   - **17/17** route project-scoped mà `project_member` không có permission ở RBAC guard (`project:write` cho edit/archive project/epic/milestone/sprint, `project:assign` cho `members`, `support_product:read`/`write`) trả **`403`** tại `RbacGuard`.
   - `GET /projects`, `GET /stats/projects`, `GET /tasks/search`, `GET /runs` chỉ trả dữ liệu của `proj-a-assigned` và trả rỗng khi lọc theo `proj-a-unassigned`.

---

## 4. Lỗi phát hiện & kiểm tra ngược (Mutation / Meta-test)

- **Lỗi rò rỉ phát hiện:** **Không phát hiện** lỗi rò rỉ dữ liệu cross-org hay cross-project mới trên bề mặt API hiện có của `main` (172/172 ca đều PASS).
- **Kiểm tra meta-test (AC-2):** Tạm bỏ `GET /projects/{slug}/epics` khỏi `CROSS_ORG_CASES` → meta-test FAIL đúng như mong đợi (`Missing cross-org cases for API_OPERATIONS: GET /projects/{slug}/epics`), đã khôi phục.
- **Kiểm tra ngược bỏ điều kiện `org_id` (AC-3, đã khôi phục bằng `git checkout`):**
  1. `apps/api/src/rbac/project-scope.ts` (`verifyProjectScope`, phục vụ planning `epics`/milestones/sprints/tasks/github): bỏ `org_id = $1` khi tìm `projectSlug` → `GET /projects/proj-b-iso/epics` trả `200` thay vì `404` → test FAIL.
  2. `apps/api/src/support/support-products.controller.ts` (`listProducts`): bỏ `sp.org_id = $1` → `GET /support/products` rò rỉ marker `"proj-b-iso"` → test FAIL.
  3. `apps/api/src/usage-analytics/usage-analytics.service.ts` (`MONTH_FILTER_SQL`): bỏ `org_id = $1` → `GET /usage` rò rỉ model `"claude-orgb_iso-model"` của Org B → test FAIL.

---

## 5. Giới hạn (Limitations)

1. Chỉ kiểm tra bề mặt API hiện có trên `main` (`123` operations). Các route mới của `P8-11` / `P9-07` chưa có trên `main` nên chưa nằm trong lần kiểm tra này (sẽ bổ sung trong `P10-02B`, và meta-test sẽ tự động FAIL nếu thêm operation vào `API_OPERATIONS` mà chưa thêm ca cách ly).
2. `supportGateway.enabled` tắt trong `testConfig()` (nên `/support/embed/*` trả `404`); cách ly của widget gateway khi bật được kiểm riêng trong [support-gateway.test.ts](../../apps/api/test/integration/support-gateway.test.ts).
3. Các tích hợp GitHub outbound (`githubIssues`, `claudePrReview`, `githubChecksPublish`) tắt trong `testConfig()`, nhưng các route tương ứng đều gọi `verifyProjectScope` trước khi kiểm tra cờ bật/tắt nên vẫn được kiểm chứng đầy đủ về cách ly cross-org/cross-project (`404`).
4. E2E trình duyệt (`tests/e2e/run-local.sh`) không chạy trên môi trường Windows.

---

## 6. Cập nhật 08/12/2026 sau khi merge P8-04A (#163)

Meta-test đã chặn CI `main` đúng như thiết kế: #163 thêm 4 operation chưa có ca cách ly. Bổ sung:

| Operation | Loại | Mong đợi |
|---|---|---|
| `GET /support/products/{id}/tickets` | `direct_param` (id product thật của Org B) | `404` |
| `GET /support/products/{id}/tickets/{ticketId}` | `direct_param` (id product thật của Org B; `ticketId` là UUID cố định vì gateway tắt trong `testConfig()`) | `404` |
| `POST /support/embed/tickets` | miễn trừ `public_embed` | xác thực bằng token hội thoại ngắn hạn |
| `GET /support/embed/tickets` | miễn trừ `public_embed` | lọc theo `tenant_hash` + `end_user_ref` |

Số đếm mới: 127 operation, 20 miễn trừ, 78 `direct_param`; `isolation-regression.test.ts` 174/174 pass (máy 1, DB mới). Cách ly của luồng ticket qua widget được kiểm ở `support-tickets` test của P8-04A.

## Owner cần kiểm tra

- Xác nhận danh sách **18 operation miễn trừ** ở mục 2 (`health`, `auth`, `webhook`, `public_embed`, `platform`) là đúng chủ đích thiết kế bảo mật trước khi đóng P10-02A.
- Sau khi `P8-11` và `P9-07` được merge vào `main`, tiếp tục mở task `P10-02B` để bổ sung dữ liệu fixture và ca test cho các route mới (meta-test hiện tại sẽ nhắc tự động nếu quên).
