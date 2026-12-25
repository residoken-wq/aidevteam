# Kiểm tra onboarding org bằng CLI (ONB-1)

> Áp dụng checklist §4.7 của `docs/architecture/proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md` trước khi cho một org chạy run thật (D-2026-12-23-04/05).
> Lệnh chỉ đọc dữ liệu; lần ghi duy nhất là một audit event `org.onboard_checked` chỉ chứa số đếm.
> Đầu ra không chứa giá trị `secret_ref`, hash token, email hay tên người; chỉ có id, slug và số đếm.

## 1. Lệnh

```bash
DATABASE_URL=… pnpm --filter @aidevteam/db admin org onboard-check <org_slug> <github_user_id> [--json] [--default-org <slug>]
```

- `<github_user_id>`: id GitHub dạng số của người chạy lệnh, bắt buộc và phải có trong allowlist; được ghi làm actor của audit `org.onboard_checked` (Owner chọn 24/12).
- `--default-org <slug>`: slug của org mặc định (giá trị `DEFAULT_BUDGET_ORG` của api, không phải secret). Không có cờ thì lệnh đọc biến môi trường `DEFAULT_BUDGET_ORG`. Không biết org mặc định thì lệnh coi org đang kiểm là **org không mặc định** (fail closed).
- `--json`: in một dòng JSON, `schema: "org-onboard-check/1"`, gồm `org`, `isDefaultOrg`, `defaultOrgKnown`, `items[]` (`id`, `status`, `detail`, `data`), `summary`, `exitCode`.

Mã thoát: `0` không có mục `FAIL` (chỉ PASS/WARN/MANUAL) · `1` có ít nhất một `FAIL` · `2` sai tham số, không thấy org, hoặc người chạy không có trong allowlist (không ghi audit).

## 2. Các mục kiểm

| `id` | Mục §4.7 | PASS | WARN | FAIL |
|---|---|---|---|---|
| `org_owner_decision` | 1 | — | — | — (MANUAL: đính kèm mục `DECISION_LOG.md` chỉ định Org Owner) |
| `org_active_timezone` | 2, 5 | Org chưa lưu trữ, timezone là zone IANA có thật | — | Org đã lưu trữ hoặc timezone không có trong `pg_timezone_names` |
| `roles` | 2 | Có ≥ 1 binding `org_admin` của user chưa bị vô hiệu | — | Không có `org_admin` |
| `github_installation` | 3 | Có installation chưa thu hồi; mọi repo đã gắn project dùng installation đó | Có installation nhưng chưa gắn repo nào | Không có installation, hoặc có repo dùng installation khác/không có |
| `provider_accounts` | 4 | Mọi account có `secret_ref` | Một số account thiếu `secret_ref`; org mặc định chưa có key riêng | Org không mặc định không có account hoặc không có key riêng (ADR-010) |
| `budget` | 5 | Có dòng `org_budgets`, timezone trùng timezone org | Timezone budget khác timezone org; org mặc định chưa có dòng | Org không mặc định chưa có dòng `org_budgets` |
| `runner` | 6 | Có credential còn hạn, worker `remote_coding` đang bật, instance heartbeat trong 10 phút | Không có heartbeat trong 10 phút; credential hết hạn trong 7 ngày | Không có credential còn hạn hoặc không có worker `remote_coding` đang bật |
| `sdk_agent_flag` | — | `sdk_agent_enabled=false`, hoặc là org mặc định | — | `sdk_agent_enabled=true` trên org không mặc định (ADR-013 §2.8) |
| `runner_preflight` | 6 | — | — | — (MANUAL: đính kèm đầu ra `sudo deploy/runner/preflight.sh` cho user Linux của org) |
| `harness_two_org` | 7 | — | — | — (MANUAL: đính kèm CI run id harness 2 org pass trên bản đang chạy) |
| `owner_go` | 8 | — | — | — (MANUAL: đính kèm mục `DECISION_LOG.md` Owner ghi GO cho org) |

## 3. Dùng làm bằng chứng

1. Operator chạy lệnh trên VPS production (chỉ đọc), lưu đầu ra `--json` vào hồ sơ onboarding của org.
2. Mọi mục `FAIL` phải xử lý trước. `WARN` được ghi lý do chấp nhận hoặc xử lý.
3. Các mục `MANUAL` cần bằng chứng ngoài DB như bảng trên. Lệnh **không** tự kiểm các mục này.
4. Lệnh này không thay quyết định GO của Owner; nó chỉ gom bằng chứng.
