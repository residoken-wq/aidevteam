# CI & Build Image — Điều kiện chạy job (D-2026-12-04-01)

> Tài liệu mô tả workflow [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) và [`.github/workflows/build-image.yml`](../../.github/workflows/build-image.yml).

## 1. Khi nào job nào chạy

### Workflow `ci` (`.github/workflows/ci.yml`)

Trigger: `pull_request`, `push` lên `main`, `workflow_dispatch`.

| Job | Điều kiện chạy | Nội dung |
|---|---|---|
| `changes` | Luôn chạy | Checkout `fetch-depth: 0`, chạy [`.github/scripts/changes.sh`](../../.github/scripts/changes.sh) bằng `git diff --name-only <base>...<head>`. Đặt `app=true` nếu đổi `apps/**`, `packages/**`, `tests/e2e/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.nvmrc`, `.github/workflows/ci.yml`, hoặc khi không xác định được diff / chạy `workflow_dispatch` (fail-safe). |
| `ci` | **Luôn chạy** (không bỏ qua) | `gitleaks` toàn bộ lịch sử, kiểm tra file bí mật, deploy/CI script tests (`test_deploy.sh`, `test_smoke.sh`, `test_runner.sh`, `test_offsite_encrypt.sh`, `test_changes_filter.sh`), `pnpm audit --audit-level high`, lint, typecheck, unit test, `openapi:check`, `test:scripts`, integration test, backup/restore test. |
| `e2e` | `needs: changes` và `github.event_name != 'push'` và (job `changes` lỗi — fail-safe — hoặc `app == 'true'` hoặc PR có nhãn `run-e2e` hoặc `workflow_dispatch`) | Browser E2E (`tests/e2e/run-local.sh`). Khi fail chỉ upload `/tmp/e2e-api.log` và `/tmp/e2e-web.log` (7 ngày), không upload trace hay screenshot Playwright. Không chạy lại khi `push` lên `main`. |

### Workflow `build-image` (`.github/workflows/build-image.yml`)

Trigger: `pull_request`, `push` lên `main`, `workflow_dispatch`.

| Sự kiện | Job `discover` | Job `build` |
|---|---|---|
| `pull_request` | Quét `apps/*/Dockerfile` và chạy `.github/scripts/changes.sh --mode image` | Chỉ chạy khi có Dockerfile và đổi `apps/**`, `packages/**`, `deploy/**`, `Dockerfile`, lockfile/workspace (`pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `tsconfig.base.json`), `.github/workflows/build-image.yml`, hoặc lỗi diff (fail-safe). Chỉ build, không push. |
| `push` lên `main` / `workflow_dispatch` | Quét `apps/*/Dockerfile`, luôn đặt `should_build=true` | Chạy khi có Dockerfile: build + push `ghcr.io` theo digest (phục vụ release manifest). |

## 2. Cách ép chạy E2E thủ công

Khi PR chỉ sửa tài liệu/cấu hình (`app=false`) nhưng vẫn muốn chạy `e2e`:
1. Gắn nhãn **`run-e2e`** vào PR. Gắn nhãn **không** tự kích hoạt CI (workflow chỉ nghe `opened`/`synchronize`/`reopened`, để không chạy lại cả job `ci` mỗi lần đổi nhãn): nhãn có hiệu lực ở lần push kế tiếp, hoặc bấm **Re-run all jobs** trên lần chạy mới nhất.
2. Hoặc vào GitHub Actions → workflow **ci** → **Run workflow** (`workflow_dispatch`).

## 3. Hành vi khi job bị bỏ qua bởi `if:` (Required Status Checks)

- Theo tài liệu GitHub Docs — [Troubleshooting required status checks § Handling skipped but required checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks#handling-skipped-but-required-checks):
  - Khác với bộ lọc path ở cấp workflow (`on.pull_request.paths` — khiến workflow không tạo check run nào và làm required check bị treo ở trạng thái `Pending`), khi **job** bị bỏ qua bằng điều kiện `if:` ở cấp job, GitHub báo trạng thái là `skipped` / được tính là đạt (`Success`) cho required status check và không chặn merge PR.
  - **Lưu ý bảo mật:** job `ci` (chứa mọi gate kiểm tra mã và bảo mật) **không** có điều kiện bỏ qua, nên luôn chạy thật trên mọi PR.
- `UNVERIFIED` trên repo thật: trạng thái branch protection trên GitHub hiện là `DEFINED – NOT ENFORCED (plan: free)` (xem [`BRANCH_PROTECTION.md`](./BRANCH_PROTECTION.md)), và chưa đọc trực tiếp trang gốc `docs.github.com` trong môi trường offline (xem `RISKS.md` R-22); cần xác nhận lại hành vi `skipped` trên PR thật sau khi bật branch protection.

## 4. Workflow `main-guard` (`.github/workflows/main-guard.yml`, P5-10 / G-04 phương án 2)

Phát hiện sau khi có `push` lên `main` (chỉ kiểm soát phát hiện, không ngăn được push; xem [`G04_ALTERNATIVES.md`](./G04_ALTERNATIVES.md)). Chạy script [`.github/scripts/main-guard.mjs`](../../.github/scripts/main-guard.mjs) với `GITHUB_TOKEN` (quyền tối thiểu `contents: read`, `pull-requests: read`, `checks: read`), không thêm secret hay action bên thứ ba mới.

### Quy tắc kiểm tra (fail closed → exit 1)

| Mã | Vi phạm khi |
|---|---|
| `R1` | `forced == true` trên push event |
| `R2` | Commit (theo `git rev-list --first-parent <before>..<after>`, hoặc chỉ `after` khi `before` toàn số 0) không gắn với PR đã merge vào `main` (`merged_at != null`, `merge_commit_sha == sha`, `base.ref == "main"`), gồm cả push thẳng từ tài khoản Owner |
| `R3` | `merged_by.type != "User"` hoặc `merged_by.id` không nằm trong `ALLOWED_MERGER_IDS` (`228839459`). Bot hoặc GitHub App merge đều bị đánh dấu vi phạm |
| `R4` | Check run `ci` trên `head.sha` thiếu hoặc run mới nhất có `conclusion != "success"` |
| `R5` | Check run `e2e`, `build (api)`, `build (web)` (nếu có) có run mới nhất với `conclusion` khác `success`/`skipped` (ví dụ `failure`, `cancelled`, `timed_out`, `action_required`, hoặc `null`) |
| `R6` | Check `claude-review` **không** thay thế được `R4` hoặc `R3`: PR có `claude-review` `success` nhưng `ci` fail hoặc bot merge vẫn là vi phạm |

`R4` và `R5` chỉ tính check run do **GitHub Actions** tạo (`app.slug == "github-actions"`). Các app khác có quyền `checks:write`, kể cả App `conixaicenter` của dự án, có thể đăng một check trùng tên `ci` với kết quả `success`. Nếu tính cả những check đó, chúng sẽ che mất `ci` thật đang đỏ. Vì vậy check run `ci` của app khác bị bỏ qua. Nếu PR không có `ci` nào do Actions tạo, guard báo vi phạm `R4`.

### Endpoint GitHub REST API sử dụng (chỉ `GET`)

- `GET /repos/{owner}/{repo}/commits/{commit_sha}/pulls` (`merged_at`, `merge_commit_sha`, `base.ref`, `number`) — https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit
- `GET /repos/{owner}/{repo}/pulls/{pull_number}` (`merged_by.id`, `merged_by.type`, `head.sha`) — https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request
- `GET /repos/{owner}/{repo}/commits/{ref}/check-runs?per_page=100` (`check_runs[].name`, `status`, `conclusion`, `id`, `started_at`, `completed_at`) — https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference

> Lưu ý: Trong môi trường offline (R-22), chưa đối chiếu trực tiếp trang gốc `docs.github.com` và chưa chạy `main-guard` trên sự kiện `push` thật tới `main` (`UNVERIFIED`: cần xác nhận lại ở lần merge PR thật đầu tiên sau khi `main-guard.yml` vào `main`).
