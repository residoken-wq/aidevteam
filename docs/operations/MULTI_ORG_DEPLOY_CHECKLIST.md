# Checklist deploy các thay đổi đa org (MO-04..MO-09) — bản đầu tiên chứa chúng (dự kiến 0.11.0)

- **Trạng thái:** `DRAFT` — Claude soạn 23/12/2026 từ code trên `main` (sau #355). Owner/operator đọc trước khi lập hồ sơ release. Không chứa secret, IP hay domain.
- **Áp dụng cho:** lần deploy production đầu tiên có migration `0051`..`0056`.
- **Không thay thế** `docs/operations/RELEASE_AUTOMATION.md` §5.0 (quy trình 3 bước) — đây là phần bổ sung cho bước 1.

## 1. Migration mới trong bản

| Migration | Task | Rủi ro khi up | Kiểm trước |
|---|---|---|---|
| `0051` runner credentials | MO-04 (#342) | Thấp (additive) | — |
| `0052` budget theo org | MO-05 (#343) | Thấp (additive) | — |
| `0053` `org_github_installations` | MO-07 (#351) | Thấp (additive) | — |
| `0054` `secret_ref` cho phép NULL | MO-06b (#352) | Thấp | Truy vấn 2.1 |
| `0055` composite FK theo org | MO-08 (#353) | **Trung bình**: `VALIDATE` lỗi nếu dữ liệu cũ lệch org | Truy vấn 2.2 |
| `0056` `orgs.timezone` | MO-09 (#355) | Thấp (cột có mặc định) | — |

## 2. Kiểm tra dữ liệu production **trước khi migrate** (chỉ SELECT)

2.1. `secret_ref` trùng (phải = 0):

```sql
SELECT count(*) FROM (
  SELECT secret_ref FROM provider_accounts
   WHERE secret_ref IS NOT NULL
   GROUP BY secret_ref HAVING count(*) > 1) d;
```

2.2. Chạy `docs/operations/MO-08_PREDEPLOY_CHECK.sql`: mọi dòng `violating_rows` phải = 0. Có dòng > 0 → **dừng**, không migrate, báo Owner (migration sẽ tự fail an toàn nhưng làm hỏng lượt deploy).

## 3. Biến môi trường production của `api` (đặt **trước** khi chạy image mới)

| Biến | Giá trị | Thiếu thì sao |
|---|---|---|
| `GITHUB_APP_INSTALLATION_ORG` | slug org hiện tại | Webhook của installation hiện có bị coi là lạ và bị bỏ qua — **kể cả comment `/approve-uat`, `/approve-production`** → quy trình duyệt release ngừng chạy |
| `DEFAULT_BUDGET_ORG` | slug org hiện tại | Org hiện tại không còn dùng ngân sách env cũ → mọi lời gọi Claude (Manager, coding, review) bị từ chối `org_budget_not_configured` cho tới khi đặt ngân sách bằng CLI |
| `WORKER_API_LEGACY_TOKEN_ORG` | slug org hiện tại (chỉ khi `WORKER_API_ENABLED=true` và runner còn dùng token chung) | Token chung của runner bị từ chối 401 → runner D-6 không claim được run |
| `RUNNER_GLOBAL_MAX_CONCURRENCY` | để mặc định `3` (D-2026-12-21-20) | — |

Không có biến mới chứa secret. Key Anthropic theo org (MO-06) đặt bằng `secret_ref` trỏ tới `env:AIDEV_SECRET_ANTHROPIC_<…>` hoặc `file:/run/secrets/anthropic-<…>`; operator tự đặt giá trị trong secret manager, không ghi vào repo hay chat.

## 4. Sau khi deploy (operator, có audit)

Lệnh chạy theo mẫu `DATABASE_URL=… pnpm --filter @aidevteam/db admin …` (CLAUDE.md §11):

1. `github installation add <org_slug> <installation_id> <account_login> <github_user_id>` cho installation hiện có; `github installation list <org_slug>` để kiểm.
2. `budget org list` — kiểm org hiện tại; nếu cần đặt hạn mức riêng: `budget org set <org_slug> anthropic <usd> <github_user_id> [--timezone Asia/Ho_Chi_Minh]`.
3. `org timezone show <org_slug>` — mặc định `Asia/Ho_Chi_Minh`.
4. Provider account Anthropic có `secret_ref` ngoài allowlist MO-06: org mặc định dùng key fallback (có audit `provider.key_fallback_used`); đặt lại bằng `provider secret-ref set …` khi có secret theo allowlist.
5. Runner D-6 (nếu bật): tạo credential theo org `runner credential create <org_slug> <label> <expires_days 1..90> <github_user_id> [--max-concurrency 1|2]`, chuyển runner sang token mới, rồi bỏ `WORKER_API_LEGACY_TOKEN_ORG`.

## 5. Smoke bổ sung

- Comment thử `/approve-uat <digest>` trên PR manifest → backend ghi nhận (Approval Center thấy biên nhận). Nếu không thấy: kiểm `GITHUB_APP_INSTALLATION_ORG` và bảng `github_webhook_deliveries` (dòng `ignored` + audit `github.webhook_unknown_installation`).
- Trang `usage` và `releases/calendar` hiển thị timezone `Asia/Ho_Chi_Minh`.
- `last_webhook_at` của project vẫn cập nhật.

## 6. Rollback

- Image: quy trình rollback hiện có.
- Migration: `0051`..`0056` có down; `0054` down fail nếu đã có `secret_ref` NULL (cố ý, không tự xoá dữ liệu); `0055` down khôi phục FK cũ. Rollback migration **xoá dữ liệu** của bảng mới — chỉ làm khi Owner quyết.

## Owner cần kiểm tra

- Giá trị 3 biến ở mục 3 cho production.
- Có bật runner D-6 với credential theo org ở bản này không, hay giữ token chung qua `WORKER_API_LEGACY_TOKEN_ORG`.
- Kết quả truy vấn 2.1 và 2.2 trên production trước giờ release.
