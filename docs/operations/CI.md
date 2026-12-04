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
