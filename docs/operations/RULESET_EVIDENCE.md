# Ruleset Evidence (`scripts/ruleset-evidence.mjs`, P5-10 / G-04)

> Công cụ chỉ đọc (`GET`) thu thập bằng chứng về ruleset và branch protection của một branch trên GitHub, đồng thời kiểm tra chốt bảo mật **"bot / `claude-review` không thay thế được gate của người"**.

## 1. Cách chạy

Yêu cầu: máy có `gh` CLI đã đăng nhập với quyền đọc cấu hình ruleset/branch protection của repo.

```bash
# Bảng Markdown (mặc định --branch main)
node scripts/ruleset-evidence.mjs --repo residoken-wq/aidevteam --branch main

# Hoặc qua pnpm script
pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main

# Xuất JSON
pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main --json
```

Ràng buộc an toàn:
- Tham số `--repo` và `--branch` được kiểm tra bằng regex chặt trước khi đưa vào `argv`.
- Chỉ gọi `gh api --method GET ...` qua `child_process.execFile` với mảng `argv` (`shell: false`).
- Không đọc `.env`, không in token hay header.

## 2. Endpoint GitHub REST API (chỉ `GET`)

| Dữ liệu | Endpoint | Tài liệu GitHub REST chính thức |
|---|---|---|
| Rules áp dụng cho branch | `GET /repos/{owner}/{repo}/rules/branches/{branch}` | https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch |
| Danh sách ruleset | `GET /repos/{owner}/{repo}/rulesets` | https://docs.github.com/en/rest/repos/rules#get-all-repository-rulesets |
| Chi tiết ruleset (`enforcement`, `bypass_actors`, `conditions`, `rules`) | `GET /repos/{owner}/{repo}/rulesets/{ruleset_id}` | https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset |
| Branch protection cổ điển (xử lý `404 Branch not protected`) | `GET /repos/{owner}/{repo}/branches/{branch}/protection` | https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection |

> Trạng thái tài liệu: `UNVERIFIED` trong môi trường offline (R-22 — chưa truy cập trực tiếp `docs.github.com`); cần đối chiếu với output thực tế khi Owner/Claude chạy `gh api` trên repo thật.

## 3. Cách đọc kết quả (`E1`–`E6`)

Mỗi mục trả về `PASS`, `FAIL` hoặc `UNKNOWN`:

| Mã | Nội dung kiểm tra | `PASS` khi |
|---|---|---|
| `E1` | Có ruleset hoặc branch protection đang `active` | Có ít nhất 1 ruleset `active` cho branch hoặc có branch protection |
| `E2` | Bắt buộc PR trước khi merge | Có rule `pull_request` hoặc `required_pull_request_reviews` |
| `E3` | Required status checks | Chứa đủ `ci`, `e2e` (D-2026-12-21-02; `build (api)`/`build (web)` không bắt buộc vì workflow build-image không chạy với PR chỉ sửa tài liệu) |
| `E4` | Chặn force push và chặn xóa branch | Có `non_fast_forward` + `deletion` (hoặc `allow_force_pushes.enabled=false` + `allow_deletions.enabled=false`) |
| `E5` | Không có bypass actor | `bypass_actors` rỗng (không có `Integration`, `DeployKey`, …) và `enforce_admins.enabled=true` (nếu dùng branch protection). Thiếu trường `bypass_actors` hoặc lỗi quyền 403 → **`UNKNOWN`** (không bao giờ ghi `PASS`) |
| `E6` | `claude-review` không thay được gate của người | Không có bypass actor kiểu `Integration` (đặc biệt App ID `6002521`). Nếu `claude-review` có trong required checks, vẫn `PASS` nhưng in cảnh báo rằng check này chỉ là quality check (CLAUDE.md §2-6) |

**Cảnh báo "required check không ghim nguồn":**
- Script in cảnh báo này khi một required check trong ruleset không có `integration_id`, hoặc trong branch protection không có `app_id`.
- Check không ghim nguồn thì mọi app có quyền `checks:write` (kể cả App `conixaicenter`) đều làm nó đạt được bằng cách đăng check trùng tên.
- Cách xử lý: khi tạo ruleset, chọn nguồn **GitHub Actions** cho từng required check.
- Cảnh báo này không đổi kết quả tổng. `main-guard` vẫn chỉ tính check do Actions tạo, nên vẫn phát hiện được trường hợp này sau khi merge.

Kết quả tổng và exit code:
- **`ENFORCED`** (exit `0`): `E1`–`E6` đều `PASS`.
- **`UNVERIFIED`** (exit `1`): không có `FAIL`, nhưng có ít nhất một mục `UNKNOWN`.
- **`NOT_ENFORCED`** (exit `1`): có ít nhất một mục `FAIL`.
- Lỗi tham số hoặc lỗi gọi `gh` → exit `2`.

## 4. Bảng bằng chứng (chạy thật 21/12/2026)

> Claude chạy `node scripts/ruleset-evidence.mjs --repo residoken-wq/aidevteam --branch main` (chỉ `GET`) sau khi Owner bật ruleset `main-protection` (id `30100724`).

| Trường | Giá trị |
|---|---|
| Repo / Branch | `residoken-wq/aidevteam` / `main` |
| Ngày kiểm tra | 21/12/2026 |
| Trạng thái tổng | **`ENFORCED`** |
| E1 (Active ruleset / protection) | PASS: 1 ruleset active, target `~DEFAULT_BRANCH` |
| E2 (Require PR) | PASS: `required_approving_review_count: 0` (D-2026-12-21-02) |
| E3 (Required checks: `ci`, `e2e`) | PASS: `ci`, `e2e` (GitHub Actions), `strict_required_status_checks_policy: true` |
| E4 (Block force push & deletion) | PASS |
| E5 (No bypass actors) | PASS: `bypass_actors: []` |
| E6 (No Integration bypass / `claude-review` warning) | PASS |
| Ghi chú | Ruleset còn bật `require_extra_approval_for_unattributed_changes: true` (mặc định của GitHub; ý nghĩa `UNVERIFIED`, chưa thấy ảnh hưởng). Thử merge bị chặn khi check đỏ: xem `BRANCH_PROTECTION.md` §3 |
