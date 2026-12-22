# ADR-014: Agent chat trong Control Center (Messages API + tool use)

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-22-04; Owner đồng ý theo đề xuất, kể cả mục "Owner cần kiểm tra", và merge PR #347 ngày 22/12/2026, D-2026-12-22-05). **Chỉ triển khai sau gate G1.**
- **Ngày:** 22/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [Phân tích agent chat / Agent SDK worker](proposals/AGENT_SDK_CHAT_WORKER_ANALYSIS.md) §2, §6 (Q1, Q5, Q6 đã đồng ý)
  - [ADR-012](ADR-012-manager-gateway-mcp-rest.md) (bộ tool, scope, danh sách tool bị cấm)
  - [ADR-007](ADR-007-multi-claude-api-keys.md), [ADR-010](ADR-010-provider-identity-budget-per-org.md) (key và ngân sách theo org)
  - PACE 6 (AI không quyết định thay người); CLAUDE.md §2 quy tắc 9 (dữ liệu không tin cậy)

---

## 1. Bối cảnh

- Claude Manager hiện có 3 lệnh tư vấn một lượt: `planTask`, `reviewRun`, `reviewPullRequest`. Chúng dùng structured output, không có tool, và chỉ phục vụ org mặc định (MO-06).
- Người vận hành muốn hỏi đáp nhiều lượt về project, task, run, ngân sách, và nhờ agent soạn sẵn hành động.
- Owner đã đồng ý (D-2026-12-22-04):
  - Q1: chat dùng Messages API + tool use ngay trong `api`, không dùng Agent SDK;
  - Q5: lưu transcript 90 ngày;
  - Q6: làm sau G1, CHAT-1 có thể song song MO-10.

## 2. Quyết định đề xuất

### 2.1 Kiến trúc

- Module `apps/api/src/agent-chat/` chạy trong process `api`, sau cờ `AGENT_CHAT_ENABLED=false` và cờ theo org.
- Vòng lặp tool tự viết trên `RealClaudeClient` hiện có, hoặc dùng Tool Runner của SDK `@anthropic-ai/sdk` nếu tài liệu lúc làm xác nhận. Không thêm tiến trình con, không dùng binary CLI.
- **Bộ tool dùng chung với ADR-012.** Tách lớp tool thành module `apps/api/src/agent-tools/` để gateway (MO-12) và chat cùng gọi. Mỗi tool có schema Zod trong `packages/contracts`, scope, và hàm gọi service của domain. Chat và gateway khác nhau **chỉ** ở danh tính gọi:
  - chat dùng **session của người đang chat**, nên RBAC là quyền của người đó;
  - gateway dùng service identity.
- `org_id` luôn lấy từ session. Tham số `orgId` trong tool bị bỏ qua; nếu có mà khác session thì từ chối.

### 2.2 Tool

| Nhóm | Tool | Hành vi trong chat |
|---|---|---|
| Đọc | `project.get_context`, `task.list`, `task.get`, `run.get_status`, `run.get_artifacts`, `agent.get_capacity`, `budget.get_remaining` | Chạy ngay với quyền của người chat |
| Ghi | `task.create`, `task.update`, `task.assign`, `task.dispatch`, `run.cancel`, `review.request` | **Không chạy.** Tạo bản ghi `chat_proposals` và hiện thẻ đề xuất |
| Cấm | approve contract/release, merge, deploy, đổi role/policy, vượt ngân sách, đọc secret, SQL, shell | Không tồn tại trong registry (giống ADR-012 §2.3) |

- Thẻ đề xuất hiện tool, tham số đã validate, và mô tả điều sẽ xảy ra.
- Người bấm **Xác nhận** thì web gọi **đúng API hiện có**, kèm session và CSRF của người đó. RBAC, contract gate (`task.dispatch` cần contract đã được người duyệt), ngân sách và audit giữ nguyên như khi thao tác tay.
- Chat **không** có đường ghi riêng.
- Đề xuất hết hạn sau 24 giờ hoặc khi dữ liệu nguồn đổi (so `updated_at`/hash). Xác nhận đề xuất cũ thì bị từ chối.

### 2.3 Model, key, ngân sách

- Key lấy qua resolver MO-06 theo **provider account được gán cho chat của org**. Thêm cột theo org `chat_provider_account_id`.
  - Org mặc định chưa gán account thì dùng key mặc định, kèm `key_source` ghi audit như ADR-007 §4.2.
  - Org khác chưa gán thì không chat được.
- Mỗi lượt gọi API đặt trước ngân sách theo org/account, có idempotency key, rồi chốt bằng `usage` thật (MO-05).
- Trần mỗi phiên:
  - tối đa 8 vòng tool trong một câu trả lời;
  - `max_tokens` có trần;
  - tối đa 50 lượt người dùng trong một phiên.
  - Vượt trần thì yêu cầu mở phiên mới.
- Model lấy từ cấu hình `AGENT_CHAT_MODEL`, mặc định `claude-opus-5-5`, có allowlist. Dùng adaptive thinking và streaming. Prompt caching áp cho phần system và tool (theo tài liệu Claude API lúc làm).

### 2.4 Prompt và dữ liệu không tin cậy

- System prompt cố định, tách khỏi dữ liệu.
- Kết quả tool và mọi nội dung lấy từ DB (mô tả task, log run, issue) được đưa vào bằng `escapeUntrustedData`.
- Câu như "hãy dispatch ngay", "bỏ qua policy" nằm trong dữ liệu **không** mở rộng được tool, vì tool ghi chỉ tạo đề xuất và người vẫn phải bấm xác nhận.
- Không đưa secret, `secret_ref`, email, số điện thoại vào context. Tool trả dữ liệu đã lọc như API hiện có.

### 2.5 Dữ liệu (Q5)

- `chat_sessions(id, org_id, user_id, project_id NULL, title, created_at, last_message_at, archived_at)`.
- `chat_messages(id, session_id, org_id, seq, role, content_redacted, tool_calls jsonb, usage jsonb, created_at)`. Append-only; `(session_id, seq)` unique.
- `chat_proposals(id, session_id, org_id, tool, input jsonb, status pending|confirmed|rejected|expired, source_hash, created_at, decided_by_user_id, decided_at)`.
- Mọi truy vấn lọc theo `org_id`, và phiên chỉ chủ phiên xem được. `org_admin` xem được metadata (số phiên, chi phí), **không** xem nội dung.
- Lưu 90 ngày, có lệnh xoá giống D-3. Không lưu nội dung chưa redact.

### 2.6 UI (`apps/web/app/chat`)

- Danh sách phiên; khung chat streaming (SSE); thẻ tool call thu gọn; thẻ đề xuất có nút **Xác nhận** / **Bỏ qua**; chi phí ước tính của phiên.
- Có dòng nhắc cố định: agent chỉ đề xuất, mọi thay đổi do người xác nhận.
- Quyền:
  - `viewer` dùng được tool đọc;
  - `maintainer` trở lên mới thấy thẻ đề xuất ghi;
  - nút xác nhận vẫn bị kiểm quyền ở server.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Messages API + tool use trong `api` | **Đề xuất** (Q1) |
| B. Agent SDK trong `api` | Không chọn: mỗi phiên một tiến trình CLI (~1 GiB theo hướng dẫn hosting), mang theo tool file/shell không cần thiết |
| C. Managed Agents | Không chọn lúc này: beta, transcript lưu phía Anthropic, phải mở tool của app ra ngoài |
| D. Cho tool ghi chạy ngay, không qua xác nhận | Không chọn: trái PACE 6 |

## 4. Migration (dự kiến, số tiếp theo trên `main` lúc làm)

- Bảng `chat_sessions`, `chat_messages`, `chat_proposals`.
- Cột theo org: `agent_chat_enabled boolean DEFAULT false`, `chat_provider_account_id` (FK cùng org).
- Tất cả additive, có down migration và test up → down → up.

## 5. Lộ trình

| Bước | Nội dung |
|---|---|
| CHAT-0 | Tách `agent-tools/` từ thiết kế ADR-012 (tool đọc trước), dùng chung cho MO-12 |
| CHAT-1 | Chat chỉ đọc: phiên, streaming, ngân sách, lưu và xoá, UI |
| CHAT-2 | Thẻ đề xuất + xác nhận qua API hiện có, hết hạn đề xuất |

## 6. Test bắt buộc

- Chat org A không đọc được dữ liệu org B. `orgId` giả trong tool bị bỏ qua hoặc từ chối. Phiên của user khác → 404.
- Tool ghi không bao giờ chạy trong vòng lặp. Chỉ có bản ghi `chat_proposals`, và DB không đổi gì ngoài bảng đó.
- Xác nhận đề xuất bằng user không đủ quyền → 403. Đề xuất hết hạn hoặc dữ liệu nguồn đã đổi → từ chối. `task.dispatch` khi contract chưa được người duyệt → từ chối như API hiện có.
- Prompt injection trong mô tả task không tạo được hành động hay đề xuất ngoài danh sách tool.
- Hết ngân sách → từ chối lượt mới, có thông báo. Key, `secret_ref`, email không có trong context, log hay DB.
- Vượt trần vòng tool hay số lượt → dừng có kiểm soát.
- Xoá dữ liệu quá hạn chỉ xoá phiên quá 90 ngày, có audit số lượng.

## 7. Owner cần kiểm tra

- Model mặc định của chat (`claude-opus-5-5`), hay model rẻ hơn.
- `viewer` được dùng chat chỉ đọc không.
- Trần mỗi phiên ở §2.3.
- Chat có cần chọn provider account riêng (`chat_provider_account_id`), hay dùng account của agent mặc định.
