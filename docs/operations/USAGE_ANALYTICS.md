# Phân tích usage, token và chi phí ước tính (P7-03)

> **Chỉ đọc — tách bạch hoàn toàn với hoá đơn nhà cung cấp.**
> Module `usage-analytics` **không** gọi Anthropic Usage/Cost API hay trang hoá đơn, **không** nhập hoá đơn, và **không** thay thế công tác đối chiếu hoá đơn trên trang quản trị của nhà cung cấp.

## 1. Nguyên tắc dữ liệu và tách bạch hoá đơn

- **Nguồn dữ liệu:** Đọc bảng `provider_usage` (append-only, migration `0022`, `0023`, `0028`).
- **Cơ sở tính chi phí (`basis`):** Hằng chuỗi `"estimate_from_code_pricing_table"`. Giá trị `cost_usd_micros` được tính khi ghi log theo `DEFAULT_PRICING_TABLE` trong `apps/api/src/manager/pricing.ts` — đây là **ước tính**, không phải số tiền thực tế trên hoá đơn của nhà cung cấp.
- **Trạng thái hoá đơn (`invoice`):** Luôn trả `{ "status": "not_imported", "note": "..." }` và **không** có trường số tiền hoá đơn. Trên UI `/usage`, mục **Hoá đơn nhà cung cấp** luôn hiển thị **Chưa nhập** và có banner cảnh báo cố định ở đầu trang.
- **Bảo mật dữ liệu:** API **không** chọn và **không** trả trường `request_id`. Mọi truy vấn SQL đều tham số hoá và lọc theo `org_id` lấy từ session.

## 2. API `GET /usage?month=YYYY-MM`

- **Quyền truy cập (RBAC):** Bảo vệ bằng `provider_account:read` (permission đang bảo vệ `GET /provider-accounts`), **không** dùng `dashboard:read` vì số liệu chi phí nhạy cảm hơn số liệu vận hành.
  - Theo `docs/governance/RBAC_MATRIX.md` hiện tại: `org_admin`, `maintainer`, `viewer` có `provider_account:read`; `project_member` không có (403).
  - *Ghi chú đối chiếu Owner:* nếu cần tách quyền xem chi phí riêng khỏi `viewer`, cần đề xuất cập nhật `RBAC_MATRIX.md` và `packages/contracts/src/rbac.ts` qua PR riêng có Owner duyệt.
- **Tham số `month` và cắt tháng theo `Asia/Ho_Chi_Minh`:**
  - Không truyền `month` → mặc định là tháng hiện tại theo múi giờ `Asia/Ho_Chi_Minh` (UTC+07:00).
  - Định dạng hợp lệ: `YYYY-MM` trong khoảng **24 tháng gần nhất** (`[tháng hiện tại - 23, tháng hiện tại]` theo `Asia/Ho_Chi_Minh`). Sai định dạng (ví dụ `2026-13`), tháng tương lai, quá 24 tháng, hoặc có query key lạ (như `org_id`) → HTTP `400`.
  - Mốc cắt tháng dùng `AT TIME ZONE 'Asia/Ho_Chi_Minh'` giống `reserveProviderBudget` trong `apps/api/src/providers/budget.ts` (ví dụ `2026-11-30T17:30:00Z` là `00:30` ngày `01/12` giờ Việt Nam nên thuộc tháng `2026-12`).
- **Biểu diễn tiền tệ (micro-USD số nguyên):**
  - Mọi trường tiền (`estimated_cost_usd_micros`, `reserved_open_usd_micros`, `used_estimated_usd_micros`, `remaining_usd_micros`) trả dạng **chuỗi số nguyên thập phân micro-USD** (`1 USD = 1,000,000 micro-USD`), được cộng bằng `BigInt` / PostgreSQL `numeric(38,0)` để không mất chính xác khi giá trị vượt `Number.MAX_SAFE_INTEGER`.
  - API **không** làm tròn các giá trị micro-USD.
- **Chi tiết các trường tổng hợp:**
  - `totals`, `by_purpose[]`, `by_model[]`:
    - `requests`: `{ total, reserved, completed, failed }`.
    - `tokens`: tổng `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens` (chỉ cộng dòng có giá trị), kèm `rows_missing_tokens` (số dòng thiếu `input_tokens` hoặc `output_tokens`).
    - `estimated_cost_usd_micros`: tổng `cost_usd_micros` của dòng `completed` và `failed` có giá trị.
    - `reserved_open_usd_micros`: tổng `reserved_usd_micros` của dòng còn trạng thái `reserved`.
  - `daily[]`: các ngày có phát sinh usage trong tháng theo ngày `Asia/Ho_Chi_Minh` (`date`, `requests`, `estimated_cost_usd_micros`), sắp xếp tăng dần theo ngày.
  - `budget`:
    - `monthly_usd`: đọc từ `CLAUDE_MANAGER_MONTHLY_BUDGET_USD`; chưa cấu hình thì là `null` (không đoán).
    - `scope: "all_orgs"`: trần do `reserveProviderBudget` áp dụng trên **tổng chi tiêu của mọi org** (truy vấn chỉ lọc theo `provider`), trong khi `used_estimated_usd_micros` và `reserved_open_usd_micros` chỉ là phần của org trong session.
    - `remaining_usd_micros` **luôn là `null`**: lấy trần trừ phần của một org sẽ cho số còn lại cao hơn thực tế khi có nhiều org, còn dùng tổng của mọi org thì lộ chi tiêu của org khác. Xem phần còn lại của trần chung là việc của platform admin (chưa có màn hình).

## 3. Giao diện `/usage`

- Truy cập từ link trên `/dashboard` (hiển thị khi user có `provider_account:read`).
- Banner cố định đầu trang luôn hiển thị lời nhắc số tiền là **ước tính** và không phải hoá đơn nhà cung cấp.
- Chọn tháng bằng link `Tháng trước` / `Tháng sau` (`GET /usage?month=...`), **không** dùng `<form>`.
- Hiển thị USD làm tròn 2–4 chữ số thập phân (tính bằng `BigInt` trên UI để không mất chính xác) kèm chú thích làm tròn hiển thị.
- Mục **Hoá đơn nhà cung cấp** luôn hiển thị **Chưa nhập**, không hiển thị bất kỳ số tiền hoá đơn nào.

## 4. Ngân sách provider theo org và account (MO-05, ADR-010)

- **Nguyên tắc ba tầng (`reserveProviderBudget`):** Mỗi lần đặt ngân sách kiểm tra đồng thời trong cùng transaction (advisory lock theo thứ tự cố định `instance → org → account`):
  1. **Org (`org_budgets`):** Hạn mức tháng theo từng `(org_id, provider)` và `timezone` riêng của org (mặc định `Asia/Ho_Chi_Minh`). Org không có dòng trong `org_budgets` bị **từ chối** (fail closed), trừ khi trùng `DEFAULT_BUDGET_ORG`.
  2. **Account (`provider_accounts.monthly_budget_usd`):** Áp dụng khi lần gọi gắn với tài khoản provider có đặt hạn mức tháng (`NULL` = chỉ áp dụng hạn mức org và instance).
  3. **Instance (`CLAUDE_MANAGER_MONTHLY_BUDGET_USD`):** Trần chung toàn instance theo `Asia/Ho_Chi_Minh`.
- **Biến môi trường `DEFAULT_BUDGET_ORG`:** Slug của org mặc định được phép fallback sang `CLAUDE_MANAGER_MONTHLY_BUDGET_USD` cho tới khi có dòng riêng trong `org_budgets`. Bỏ trống / không đặt biến → không org nào được fallback.
- **Lệnh admin CLI (ghi audit; `<github_user_id>` phải có trong `user_allowlist`):**
  - Nguồn (dev): `DATABASE_URL=… pnpm --filter @aidevteam/db admin budget org set <org_slug> <provider> <usd> <github_user_id> [--timezone <tz>]`
  - Nguồn (dev): `DATABASE_URL=… pnpm --filter @aidevteam/db admin budget org list [org_slug]`
  - Trên VPS (qua container `api`):
    - `sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js budget org set <org_slug> <provider> <usd> <github_user_id> [--timezone <tz>]`
    - `sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js budget org list [org_slug]`

## 5. Resolver `secret_ref` theo tài khoản provider và hành vi fallback (MO-06, ADR-007, ADR-010 §2.2)

- **Allowlist `secret_ref` cho Anthropic (`apps/api/src/providers/provider-secret-resolver.ts`):**
  1. `env:AIDEV_SECRET_ANTHROPIC_<TÊN>` — `<TÊN>` chỉ gồm `[A-Z0-9_]` (đọc từ biến môi trường trên Control Center).
  2. `file:/run/secrets/anthropic-<tên>` — `<tên>` chỉ gồm `[a-z0-9-]`, không chứa `..`, không thêm `/` (khuyến nghị dùng mount chỉ đọc vì đổi file không cần restart container).
  3. `db:<uuid>` — tham chiếu tới bản ghi mã hoá envelope trong bảng `provider_secrets` (SEC-1, ADR-015 §2.1). Dạng này chỉ do service nội bộ ghi khi đặt key (`setProviderSecret`), giải mã trong bộ nhớ bằng KEK trên host, không cache.
  - Mọi tham chiếu ngoài allowlist, biến/file rỗng, thiếu KEK (`secret_store_unavailable`), giải mã thất bại (`secret_decrypt_failed`), tài khoản khác org (`WHERE id = $1 AND org_id = $2`), `provider != 'anthropic'`, `license_status != 'approved'`, hoặc đã lưu trữ đều bị từ chối (fail closed). Giá trị secret không bao giờ được cache, log, hay ghi vào audit/response/`provider_usage`.
- **Chọn key và hành vi fallback (`ClaudeCodingAdapter`):**
  - **Agent có tài khoản hợp lệ cùng org:** dùng key của tài khoản (`keySource=account`), ghi `provider_account_id` vào `provider_usage`.
  - **Agent có tài khoản nhưng không đọc được key:** **chỉ org mặc định** (`DEFAULT_BUDGET_ORG`) được fallback sang `ANTHROPIC_API_KEY` (`keySource=default_fallback`), ghi audit `provider.key_fallback_used` (`key_source=default_fallback`, không ghi giá trị key hay đường dẫn), và tính chi phí vào ngân sách org/key mặc định (`provider_account_id = NULL`). Mọi org khác fail closed (`provider_key_unavailable`).
  - **Agent không có tài khoản:** org mặc định dùng `ANTHROPIC_API_KEY` (`keySource=default`); mọi org khác fail closed (`provider_key_unavailable`).
  - **Claude Manager và PR review (`ClaudeManager`):** giữ key mặc định và chỉ phục vụ org trùng `DEFAULT_BUDGET_ORG`; org khác bị từ chối (`provider_key_unavailable`).
- **Đặt và xoá API key trên UI / API (cách chính — SEC-3, ADR-015 §2.2, §2.4):**
  - `org_admin` (quyền `provider_secret:write`) tự đặt, thay hoặc xoá API key của tài khoản `anthropic` trên trang `/provider-accounts` (hoặc qua `PUT`/`DELETE /provider-accounts/:id/secret`). Platform admin (quyền `platform:org:write`) đặt/thay/xoá cho mọi org qua `PUT`/`DELETE /platform/orgs/:orgSlug/provider-accounts/:id/secret`.
  - Mọi thao tác đặt/thay/xoá key trên UI/API **bắt buộc xác thực lại bằng passkey** (`@RequireRecentStepUp()`, hiệu lực 5 phút). Người dùng chưa có passkey vào mục **Bảo mật tài khoản** trong `/profile` để đăng ký.
  - Tài khoản phải là `provider = 'anthropic'`, `license_status = 'approved'`, chưa lưu trữ, và máy chủ phải cấu hình KEK (`PROVIDER_SECRET_KEK_DIR` + `PROVIDER_SECRET_KEK_CURRENT`); thiếu KEK trả `503 secret_store_unavailable`.
  - Key được mã hoá envelope lưu trong `provider_secrets` và gắn `secret_ref = db:<uuid>`. API/UI chỉ trả `secretRefStatus` (`"configured"` | `"missing"`) và `keyHint` (4 ký tự cuối, nullable), không bao giờ trả, log hay audit giá trị plaintext.
  - Tài khoản không phải `anthropic` (ví dụ `google` / agy ở chế độ `assisted`) không dùng API key và hiển thị **"Không cần"** trên UI.
- **Phương án dự phòng — đặt và xoá `secret_ref` qua admin CLI (`env:`/`file:` — MO-06b, ADR-010 §2.2):**
  - `org_admin` / org API (`POST`/`PATCH /provider-accounts`) vẫn **không** nhận `secretRef` (gửi lên trả `422`) và response chỉ trả `secretRefStatus` (`"configured"` | `"missing"`) cùng `keyHint`, không bao giờ trả chuỗi ref.
  - Tài khoản mới tạo qua API/UI có `secret_ref = NULL` (`missing`). Khi cần dùng biến môi trường hoặc file secret trên host thay cho `db:`, Platform Operator đặt hoặc xoá qua admin CLI (user thực hiện phải có trong `user_allowlist`; ghi audit `provider.secret_ref_set` / `provider.secret_ref_cleared` với metadata `account_id`, `provider`, `status` — không ghi ref):
    - Nguồn (dev):
      - `DATABASE_URL=… pnpm --filter @aidevteam/db admin provider secret-ref set <org_slug> <account_slug> <ref> <github_user_id>`
      - `DATABASE_URL=… pnpm --filter @aidevteam/db admin provider secret-ref clear <org_slug> <account_slug> <github_user_id>`
    - Trên VPS (qua container `api`):
      - `sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js provider secret-ref set <org_slug> <account_slug> <ref> <github_user_id>`
      - `sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js provider secret-ref clear <org_slug> <account_slug> <github_user_id>`
  - Khi `provider = 'anthropic'`, CLI bắt buộc `<ref>` thuộc allowlist ADR-007/010 (`env:AIDEV_SECRET_ANTHROPIC_<TÊN>` hoặc `file:/run/secrets/anthropic-<tên>`); CLI từ chối `db:<uuid>`. `<ref>` đã gắn cho account khác bị từ chối (unique index).
  - Nếu `secret_ref IS NULL`, resolver trả `secret_missing` và fail closed (ngoại trừ fallback có kiểm soát của `DEFAULT_BUDGET_ORG`).
- **Tạo file KEK trên VPS cho mã hoá envelope `db:` (SEC-1, ADR-015 — hành vi trên VPS `UNVERIFIED`):**
  - Định dạng file KEK (`aidev-kek-v<N>`): đúng 64 ký tự hex (tương đương 32 byte ngẫu nhiên / 256-bit), cho phép xuống dòng ở cuối file. Không dùng symlink; quyền file phải không mở cho group/other (`0400`); chủ sở hữu uid `1000` (user `node` trong image) để container đọc được.
  - Lệnh chuẩn tạo file KEK lần đầu trên host (`UNVERIFIED` trên VPS thực tế):
    ```sh
    sudo install -d -m 0500 -o 1000 -g 1000 /etc/aidevteam/kek
    openssl rand -hex 32 | sudo tee /etc/aidevteam/kek/aidev-kek-v1 >/dev/null
    sudo chown 1000:1000 /etc/aidevteam/kek/aidev-kek-v1
    sudo chmod 0400 /etc/aidevteam/kek/aidev-kek-v1
    ```
  - Đặt `PROVIDER_SECRET_KEK_HOST_DIR=/etc/aidevteam/kek` trong `/opt/aidevteam/host.env`: `deploy/compose.yaml` (OPS-18) mount thư mục này chỉ đọc vào `api` và `worker` tại `/run/secrets/kek`. Trong `app.env` đặt `PROVIDER_SECRET_KEK_DIR=/run/secrets/kek` (đường dẫn tuyệt đối trong container) và `PROVIDER_SECRET_KEK_CURRENT=1`. Khi thiếu cấu hình hoặc thiếu file, tính năng `db:` tự tắt (fail closed), app vẫn khởi động và các ref `env:`/`file:` vẫn hoạt động bình thường.
