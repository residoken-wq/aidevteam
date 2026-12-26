# MO-11: runbook chạy E2E thật (bounded patch → PR nháp)

> Ngày: 24/12/2026 · Task: MO-11a (harness) · Nguồn: kế hoạch `docs/architecture/proposals/MULTI_ORG_UPGRADE_PLAN_v1.1.md` (MO-11, Gate G2), `docs/architecture/REAL_AGENT_RUN.md`, `docs/architecture/STATE_MACHINES.md` §2.
> Harness `scripts/mo11-e2e.mjs` **chưa chạy với hệ thống thật**. Mọi kết quả thật: `UNVERIFIED` cho tới khi operator chạy và đính kèm bằng chứng.

Harness chỉ gọi REST API của Control Center bằng session cookie của người vận hành. Nó **không** duyệt contract, **không** merge, **không** deploy. PR luôn là draft. Harness không tự gây lỗi runner: với kịch bản crash và callback muộn, nó in lệnh để operator chạy tay trên VPS runner rồi quan sát kết quả phía server.

## 1. Điều kiện trước

- **Repo thử:** repo GitHub riêng cho thử nghiệm, tên chứa một trong các từ `test`, `sandbox`, `e2e`, `demo`, `playground`, `scratch`, `pilot` (harness từ chối tên khác). Không dùng repo sản phẩm. Nên bật ruleset cho `main` (bắt buộc PR, không cho App bypass).
- **Org pilot:** org mặc định, cho tới khi MO-10d và onboarding org thứ hai được Owner GO.
- **Project:** chỉ gắn đúng một repo (repo thử). Worker loại `remote_coding`, đang bật, không gắn project khác.
- **Ngân sách:** đặt trần tháng cho org pilot (trang `/budgets`) trước khi chạy. Không có trần thì không chạy.
- **Cờ:** `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED` bật; muốn có PR thì `WORKER_API_PUBLISH_ENABLED` (Control Center) và `WORKER_REMOTE_PUBLISH_ENABLED` (runner) bật, theo `docs/operations/D6_ENABLEMENT.md`.
- **Quyền session:** `task:write`, `dispatch:execute`, `run:read`, `worker:read`, `project:read`; thêm `provider_account:read` để đối soát chi phí (thiếu thì mục chi phí là `UNVERIFIED`). Chọn đúng org trong UI trước (harness từ chối nếu org đang chọn khác `--org`).
- **Cookie:** chép giá trị cookie `__Host-cc_session` từ trình duyệt vào một file, `chmod 600`. Không dán cookie vào chat, issue hay repo. Xoá file sau khi chạy; đăng xuất để thu hồi session.
- **Build:** `pnpm install --frozen-lockfile && pnpm build:packages` (harness dùng `redact` của `@aidevteam/contracts`).

File `--contract` (dữ liệu giả, ví dụ):

```json
{
  "repo": "<owner>/mo11-sandbox",
  "task": { "title": "MO-11 E2E: sửa README", "description": "Task thử, dữ liệu giả" },
  "contract": {
    "objective": "Thêm một dòng vào README.md",
    "acceptanceCriteria": [{ "id": "AC-1", "text": "README.md có dòng mới" }],
    "allowedPaths": ["README.md"],
    "testCommands": [["node", "--version"]]
  }
}
```

`repo` phải trùng `--allow-repo` và trùng repo gắn với project.

## 2. Lệnh theo kịch bản

Phần chung (`$CC` là URL Control Center, https):

```bash
COMMON="--base-url $CC --session-cookie-file ~/mo11.cookie --org default --project <project> \
  --worker <worker_remote_coding> --contract mo11-contract.json --allow-repo <owner>/mo11-sandbox --out ./mo11-out"
```

| Kịch bản | Lệnh | Operator làm gì |
|---|---|---|
| Happy path | `node scripts/mo11-e2e.mjs $COMMON --scenario happy` | Duyệt contract của task trong UI khi harness nhắc |
| Hủy | `node scripts/mo11-e2e.mjs $COMMON --scenario cancel` | Duyệt contract. Harness tự hủy khi run `RUNNING` |
| Crash | `node scripts/mo11-e2e.mjs $COMMON --scenario crash-observe --runner-unit <unit> [--cancel-retries]` | Khi được nhắc: `sudo systemctl kill --signal=SIGKILL <unit>` trên VPS runner |
| Callback muộn | `node scripts/mo11-e2e.mjs $COMMON --scenario late-callback-observe --runner-unit <unit> [--cancel-retries]` | Khi được nhắc: `SIGSTOP`; khi harness báo `INTERRUPTED`: `SIGCONT` |

- `<unit>`: `aidevteam-remote-worker.service` (mặc định) hoặc `aidevteam-remote-worker@<org>` (MO-10b).
- Tuỳ chọn: `--task N` dùng lại task có sẵn (contract phải trùng file), `--timeout-min` (30), `--approval-wait-min` (30), `--observe-min` (3), `--poll-sec` (5), `--json`, `--origin`.
- `lease_expired` là mã được retry tự động, nên sau crash sẽ có run retry `QUEUED`. Muốn chặn retry mở PR, thêm `--cancel-retries` (harness chỉ hủy run có `retryOf` là run đang quan sát).
- Exit code: `0` PASS, `1` FAIL, `2` tham số sai hoặc điều kiện trước không đạt (chưa dispatch gì), `3` UNVERIFIED.

Bằng chứng: `./mo11-out/evidence/<run_id>-<kịch bản>.md` và `.json`. Log và summary đã qua `redact` và bị cắt; giá trị cookie bị xoá khỏi mọi chuỗi. Rà lại bằng mắt trước khi đính kèm vào PR.

## 3. Endpoint harness dùng

| Bước | Endpoint | Nguồn |
|---|---|---|
| Kiểm org, quyền | `GET /auth/me` | `apps/api/src/auth/auth.controller.ts:88` |
| Kiểm worker | `GET /workers/:slug` | `apps/api/src/workers/workers.controller.ts:73` |
| Kiểm repo của project | `GET /projects/:slug/github` | `apps/api/src/github/project-github.controller.ts:103` |
| Tạo task | `POST /projects/:p/tasks` | `apps/api/src/tasks/tasks.controller.ts:76` |
| Đọc task, chuyển `BACKLOG → TODO` | `GET /projects/:p/tasks/:n`, `POST …/transitions` | `apps/api/src/tasks/tasks.controller.ts:68`, `:174` |
| Ghi / đọc contract (chờ người duyệt) | `PUT`, `GET /projects/:p/tasks/:n/contract` | `apps/api/src/tasks/task-contract.controller.ts:106`, `:83` |
| Dispatch | `POST /projects/:p/tasks/:n/dispatch` | `apps/api/src/runs/runs.controller.ts:48` |
| Trạng thái, log run | `GET /runs/:id` | `apps/api/src/runs/runs.controller.ts:202` |
| Hủy run | `POST /runs/:id/cancel` | `apps/api/src/runs/runs.controller.ts:278` |
| Run retry | `GET /projects/:p/tasks/:n/runs` | `apps/api/src/runs/runs.controller.ts:89` |
| PR của task | `GET /projects/:p/tasks/:n/pull-requests` | `apps/api/src/tasks/task-pull-requests.controller.ts:49` |
| Chi phí | `GET /usage`, `GET /budgets` | `apps/api/src/usage-analytics/usage-analytics.controller.ts:21`, `apps/api/src/budgets/budgets.controller.ts:17` |

Harness không gọi `POST …/contract/approve`, không gọi Worker API (`/worker-api/v1/**`).

**Chi phí:** chưa có endpoint REST trả chi phí theo run (`provider_usage.run_id` có từ migration 0057 nhưng không được API trả ra). Harness chụp `/usage` và `/budgets` trước dispatch và sau khi run kết thúc, so delta của hai nguồn: lệch → `FAIL`; đổi tháng giữa hai lần chụp → `UNVERIFIED`. Delta chỉ gán được cho run khi trong lúc chạy không có hoạt động LLM khác của org (harness ghi cột "Gán được cho run này").

## 4. Bằng chứng ứng với T-ID của Gate G2

UAT v1.0 là `SOURCE_MISSING`. Repo không định nghĩa **T10** và **T12** (kế hoạch v1.1 chỉ nhắc tên ở Gate G2). Runbook này không tự đặt nghĩa cho hai mã đó; Owner cần chốt (giống D-2026-12-23-03 cho T01, T02, T08).

| T-ID | Nghĩa trong repo | Kịch bản | Bằng chứng harness ghi |
|---|---|---|---|
| T08 | D-2026-12-23-03: credential runner (thu hồi/hết hạn → 401; giữ lease mà bị thu hồi thì không hoàn tất, lease hết hạn qua reaper; cap 2/org, 3/VPS) | crash-observe, late-callback-observe, happy | Lease hết hạn → `INTERRUPTED` + `lease_expired`; callback muộn không đổi run. Thu hồi/hết hạn credential và cap: **không** có ở harness (đã có test CI ở G1) |
| T10 | Không có trong repo | happy, cancel (đề xuất) | Run ID, trạng thái, head SHA, link PR nháp, log đã redact |
| T12 | Không có trong repo | crash, callback muộn, chi phí (đề xuất) | Như trên, thêm đối soát chi phí |
| T13 | ADR-011 §5: run không push được vào `main` (ruleset) và chỉ tạo PR nháp | happy | PR `draft=true`, `merged=false`, `headSha` khớp summary, branch `ai/*`. Phần ruleset `main`: `UNVERIFIED`, chạy `pnpm ruleset:evidence --repo <owner>/mo11-sandbox --branch main` và đính kèm |

Mục harness không quan sát được (operator có làm đúng bước không, runner có thật sự gửi callback muộn không, runner bỏ kết quả sau hủy) luôn ghi `UNVERIFIED`; đối chiếu bằng `journalctl -u <unit>` trên VPS runner (tìm `worker_api_409_run_not_held` hoặc heartbeat 410).

## 5. Test harness

```bash
pnpm build:packages
node --test scripts/mo11-e2e.test.mjs
```

Test dùng HTTP server giả trên `127.0.0.1`, không gọi mạng ngoài. Test này **chưa** nằm trong `pnpm test:scripts` (sửa `package.json` thuộc danh sách loại trừ tự merge); cần Owner đồng ý thêm vào để CI chạy.

## Owner cần kiểm tra

- Chốt nghĩa T10, T12 (UAT v1.0 `SOURCE_MISSING`).
- Đồng ý thêm `scripts/mo11-e2e.test.mjs` vào `test:scripts` trong `package.json`.
- Repo thử, trần ngân sách org pilot và lịch chạy E2E thật.

## 6. Chuẩn bị Gate G2 sau release 0.13.1 (D-2026-12-26-08)

> Thêm ngày 26/12/2026. Chạy sau khi 0.13.1 (OPS-18 mount thư mục KEK) lên production.

| # | Việc | Ai | Trạng thái |
|---|---|---|---|
| G2-1 | Chọn repo thử (tên theo §1) và bật ruleset cho `main` | Owner | `CHƯA CẤU HÌNH` |
| G2-2 | Đặt trần ngân sách tháng `anthropic` cho org pilot (trang `/budgets`) | Owner | `CHƯA CẤU HÌNH` |
| G2-3 | Cấu hình KEK + WebAuthn trên VPS, đăng ký passkey, rồi **đặt key Anthropic trên UI** cho account của org pilot (`secret_ref` dạng `db:`), không dùng `env:`/`file:` mới | Owner | Chờ 0.13.1 |
| G2-4 | Agent của task thử: `model` trống (dùng mặc định) hoặc nằm trong `CODING_MODEL_ALLOWLIST`, nếu không run fail `model_not_allowed` (AGT-1) | Owner | — |
| G2-5 | Chốt nghĩa T10, T12 (§4) | Owner | Chưa chốt |
| G2-6 | Đồng ý thêm `scripts/mo11-e2e.test.mjs` vào `test:scripts` (§5) | Owner | Chưa duyệt |
| G2-7 | Chạy 4 kịch bản §2, đính kèm bằng chứng `./mo11-out/evidence/` vào PR riêng | Owner chạy, Claude soạn báo cáo | — |

MO-12 và MO-13 vẫn chờ bằng chứng G2 (D-2026-12-25-01).
