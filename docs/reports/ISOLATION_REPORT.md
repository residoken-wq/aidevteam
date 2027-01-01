# Báo cáo Hồi quy Cách ly Cross-Org & Cross-Project (P10-02A)

- **Branch hiện tại (cập nhật số liệu):** `ai/P10-01C-abuse-new-endpoints` (khởi tạo từ `ai/P10-02A-isolation-regression`)
- **Phạm vi:** Toàn bộ bề mặt API ở `HEAD` theo `docs/api/openapi.json` và `API_OPERATIONS` trong `@aidevteam/contracts` (**194** operations).
- **File test:**
  - [isolation-regression.test.ts](../../apps/api/test/integration/isolation-regression.test.ts)
  - [isolation-cases.ts](../../apps/api/test/isolation-cases.ts)
  - [multi-org-regression-2.test.ts](../../apps/api/test/integration/multi-org-regression-2.test.ts)
  - [tenant-isolation.test.ts](../../apps/api/test/integration/tenant-isolation.test.ts)

---

## 1. Tóm tắt số liệu kiểm chứng (đo ở `HEAD`)

| Hạng mục | Số lượng | Kết quả |
|---|---:|---|
| Tổng số operation trong `docs/api/openapi.json` & `API_OPERATIONS` | **194** | Đã đối chiếu 100% qua meta-test (`194 = 39 + 123 + 26 + 6`) |
| Operation miễn trừ (`EXEMPT_OPERATIONS`) | **39** | Có lý do rõ ràng; `auth`/`platform` được kiểm bổ sung |
| Ca cross-org `direct_param` (path params là id/slug thật của Org B) | **123** | 123/123 PASS (`404`, không lộ marker Org B) |
| Ca cross-org `list_no_leak` (GET list/search/export/dashboard/analytics) | **26** | 26/26 PASS (`200`, không chứa dữ liệu Org B) |
| Ca cross-org `session_write` (POST/DELETE cấp org) | **6** | 6/6 PASS (ghi đúng Org A hoặc từ chối ref Org B) |
| Ca bổ sung cross-org (export CSV/project filter, calendar filter, `/auth/me`, `/auth/active-org`, `/platform/orgs`, ref chéo agent/worker) | **3** | 3/3 PASS |
| Kiểm tra bất biến DB Org B (**61** bảng `org_id` + `updated_at`) | **1** | 1/1 PASS (0 dòng đổi, `max(updated_at)` giữ nguyên) |
| Ca cross-project cho `project_member` (`pm_a` vs project X chưa được gán) | **78** (`43` `404` + `35` `403`) + **2** | 80/80 PASS (`404`/`403` cho routes project X; list chỉ chứa project được gán) |
| Meta-test bao phủ `API_OPERATIONS`, `PROJECT_SCOPED_CASES` & `ORG_SCOPED_TABLES` | **3** | 3/3 PASS |
| Ca kiểm tra giá trị tổng hợp cross-org (`MO-04`, `MO-07`) | **5** | 5/5 PASS (`MO-07` đã sửa; `live_instance_count` của `/agents/monitor` sửa ở `MO-04F`, #537) |
| **Tổng số test trong `isolation-regression.test.ts`** | **247** | **247/247 PASS** |

> Kiểm chứng số liệu: chạy `vitest run test/integration/isolation-regression.test.ts --no-file-parallelism` trên PostgreSQL test thật (`127.0.0.1:55432`). Các suite bổ sung: `multi-org-regression-2.test.ts` (**9** test), `tenant-isolation.test.ts` (**6** test).

### Lệnh đếm đo ở `HEAD`

```powershell
node -e 'const fs=require("fs"); const doc=JSON.parse(fs.readFileSync("docs/api/openapi.json","utf8")); let ops=0; for (const m of Object.values(doc.paths||{})) for (const k of Object.keys(m)) if (["get","post","put","patch","delete"].includes(k.toLowerCase())) ops++; const iso=fs.readFileSync("apps/api/test/isolation-cases.ts","utf8"); const ex=iso.slice(iso.indexOf("EXEMPT_OPERATIONS"),iso.indexOf("export const CROSS_ORG_CASES")); const cr=iso.slice(iso.indexOf("export const CROSS_ORG_CASES"),iso.indexOf("export const PROJECT_SCOPED_CASES")); const pr=iso.slice(iso.indexOf("export const PROJECT_SCOPED_CASES")); const cnt=(s,r)=>(s.match(r)||[]).length; console.log({openapiOps:ops, exempt:cnt(ex,/category:\s*"/g), direct_param:cnt(cr,/mode:\s*"direct_param"/g), list_no_leak:cnt(cr,/mode:\s*"list_no_leak"/g), session_write:cnt(cr,/mode:\s*"session_write"/g), project_scoped:cnt(pr,/expectedStatus:\s*\d+/g)});'
```

---

## 2. Danh sách miễn trừ (`EXEMPT_OPERATIONS` — 39 operations)

| Nhóm | Số lượng | Các route đại diện | Lý do miễn trừ |
|---|---:|---|---|
| `health` | 2 | `GET /health/live`, `GET /health/ready` | Probe hệ thống công khai, không truy cập dữ liệu tenant. |
| `auth` | 11 | `GET /auth/github/login`, `GET /auth/github/callback`, `GET /auth/me`, `POST /auth/active-org`, `POST /auth/logout`, 6 route `/auth/passkeys*` & `/auth/step-up*` | Luồng xác thực/phiên & passkey/step-up của chính người dùng (`user_id` từ session). Đã kiểm bổ sung: `GET /auth/me` của `admin_a` không chứa Org B và `POST /auth/active-org` sang `org-test-b` bị chặn `403`. |
| `webhook` | 1 | `POST /webhooks/github` | Receiver công khai xác minh chữ ký HMAC `X-Hub-Signature-256`, không dùng session người dùng hay tham số org. |
| `worker_api` | 11 | `POST /worker-api/v1/instances*`, `POST /worker-api/v1/runs/{runId}/*`, `GET /worker-api/v1/runs/{runId}/tool-approvals/{approvalId}` | Worker API từ xa (`D6-4a`/`D6-4b`/`SDK-2a`): xác thực bằng bearer token SHA-256 + `lease_owner` + `claim_token`, `org` lấy từ run/credential. |
| `public_embed` | 6 | `GET /support/embed/frame-policy`, `POST /support/embed/handshake`, `POST/GET /support/embed/messages`, `POST/GET /support/embed/tickets` | Gateway widget công khai dùng `publishable_key_id` + HMAC / token hội thoại ngắn hạn, lọc theo `tenant_hash` + `end_user_ref`. |
| `platform` | 8 | `GET/POST/PATCH /platform/orgs*`, `POST /platform/orgs/{slug}/archive\|restore`, `PUT/DELETE /platform/orgs/{orgSlug}/provider-accounts/{id}/secret` | Chỉ dành cho `platform_admin` vận hành org. Đã kiểm bổ sung: `admin_a` (`org_admin`) bị từ chối `403` trên `/platform/orgs`, `/platform/orgs/{orgB.slug}` và `/platform/orgs/{orgB.slug}/provider-accounts/{id}/secret`. |

---

## 3. Quy ước mã trạng thái ghi nhận

1. **Cross-org (`admin_a` gọi route có tham số của Org B):**
   - Toàn bộ **123/123** route `direct_param` trả về **`404`** (ẩn sự tồn tại của tài nguyên Org B).
   - Payload hợp lệ (body + query qua bước Zod validation) được truyền cho mọi `POST`/`PATCH`/`PUT`/`DELETE` để bảo đảm request thực sự đi tới tầng truy vấn `org_id` thay vì bị chặn sớm ở `422`.
2. **Cross-project (`pm_a` có vai trò `project_member`, được gán `write` ở `proj-a-assigned`, không được gán ở `proj-a-unassigned`):**
   - **43/43** route project-scoped mà `project_member` có permission ở RBAC guard (`project:read`, `task:read`, `task:write`, `dispatch:execute`, `run:read`) đều trả **`404`** cho `proj-a-unassigned` (kể cả `contract/approve`, `github-issue`, `reviews`, `reviews/{reviewId}/publish` vì `verifyProjectScope` chạy trước `hasOrgWideAccess`).
   - **35/35** route project-scoped mà `project_member` không có permission ở RBAC guard (`project:write` cho edit/archive project/epic/milestone/sprint, `project:assign` cho `members`, `support_product:read`/`write`, `docs_draft:*`, `run_tool_approval:decide`) trả **`403`** tại `RbacGuard`.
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

1. `supportGateway.enabled` tắt trong `testConfig()` (nên `/support/embed/*` trả `404`); cách ly của widget gateway khi bật được kiểm riêng trong [support-gateway.test.ts](../../apps/api/test/integration/support-gateway.test.ts) và các suite `abuse-support-*`.
2. Các tích hợp GitHub outbound (`githubIssues`, `claudePrReview`, `githubChecksPublish`) tắt trong `testConfig()`, nhưng các route tương ứng đều gọi `verifyProjectScope` trước khi kiểm tra cờ bật/tắt nên vẫn được kiểm chứng đầy đủ về cách ly cross-org/cross-project (`404`).
3. E2E trình duyệt (`tests/e2e/run-local.sh`) không chạy trên môi trường Windows.
4. `/agents/monitor` vẫn đếm worker có `org_id` rỗng cho mọi org: đó là worker dùng chung chạy trong tiến trình.

---

## 6. Lịch sử cập nhật

- **08/12/2026 (sau PR #163 / P8-04A):** Meta-test chặn CI `main` khi thêm 4 operation ticket (`GET /support/products/{id}/tickets`, `GET /support/products/{id}/tickets/{ticketId}`, `POST/GET /support/embed/tickets`); lúc đó số đếm là 127 operation (20 miễn trừ, 78 `direct_param`, 174 test).
- **01/01/2027 (P10-01C ở `HEAD`):** Làm mới số liệu đo trực tiếp ở `HEAD`: **194** operation trong `docs/api/openapi.json` & `API_OPERATIONS` (**39** miễn trừ, **123** `direct_param`, **26** `list_no_leak`, **6** `session_write`), **78** ca `project_member` (**43** `404`, **35** `403`), **61** bảng có `org_id`, tổng **248** ca trong `isolation-regression.test.ts` (**247 PASS, 1 `it.fails` `MO-04`**).
- **01/01/2027 (sau `MO-04F`, #537):** `live_instance_count` đã lọc theo org. Hai ca cũ (ghi nhận lỗi và `it.fails`) gộp thành một ca thật, tổng **247** ca, **247 PASS**.

## Owner cần kiểm tra

- Xác nhận danh sách **39 operation miễn trừ** ở mục 2 (`health`, `auth`, `webhook`, `worker_api`, `public_embed`, `platform`) là đúng chủ đích thiết kế bảo mật.
- Không còn ca `it.fails` nào trong `isolation-regression.test.ts`.
