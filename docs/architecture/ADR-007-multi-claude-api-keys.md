# ADR-007: Dùng nhiều Claude API key theo tài khoản provider

- **Trạng thái:** `PROPOSED`. Chờ Owner quyết định các mục ở §7.
- **Ngày:** 18/12/2026
- **Người soạn:** Claude (AI). Đây là đề xuất, không phải quyết định.
- **Liên quan:** P2-07 (tài khoản provider), P4-09 (ngân sách Claude Manager), D-6 ([REAL_AGENT_RUN.md](REAL_AGENT_RUN.md)), D-2026-11-30-13 (giấy phép `org_api_key`), O-10, `CLAUDE.md §9`

---

## 1. Hiện trạng (đối chiếu code ngày 18/12/2026)

| Điểm | Hiện trạng | Nguồn |
|---|---|---|
| Số key | **Một** key `ANTHROPIC_API_KEY` trong `app.env` của Control Center (container `api` và `worker`) | `apps/api/src/config.ts`, `worker-config.ts` |
| Ai dùng key | Claude Manager (lập kế hoạch, review), review PR, đề xuất patch D-6 (`ClaudeCodingAdapter.proposePatch`) | `manager/claude-manager.ts`, `github/pr-review/pr-review.service.ts`, `providers/claude-coding-adapter.ts` |
| Ngân sách | Một mức chung cho cả org: `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` (mặc định 100). Ghi theo từng lần gọi vào `provider_usage` (append-only), **không** có cột tài khoản provider | `providers/budget.ts`, migration `0022`, `0023` |
| Tài khoản provider | Bảng `provider_accounts` đã có `secret_ref` (`env:AIDEV_SECRET_<TÊN>` hoặc `file:/run/secrets/<tên>`) và `license_status`. Agent đã gắn được `providerAccountSlug`. **Chưa có code nào đọc `secret_ref` để lấy Claude key** | `packages/contracts/src/provider-account.ts`, `agent.ts` |
| Runner (VPS runner) | Không giữ Claude key. Runner gọi Worker API, Control Center gọi Claude thay | `remote-worker-config.ts`, `REAL_AGENT_RUN.md` |
| Resolver mẫu | `support/secret-resolver.ts`: allowlist tiền tố, fail closed, không cache, không log | — |

Hệ quả: mọi dự án dùng chung một key và một ngân sách. Không tách được chi phí theo dự án. Một dự án chạy nhiều có thể làm dự án khác hết rate limit hoặc hết ngân sách. Đổi key phải sửa `app.env` và khởi động lại.

## 2. Tài liệu Anthropic (đọc ngày 18/12/2026)

| Điểm | Nội dung | Nguồn |
|---|---|---|
| Workspace | Một organization có nhiều workspace (mặc định tối đa 1.000). Key tạo trong workspace chỉ truy cập tài nguyên của workspace đó | https://platform.claude.com/docs/en/manage-claude/workspaces |
| Giới hạn theo workspace | Đặt được spend limit và rate limit riêng cho từng workspace. Giới hạn của organization **luôn** áp dụng, kể cả khi tổng giới hạn các workspace lớn hơn | https://platform.claude.com/docs/en/api/rate-limits |
| Tạo key | Key thường tạo trên Claude Console. Theo phần tóm tắt trang Admin API, Admin API chỉ đọc, đổi tên, đổi trạng thái key, **không** tạo key (`UNVERIFIED`, cần đọc lại nguyên văn) | https://platform.claude.com/docs/en/manage-claude/admin-api |
| Admin key | Tiền tố `sk-ant-admin01-`, quyền quản trị cả organization | https://platform.claude.com/docs/en/manage-claude/admin-api-keys |
| Thống kê chi phí | Usage and Cost Analytics API (beta, header `anthropic-beta: analytics-usage-cost-2026-08-24`) nhóm và lọc được theo `api_key_id`, `workspace_id`. Cần Admin key | https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api |
| Nhận diện key trong response | Có header `anthropic-workspace-id`. **Không** thấy header cho biết key ID | https://platform.claude.com/docs/en/manage-claude/workspaces |
| 429 | Header `retry-after` (không phải 429 nào cũng có). 429 do chạm spend limit có mã `enforced_spend_limit_reached` và **không** có `retry-after` | https://platform.claude.com/docs/en/api/rate-limits |

## 3. Các phương án

| Phương án | Mô tả | Đánh giá |
|---|---|---|
| **A. Nhiều key trong một workspace** | Mỗi tài khoản provider một key, chung workspace | Dễ làm. Rate limit và spend limit vẫn dùng chung, nên không cô lập được giữa dự án |
| **B. Mỗi nhóm dự án một workspace, mỗi workspace một key (đề xuất)** | Owner tạo workspace trên Console cho từng dự án hoặc nhóm dự án, đặt spend limit và rate limit, tạo key trong workspace đó. Mỗi key ứng với một tài khoản provider trong Control Center | Anthropic chặn chi tiêu và rate limit theo workspace, nên có hai lớp chặn: Anthropic và ngân sách của Control Center. Chi phí tách được theo workspace |
| **C. Xoay vòng nhiều key để vượt rate limit** | Gửi request lần lượt qua nhiều key | **Không chọn.** Giới hạn của organization luôn áp dụng nên cách này không tăng được hạn mức. Nó chỉ làm khó theo dõi chi phí |

## 4. Thiết kế đề xuất (phương án B)

### 4.1 Nơi giữ key

- Key chỉ nằm trên host Control Center: `env:AIDEV_SECRET_ANTHROPIC_<TÊN>` trong `app.env`, hoặc `file:/run/secrets/anthropic-<tên>` mount chỉ đọc. Khuyến nghị dùng file, vì đổi key chỉ cần thay file, không phải khởi động lại container.
- **Không** đưa key lên VPS runner. Giữ nguyên bất biến của D-6.
- Resolver riêng cho Anthropic, viết theo mẫu `support/secret-resolver.ts`:
  - chỉ chấp nhận hai tiền tố trên;
  - fail closed;
  - không cache giá trị;
  - không log giá trị hay đường dẫn.

### 4.2 Chọn key cho từng lần gọi

1. Lần gọi gắn với task hoặc run: lấy agent được giao → tài khoản provider của agent.
2. Tài khoản phải thoả đủ ba điều kiện: `provider = anthropic`, `license_status = approved`, chưa lưu trữ.
3. Agent **có** tài khoản nhưng không đọc được key (thiếu biến hoặc file, tài khoản bị lưu trữ hay chưa duyệt):
   - run kết thúc `FAILED` với mã lỗi rõ ràng, ví dụ `provider_key_unavailable`;
   - **không** âm thầm chuyển sang key mặc định.
4. Agent **không** có tài khoản: dùng `ANTHROPIC_API_KEY` như hiện nay, để không phá dữ liệu đang chạy.
5. Claude Manager và review PR không gắn với agent, nên giai đoạn 1 vẫn dùng key mặc định. Gắn tài khoản cho dự án là việc của giai đoạn sau.

### 4.3 Ngân sách và thống kê

- Migration mới (đề xuất `0047`):
  - `provider_usage.provider_account_id` (nullable, FK cùng org);
  - `provider_accounts.monthly_budget_usd` (nullable; `null` nghĩa là chỉ áp ngân sách org).
- Khi giữ chỗ ngân sách, kiểm **cả hai** mức: ngân sách org hiện có và ngân sách của tài khoản. Vượt một trong hai thì từ chối và ghi audit, như `budget.ts` đang làm.
- Trang Tài khoản provider hiện chi phí tháng này của từng tài khoản, đọc từ `provider_usage`.

### 4.4 Xử lý lỗi từ Anthropic

- 429 có `retry-after`: thử lại theo `retry-after`, có giới hạn số lần.
- 429 `enforced_spend_limit_reached`: không thử lại. Run `FAILED`, mã `provider_spend_limit_reached`, giao diện báo "Workspace đã chạm giới hạn chi tiêu trên Claude Console".

### 4.5 Đối soát với Anthropic (giai đoạn sau, tuỳ chọn)

- Đối soát chi phí bằng Usage and Cost Analytics API cần Admin key, mà Admin key có quyền trên cả organization.
- Đề xuất **không** lưu Admin key trong Control Center ở giai đoạn 1. Owner đối soát trên Console.
- Nếu sau này cần tự động đối soát, viết ADR riêng: key chỉ đọc, chạy tay, không chạy nền.

## 5. Bảo mật

- Key không bao giờ xuất hiện trong API response, log, audit hay UI. Có test khẳng định điều này, như với `secret_ref` hiện có.
- `secret_ref` vẫn chỉ là tham chiếu. Form tài khoản provider đã chặn dán giá trị giống secret (UXR-11, `apps/web/lib/secret-ref-hint.ts`).
- `org_id` lấy từ session. Tài khoản provider của org khác không được chọn, có test âm cross-org.
- Gửi code sang Anthropic vẫn theo giấy phép `org_api_key` (D-2026-11-30-13). Mỗi key mới phải là key của tổ chức, không dùng key cá nhân.

## 6. Kế hoạch triển khai

| Task | Nội dung | Phạm vi | Ai làm | Merge |
|---|---|---|---|---|
| **MK-1** | Resolver Anthropic, chọn key theo agent (§4.2), migration `0047`, ngân sách theo tài khoản, mã lỗi mới, test (gồm test âm cross-org và test không lộ key) | `apps/api`, `packages/db`, `packages/contracts` | agy2, Claude QA | **Owner review**: chạm `providers`, migration, `secret_ref` |
| **MK-2** | Trang Tài khoản provider: chi phí tháng, ngân sách; form agent nói rõ "key lấy từ tài khoản này"; thông báo lỗi tiếng Việt cho 2 mã mới | `apps/web` | agy1, sau MK-1 | Owner review (hiển thị liên quan secret) |
| **MK-3** | Runbook thêm key trên VPS: tạo file secret, mount vào `api`/`worker` trong `compose.yaml`, tạo tài khoản provider trên UI | `deploy/`, `docs/operations/` | Claude | Owner review (deploy) |
| **MK-4** | Tuỳ chọn: đối soát bằng Analytics API | — | Chưa làm | Cần ADR riêng |

Không làm gì ở bảng trên trước khi Owner chốt §7.

## 7. Owner cần quyết định

1. Chọn phương án **B** (workspace riêng theo dự án hoặc nhóm dự án)? Nếu có, chia workspace theo dự án hay theo nhóm?
2. Agent có tài khoản mà không đọc được key: **fail closed** (đề xuất) hay cho phép quay về key mặc định?
3. Giữ `ANTHROPIC_API_KEY` làm key mặc định cho agent chưa gắn tài khoản và cho Claude Manager ở giai đoạn 1?
4. Mức ngân sách tháng cho từng tài khoản: Owner tự nhập trên UI, hay đặt mặc định?
5. Không lưu Admin key trong Control Center ở giai đoạn 1?
