# ADR-007: Dùng nhiều Claude API key theo tài khoản provider

- **Trạng thái:** `ACCEPTED (20/12/2026, D-2026-12-20-01..05)`
- **Ngày:** 18/12/2026 (cập nhật quyết định Owner: 20/12/2026)
- **Người soạn:** Claude (AI). Đã cập nhật theo quyết định của Owner (`residoken-wq`) ngày 20/12/2026.
- **Liên quan:** P2-07 (tài khoản provider), P4-09 (ngân sách Claude Manager), D-6 ([REAL_AGENT_RUN.md](REAL_AGENT_RUN.md)), D-2026-11-30-13 (giấy phép `org_api_key`), O-10, `CLAUDE.md §9`, [ADR-008](ADR-008-anthropic-admin-key.md)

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

## 3. Phương án đã cân nhắc

| Phương án | Mô tả | Đánh giá & Kết quả |
|---|---|---|
| **A. Nhiều key trong một workspace (ĐÃ CHỌN — D-2026-12-20-01)** | Mỗi tài khoản provider một key, dùng chung một workspace trên Console | Dễ làm, không cần tạo/quản lý nhiều workspace. **Hệ quả:** rate limit và spend limit ở phía Anthropic vẫn dùng chung, không cô lập được giữa các dự án |
| **B. Mỗi nhóm dự án một workspace, mỗi workspace một key (Đề xuất ban đầu — Không chọn)** | Owner tạo workspace trên Console cho từng dự án hoặc nhóm dự án, đặt spend limit và rate limit, tạo key trong workspace đó. Mỗi key ứng với một tài khoản provider trong Control Center | Anthropic chặn chi tiêu và rate limit theo workspace, nên có hai lớp chặn: Anthropic và ngân sách của Control Center. Chi phí tách được theo workspace nhưng tăng gánh nặng quản trị workspace |
| **C. Xoay vòng nhiều key để vượt rate limit (Không chọn)** | Gửi request lần lượt qua nhiều key | **Không chọn.** Giới hạn của organization luôn áp dụng nên cách này không tăng được hạn mức. Nó chỉ làm khó theo dõi chi phí |

## 4. Thiết kế được duyệt (phương án A + Q2 = B)

### 4.1 Nơi giữ key

- Các key tài khoản provider được tạo trong **cùng một workspace** trên Claude Console (phương án A, D-2026-12-20-01).
- Key chỉ nằm trên host Control Center: `env:AIDEV_SECRET_ANTHROPIC_<TÊN>` trong `app.env`, hoặc `file:/run/secrets/anthropic-<tên>` mount chỉ đọc. Khuyến nghị dùng file, vì đổi key chỉ cần thay file, không phải khởi động lại container.
- **Không** đưa key lên VPS runner. Giữ nguyên bất biến của D-6.
- Resolver riêng cho Anthropic, viết theo mẫu `support/secret-resolver.ts`:
  - chỉ chấp nhận hai tiền tố trên;
  - fail closed ở tầng resolver (trả về lỗi không đọc được key để lớp gọi xử lý fallback);
  - không cache giá trị;
  - không log giá trị hay đường dẫn.

### 4.2 Chọn key cho từng lần gọi

1. Lần gọi gắn với task hoặc run: lấy agent được giao → tài khoản provider của agent.
2. Tài khoản phải thoả đủ ba điều kiện: `provider = anthropic`, `license_status = approved`, chưa lưu trữ.
3. Agent **có** tài khoản nhưng không đọc được key (thiếu biến hoặc file, tài khoản bị lưu trữ hay chưa duyệt) — **Q2 = B (D-2026-12-20-02)**:
   - **Dùng key mặc định (`ANTHROPIC_API_KEY`)** để run tiếp tục, thay vì fail closed như đề xuất ban đầu.
   - **Hệ quả:** chi phí có thể rơi vào key mặc định (ngân sách chung), làm lệch thống kê chi phí theo tài khoản provider và khó phát hiện cấu hình key bị hỏng.
   - **Biện pháp giảm rủi ro (Đề xuất — không đổi quyết định):**
     - Ghi audit/log `key_source=default_fallback` mỗi lần fallback xảy ra (không log giá trị key hay đường dẫn secret);
     - Hiển thị cảnh báo trên UI khi fallback xảy ra để Owner kịp thời kiểm tra và khắc phục tài khoản provider.
4. Agent **không** có tài khoản: dùng `ANTHROPIC_API_KEY` như hiện nay (`key_source=default`), để không phá dữ liệu đang chạy.
5. Claude Manager và review PR không gắn với agent, nên giai đoạn 1 vẫn dùng key mặc định (Q3 = Có, D-2026-12-20-03). Gắn tài khoản cho dự án là việc của giai đoạn sau.

### 4.3 Ngân sách và thống kê

- Migration mới (số kế tiếp trên `main` lúc làm):
  - `provider_usage.provider_account_id` (nullable, FK cùng org);
  - `provider_accounts.monthly_budget_usd` (nullable; Owner tự nhập trên UI, `null` nghĩa là chỉ áp ngân sách org — Q4 = A, D-2026-12-20-04).
- Khi giữ chỗ ngân sách, kiểm **cả hai** mức: ngân sách org hiện có và ngân sách của tài khoản (nếu có đặt). Vượt một trong hai thì từ chối và ghi audit, như `budget.ts` đang làm.
- **Hệ quả của Q1 = A:** vì các key dùng chung một workspace trên Anthropic Console, giới hạn chi tiêu và rate limit ở phía Anthropic không cô lập được theo dự án; việc tách chi phí và chặn ngân sách giữa các tài khoản dựa vào Control Center (`monthly_budget_usd`) và đối soát sau qua Admin API.
- **Hệ quả của Q2 = B:** khi xảy ra fallback (`key_source=default_fallback`), chi phí tính vào key mặc định / ngân sách org thay vì tài khoản đã gắn.
- Trang Tài khoản provider hiện chi phí tháng này của từng tài khoản, đọc từ `provider_usage`.

### 4.4 Xử lý lỗi từ Anthropic

- 429 có `retry-after`: thử lại theo `retry-after`, có giới hạn số lần.
- 429 `enforced_spend_limit_reached`: không thử lại. Run `FAILED`, mã `provider_spend_limit_reached`, giao diện báo "Workspace dùng chung trên Claude Console đã chạm giới hạn chi tiêu" (do phương án A dùng chung một workspace, lỗi này ảnh hưởng chung cả workspace).

### 4.5 Đối soát với Anthropic (Q5 = B, tách ADR riêng)

- Đối soát chi phí bằng Usage and Cost Analytics API cần Admin key, mà Admin key có quyền trên cả organization.
- Theo quyết định Q5 = B (D-2026-12-20-05), **có** lưu Admin key trong Control Center để phục vụ đối soát chi phí, nhưng tách thành ADR riêng: [ADR-008](ADR-008-anthropic-admin-key.md) (`PROPOSED` — chỉ đọc, chạy tay, không job nền tự động). MK-4 chỉ thực hiện sau khi ADR-008 được duyệt.

## 5. Bảo mật

- Key không bao giờ xuất hiện trong API response, log, audit hay UI. Có test khẳng định điều này, như với `secret_ref` hiện có.
- `secret_ref` vẫn chỉ là tham chiếu. Form tài khoản provider đã chặn dán giá trị giống secret (UXR-11, `apps/web/lib/secret-ref-hint.ts`).
- `org_id` lấy từ session. Tài khoản provider của org khác không được chọn, có test âm cross-org.
- Gửi code sang Anthropic vẫn theo giấy phép `org_api_key` (D-2026-11-30-13). Mỗi key mới phải là key của tổ chức, không dùng key cá nhân.

## 6. Kế hoạch triển khai

| Task | Nội dung | Phạm vi | Ai làm | Merge |
|---|---|---|---|---|
| **MK-1** | Resolver Anthropic, chọn key theo agent với fallback sang `ANTHROPIC_API_KEY` khi không đọc được key (§4.2), đề xuất ghi audit/log `key_source=default_fallback`, migration mới (số kế tiếp trên `main` lúc làm), ngân sách theo tài khoản (`null` = chỉ áp ngân sách org), mã lỗi mới, test (gồm test âm cross-org, test không lộ key và test fallback) | `apps/api`, `packages/db`, `packages/contracts` | agy2, Claude QA | **Owner review**: chạm `providers`, migration, `secret_ref` |
| **MK-2** | Trang Tài khoản provider: nhập ngân sách tháng (để trống = chỉ áp ngân sách org), chi phí tháng; đề xuất cảnh báo trên UI khi có fallback `key_source=default_fallback`; form agent nói rõ "key lấy từ tài khoản này (fallback key mặc định nếu không đọc được)"; thông báo lỗi tiếng Việt cho mã mới (phản ánh workspace dùng chung) | `apps/web` | agy1, sau MK-1 | Owner review (hiển thị liên quan secret) |
| **MK-3** | Runbook thêm key trên VPS: tạo file secret, mount vào `api`/`worker` trong `compose.yaml`, tạo tài khoản provider trên UI | `deploy/`, `docs/operations/` | Claude | Owner review (deploy) |
| **MK-4** | Đối soát bằng Analytics API theo [ADR-008](ADR-008-anthropic-admin-key.md) (chỉ đọc, chạy tay) | — | Chưa làm | Chờ duyệt ADR-008 |

MK-1..MK-3 đã có quyết định nền từ ADR-007; MK-4 chờ [ADR-008](ADR-008-anthropic-admin-key.md) được duyệt.

## 7. Quyết định của Owner (20/12/2026, D-2026-12-20-01..05)

| Câu | Nội dung | Quyết định của Owner | So với đề xuất ban đầu & Hệ quả |
|---|---|---|---|
| **Q1** | Chọn phương án workspace | **A — Nhiều key trong một workspace** (`D-2026-12-20-01`) | Khác đề xuất (B). **Hệ quả:** rate limit và spend limit dùng chung trên Anthropic, không cô lập giữa dự án |
| **Q2** | Agent có tài khoản nhưng không đọc được key | **B — Dùng key mặc định** (`D-2026-12-20-02`) | Khác đề xuất (fail closed). **Hệ quả:** chi phí có thể rơi vào key mặc định. *Đề xuất giảm rủi ro:* ghi audit/log `key_source=default_fallback` và cảnh báo trên UI khi fallback |
| **Q3** | Giữ `ANTHROPIC_API_KEY` làm key mặc định giai đoạn 1 | **Có** (`D-2026-12-20-03`) | Khớp đề xuất |
| **Q4** | Mức ngân sách tháng cho từng tài khoản | **A — Nhập trên UI; để trống thì chỉ áp ngân sách org** (`D-2026-12-20-04`) | Khớp đề xuất |
| **Q5** | Lưu Admin key Anthropic trong Control Center | **B — Có lưu, cần ADR riêng (chỉ đọc, chạy tay)** (`D-2026-12-20-05`) | Mở [ADR-008](ADR-008-anthropic-admin-key.md) (`PROPOSED`); MK-4 chờ ADR-008 |
