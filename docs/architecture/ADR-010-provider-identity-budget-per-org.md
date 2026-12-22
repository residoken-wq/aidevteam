# ADR-010: Định danh provider account và ngân sách theo org

- **Trạng thái:** `ACCEPTED` (soạn theo D-2026-12-21-21; Owner duyệt bằng việc merge PR #332 ngày 22/12/2026, D-2026-12-22-02)
- **Ngày:** 21/12/2026
- **Người soạn:** Claude (AI)
- **Liên quan:**
  - [ADR-007](ADR-007-multi-claude-api-keys.md) (ACCEPTED), [ADR-008](ADR-008-anthropic-admin-key.md) (PROPOSED)
  - D-2026-12-21-18 (Q2), D-2026-12-21-19 (Q3), D-2026-12-21-23 (Q7)
  - [Plan đa tổ chức v1.1](proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md) mục 1 (E04, F-03)

ADR này **mở rộng** ADR-007 sang nhiều org. Mọi quyết định của ADR-007 vẫn giữ: một workspace Anthropic, key không lên runner, fallback Q2 = B.

---

## 1. Bối cảnh (code tại `af1cc56`)

- `providers/budget.ts:67-83`:
  - khoá `pg_advisory_xact_lock(hashtext('provider_budget:<provider>'))`;
  - `SUM … FROM provider_usage WHERE provider = $1`;
  - tháng tính theo `Asia/Ho_Chi_Minh` cố định;
  - hạn mức lấy từ **một** biến `CLAUDE_MANAGER_MONTHLY_BUDGET_USD`, dùng chung cho Manager và coding.

  Hệ quả: org A tiêu thì org B bị chặn (E04).
- `claude-coding-adapter.ts:79` lấy key từ `config.claudeManager.apiKey`. Chưa có resolver cho `provider_accounts.secret_ref` (F-03). ADR-007 đã duyệt resolver nhưng chưa thực thi.
- D-2026-12-21-18 cho phép Control Center giữ `secret_ref` của **provider API key** theo org, nhưng vẫn cấm secret deploy production của org.

## 2. Quyết định đề xuất

### 2.1 Phạm vi ngân sách

Ngân sách có ba tầng, kiểm **tất cả** tầng áp dụng trong cùng một transaction:

| Tầng | Nguồn hạn mức | Bắt buộc |
|---|---|---|
| Org | Bảng mới `org_budgets(org_id, provider, monthly_budget_usd_micros, timezone)`. Org mặc định lấy giá trị biến env hiện tại khi migrate | Có. Không có hạn mức thì **từ chối** (fail closed) |
| Provider account | `provider_accounts.monthly_budget_usd` (ADR-007 §4.3) | Khi có đặt |
| Instance (workspace Anthropic chung) | Biến env hiện có, giữ làm trần toàn instance | Có, vì upstream dùng chung một workspace (ADR-007 phương án A) |

- **Khoá:** advisory lock theo thứ tự cố định: instance → org → account. Khoá là `provider_budget:instance:<provider>`, `provider_budget:org:<org_id>:<provider>`, `provider_budget:account:<account_id>`. Thứ tự cố định để tránh deadlock.
- **Tổng chi:** `SUM` lọc theo đúng scope. Tầng org dùng `WHERE org_id = $1 AND provider = $2`; tầng account dùng `provider_account_id`.
- **Kỳ tính:** tháng theo `timezone` của org (mặc định `Asia/Ho_Chi_Minh`), quy về mốc UTC. Tầng instance dùng timezone của instance.
- Tiền vẫn là số nguyên micro USD (giữ như hiện tại).
- `completeProviderUsage` / `failProviderUsage` thêm `AND org_id = $n` (MO-02 bảng A).

### 2.2 Resolver key theo org

- Giữ tiền tố của ADR-007: `env:AIDEV_SECRET_ANTHROPIC_<TÊN>` và `file:/run/secrets/anthropic-<tên>`. Không đặt tiền tố mới.
- Ràng buộc mới để một org không trỏ được vào key của org khác:
  1. `provider_accounts.secret_ref` **duy nhất trên toàn instance** (unique index): hai account không dùng chung một ref.
  2. Chỉ **Platform Operator** được đặt hoặc đổi `secret_ref` (qua admin CLI, có ghi audit). `org_admin` chỉ xem trạng thái `configured` / `missing`, không xem giá trị.
  3. Resolver nhận `(org_id, provider_account_id)` và đọc account bằng `WHERE id = $1 AND org_id = $2`. Không khớp thì fail closed.
- Thứ tự chọn key giữ như ADR-007 §4.2. Có thêm điều kiện: account phải cùng org với run.
- Fallback sang key mặc định (Q2 = B của ADR-007) **chỉ áp dụng cho org mặc định** (org vận hành Control Center). Org khác không có key hợp lệ thì run `FAILED`, mã `provider_key_unavailable`. Không bao giờ tính chi phí của org khác vào key mặc định.
- Manager và review PR tạm thời dùng key mặc định (ADR-007 Q3) và chỉ phục vụ org mặc định cho tới khi có ADR-012 và service identity theo org.

### 2.3 Runtime dựa trên subscription (Q7)

Claude Code Pro, Codex Pro và Gemini/agy **không** có provider account tự động. Chúng chỉ chạy ở chế độ `assisted`: người dùng chạy trên máy mình rồi nhập kết quả vào task. Chế độ này không ghi chi phí vào `provider_usage`.

## 3. Phương án đã cân nhắc

| Phương án | Kết quả |
|---|---|
| A. Ba tầng instance + org + account, khoá theo thứ tự | **Đề xuất** |
| B. Chỉ tầng org | Không đủ: upstream dùng chung workspace nên vẫn cần trần instance |
| C. Workspace Anthropic riêng cho từng org | Không chọn lúc này (ADR-007 chọn A). Có thể dùng cho org khách bên ngoài sau này |

## 4. Migration và tương thích

- Additive:
  - bảng `org_budgets`;
  - `provider_usage.provider_account_id` (ADR-007 đã duyệt, nếu chưa có);
  - unique index trên `provider_accounts.secret_ref`, kèm kiểm tra trùng trước khi tạo.
- Dữ liệu `provider_usage` cũ giữ nguyên `org_id` hiện có, **không** gán account bằng phỏng đoán (`provider_account_id = NULL`).
- Biến `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` vẫn hoạt động, làm trần instance và giá trị khởi tạo cho org mặc định.

## 5. Test bắt buộc

- T06: org A và B cùng provider, cùng slug account. A dùng gần hết hạn mức của mình thì B vẫn đặt được ngân sách.
- T07: đặt ngân sách đồng thời trên cùng org không vượt hạn mức. Không đặt trùng khi trùng idempotency key.
- T09: ranh giới tháng theo timezone org.
- T05:
  - account của org B, hoặc `secret_ref` ngoài allowlist → fail closed;
  - không log giá trị key hay đường dẫn;
  - org không phải org mặc định không bao giờ fallback sang key mặc định.

## 6. Owner cần kiểm tra

- Hạn mức khởi tạo cho từng org khi onboard. Do Org Owner đề xuất, Platform Operator nhập.
- Có giữ trần instance bằng biến env hiện tại không.
