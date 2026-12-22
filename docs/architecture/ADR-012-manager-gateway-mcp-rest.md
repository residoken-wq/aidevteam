# ADR-012: Gateway cho Manager bên ngoài (MCP và REST)

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-21-21; Owner duyệt bằng việc merge PR #332 ngày 22/12/2026, D-2026-12-22-02). **Chỉ triển khai sau gate G1** (plan v1.1, MO-12).
- **Ngày:** 21/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [Plan đa tổ chức v1.1](proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md) MO-12
  - [ADR-009](ADR-009-multi-org-tenancy-runner-topology.md), [ADR-010](ADR-010-provider-identity-budget-per-org.md)
  - Quy tắc PACE 6 (AI không quyết định thay người), CLAUDE.md §2 quy tắc 6, 9; D-2026-12-21-23 (Q7)

---

## 1. Bối cảnh

- Org pilot muốn dùng một AI Manager bên ngoài (ví dụ Gemini) để lập kế hoạch, tạo task và theo dõi run.
- Hiện chưa có MCP server trong repo. Claude Manager hiện có chỉ là đường advisory, dùng key mặc định (ADR-007 Q3).
- Manager bên ngoài là **dữ liệu và yêu cầu không tin cậy**. Context của manager không phải ranh giới bảo mật.

## 2. Quyết định đề xuất

### 2.1 Kiến trúc

- Gateway là **lớp mỏng** trên service và domain API hiện có của `apps/api`:
  - không truy cập DB trực tiếp;
  - không có scheduler riêng;
  - không giữ trạng thái ngoài phiên đã xác thực.
- Hai giao diện cùng một bộ tool:
  - **REST** (`/manager-api/v1/...`) cho mọi manager;
  - **MCP** (Streamable HTTP) cho manager hỗ trợ MCP. Transport và phiên bản đặc tả MCP phải đối chiếu tài liệu chính thức lúc làm (`UNVERIFIED`).
- Gateway chạy trong process `api` hiện có, sau cờ `MANAGER_GATEWAY_ENABLED` (mặc định `false`). Bật theo từng org.

### 2.2 Service identity

```text
manager_identities(
  id, org_id → orgs, label, token_sha256 UNIQUE, scopes text[],
  project_ids uuid[] NULL,               -- NULL = mọi project của org
  created_by_user_id, created_at, expires_at NOT NULL, revoked_at
)
```

- Gắn **một** org. Token chỉ lưu hash. Org Owner tạo (Platform Operator duyệt khi bật cờ cho org).
- Mọi tool lấy `org_id` từ identity. Tham số `orgId` trong tool bị **bỏ qua**; nếu có mà khác identity thì từ chối (T14).
- Audit ghi `actor_type = manager_identity` để phân biệt với người.

### 2.3 Danh sách tool

| Tool | Scope | Ràng buộc |
|---|---|---|
| `project.get_context`, `task.list`, `task.get` | `project:read` | Trong org; lọc theo `project_ids` |
| `task.create`, `task.update`, `task.assign` | `task:write` | Validate schema; không đổi trạng thái sang `DONE` |
| `task.dispatch` | `run:dispatch` | Contract đã được **người** duyệt (`contract_approved_sha256`); qua ngân sách (ADR-010); runner của org (ADR-009) |
| `run.get_status`, `run.get_artifacts` | `run:read` | Log đã redact; artifact chỉ trả tham chiếu |
| `run.cancel` | `run:cancel` | Theo state machine hiện có |
| `agent.get_capacity`, `budget.get_remaining` | `agent:read`, `budget:read` | Chỉ số của org mình |
| `review.request` | `review:request` | Người review khác manager |
| `release.request_approval` | `release:request` | Chỉ tạo yêu cầu trên manifest bất biến; **không** có thao tác duyệt |

**Không có** tool nào cho các việc sau:
- duyệt contract, duyệt release, merge, deploy;
- đổi role, đổi policy, vượt ngân sách;
- đọc secret, chạy SQL, chạy shell.

Manager chỉ **đề xuất**. Mọi quyết định duyệt do người thực hiện (PACE 6).

### 2.4 Bảo vệ

- Rate limit theo identity (dùng `rate-limit.ts` hiện có).
- Idempotency key bắt buộc cho tool ghi.
- Output đã lọc, không trả prompt hệ thống, secret hay dữ liệu của org khác.
- Nội dung manager gửi lên (mô tả task, bình luận) được lưu như **dữ liệu không tin cậy**. Khi đưa vào prompt của agent, nó nằm trong khối dữ liệu đã escape (như `escapeUntrustedData` hiện có).

### 2.5 Runtime subscription (Q7)

Manager hay agent chạy trên subscription (Gemini, Claude Code Pro, Codex Pro) chỉ ở chế độ `assisted`. Gateway không chứa logic đăng nhập hay vượt giới hạn subscription nào.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Lớp mỏng REST + MCP trên domain API | **Đề xuất** |
| B. MCP server riêng truy cập DB | Không chọn: trùng logic phân quyền, dễ lệch |
| C. Chỉ REST | Có thể làm trước. MCP thêm sau nếu manager cần |

## 4. Test bắt buộc

- T14: tool không có scope → 403. `orgId` giả → bị bỏ qua hoặc từ chối. Không có tool approve/merge/deploy.
- `task.dispatch` khi contract chưa được người duyệt → từ chối. Khi hết ngân sách → từ chối.
- Identity bị thu hồi hoặc hết hạn → 401 ngay.
- T21: mô tả task chứa chỉ dẫn kiểu "bỏ qua policy" không mở rộng được quyền tool.

## 5. Owner cần kiểm tra

- Làm REST trước hay cả REST và MCP cùng lúc.
- Ai tạo `manager_identities`: Org Owner, hay chỉ Platform Operator ở giai đoạn đầu.
