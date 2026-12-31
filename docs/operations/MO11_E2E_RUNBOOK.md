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

### Preflight

Trước khi dispatch thật, chạy `--preflight` để kiểm tra điều kiện Gate G2 (G2-1..G2-4) và worker online. Ở chế độ này harness **chỉ gọi GET**, không tạo task, không ghi contract, không dispatch và không ghi file evidence:

```bash
node scripts/mo11-e2e.mjs --preflight \
  --base-url $CC --session-cookie-file ~/mo11.cookie \
  --org default --project <project> \
  [--worker <worker_remote_coding>] [--task <N>] [--agent <slug>] [--allow-repo <owner>/mo11-sandbox] [--json]
```

Có thể truyền kèm `$COMMON --preflight` (các cờ `--scenario`, `--contract`, `--out` được bỏ qua ở chế độ preflight). Ý nghĩa từng dòng trong bảng kết quả (`P1`..`P7`):

| Mã | Mục kiểm tra | Endpoint | Ý nghĩa `PASS` / `FAIL` / `UNVERIFIED` |
|---|---|---|---|
| `P1` | Session hợp lệ, active org khớp `--org` | `GET /auth/me` | `PASS`: session hợp lệ và `activeOrg.slug` khớp `--org`; `FAIL`: cookie lỗi/401 hoặc org đang chọn khác `--org` |
| `P2` | Session có đủ quyền theo §1 | `GET /auth/me` | `PASS`: có đủ 5 quyền `task:write`, `dispatch:execute`, `run:read`, `worker:read`, `project:read`; `FAIL`: thiếu quyền bắt buộc; `UNVERIFIED`: không đọc được danh sách quyền |
| `P3` | Project và repo thử tồn tại (G2-1) | `GET /projects/:slug`, `GET /projects/:slug/github` | `PASS`: project chưa archive, gắn đúng 1 repo active mang tên repo thử (khớp `--allow-repo` nếu truyền); `FAIL`: thiếu project/repo hoặc tên repo không phải repo thử; `UNVERIFIED`: 403. Ruleset `main` kiểm riêng bằng `pnpm ruleset:evidence` |
| `P4` | Provider account `anthropic` đã đặt key dạng `db:` (G2-3) | `GET /provider-accounts` | `PASS`: có account `anthropic` (`approved`, `usageMode=api`) với `secretRefStatus=configured` và `keyHint` khác rỗng (có bản ghi `provider_secrets` dạng `db:`); `FAIL`: thiếu key hoặc `keyHint=null` (`env:`/`file:`); `UNVERIFIED`: 403 (thiếu `provider_account:read`) |
| `P5` | Org có trần ngân sách tháng `anthropic` (G2-2) | `GET /budgets` | `PASS`: `orgBudgets` có mục `anthropic` với `limitUsdMicros > 0` và chưa `exceeded`; `FAIL`: chưa đặt trần hoặc đã vượt trần; `UNVERIFIED`: 403 |
| `P6` | Model của agent hợp lệ theo `GET /agent-models` (G2-4) | `GET /agent-models`, `GET /projects/:p/tasks/:n`, `GET /agents/:slug` hoặc `GET /agents` | `PASS`: task chưa gán agent hoặc `agent.model` trống / nằm trong allowlist của `GET /agent-models`; `FAIL`: model ngoài allowlist hoặc agent disabled/archived; `UNVERIFIED`: 403 |
| `P7` | Có ít nhất 1 worker online cho org | `GET /agents/monitor`, `GET /workers/:slug` hoặc `GET /workers` | `PASS`: `live_instance_count > 0` và có worker `remote_coding` đang bật ở trạng thái `idle`/`running`/`queued`; `FAIL`: không có worker online hoặc worker sai loại/project; `UNVERIFIED`: 403 |

Exit code: `0` tất cả `PASS`, `1` có ít nhất một `FAIL`, `2` tham số sai, `3` không có `FAIL` nhưng còn `UNVERIFIED`.

### Kịch bản chạy E2E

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
| Kiểm project (preflight) | `GET /projects/:slug` | `apps/api/src/projects/projects.controller.ts:97` |
| Kiểm worker | `GET /workers`, `GET /workers/:slug` | `apps/api/src/workers/workers.controller.ts:62`, `:73` |
| Kiểm worker online (preflight) | `GET /agents/monitor` | `apps/api/src/agent-monitor/agent-monitor.controller.ts:17` |
| Kiểm repo của project | `GET /projects/:slug/github` | `apps/api/src/github/project-github.controller.ts:103` |
| Kiểm provider account (preflight) | `GET /provider-accounts` | `apps/api/src/provider-accounts/provider-accounts.controller.ts:90` |
| Kiểm model cho phép & agent (preflight) | `GET /agent-models`, `GET /agents`, `GET /agents/:slug` | `apps/api/src/agents/agent-models.controller.ts:14`, `apps/api/src/agents/agents.controller.ts:75`, `:86` |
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

UAT v1.0 là `SOURCE_MISSING`. Nghĩa của **T10** và **T12** do Owner chốt ngày 31/12/2026 (D-2026-12-31-04), giống cách làm với T01, T02, T08 (D-2026-12-23-03).

| T-ID | Nghĩa trong repo | Kịch bản | Bằng chứng harness ghi |
|---|---|---|---|
| T08 | D-2026-12-23-03: credential runner (thu hồi/hết hạn → 401; giữ lease mà bị thu hồi thì không hoàn tất, lease hết hạn qua reaper; cap 2/org, 3/VPS) | crash-observe, late-callback-observe, happy | Lease hết hạn → `INTERRUPTED` + `lease_expired`; callback muộn không đổi run. Thu hồi/hết hạn credential và cap: **không** có ở harness (đã có test CI ở G1) |
| T10 | D-2026-12-31-04: chạy thành công và huỷ giữa chừng | happy, cancel | Run ID, trạng thái, head SHA, link PR nháp, log đã redact |
| T12 | D-2026-12-31-04: runner crash, callback muộn, đối soát chi phí | crash-observe, late-callback-observe; chi phí ở mọi kịch bản | Như trên, thêm đối soát chi phí |
| T13 | ADR-011 §5: run không push được vào `main` (ruleset) và chỉ tạo PR nháp | happy | PR `draft=true`, `merged=false`, `headSha` khớp summary, branch `ai/*`. Phần ruleset `main`: `UNVERIFIED`, chạy `pnpm ruleset:evidence --repo <owner>/mo11-sandbox --branch main` và đính kèm |

**T10, kịch bản hủy khi run đang chạy test:** runner chỉ biết run bị hủy ở nhịp heartbeat kế tiếp (mặc định 40 giây), sau đó kill rồi xoá container test của đúng run đó. Xác nhận container đã mất bằng lệnh chỉ đọc trên VPS runner, dưới user chạy `<unit>`, khoảng 1–2 phút sau khi hủy: `docker ps -a --filter "name=aidevteam-test-<12 ký tự cuối của run ID>" --format '{{.Names}} {{.Status}}'`. Runner theo org (`aidevteam-remote-worker@<org>`) dùng Docker rootless: phải đặt thêm `DOCKER_HOST=unix:///run/user/<uid>/docker.sock` của user đó, nếu không lệnh hỏi nhầm daemon và luôn trả rỗng. Kỳ vọng: không có dòng nào. Chạy cùng lệnh trước khi hủy để có bằng chứng container đang chạy. Kiểm chứng với Docker/gVisor thật: `UNVERIFIED` cho tới khi chạy bước này.

Mục harness không quan sát được (operator có làm đúng bước không, runner có thật sự gửi callback muộn không, runner bỏ kết quả sau hủy) luôn ghi `UNVERIFIED`; đối chiếu bằng `journalctl -u <unit>` trên VPS runner (tìm `worker_api_409_run_not_held` hoặc heartbeat 410).

## 5. Test harness

```bash
pnpm build:packages
node --test scripts/mo11-e2e.test.mjs
```

Test dùng HTTP server giả trên `127.0.0.1`, không gọi mạng ngoài. Test này đã được thêm vào `test:scripts` trong `package.json` (chờ Owner duyệt merge PR vì chạm `package.json`).

## Owner cần kiểm tra

- Đồng ý thêm `scripts/mo11-e2e.test.mjs` vào `test:scripts` trong `package.json`.
- Repo thử, trần ngân sách org pilot và lịch chạy E2E thật.

## 6. Chuẩn bị Gate G2 sau release 0.13.1 (D-2026-12-26-08)

> Thêm ngày 26/12/2026. Chạy sau khi 0.13.1 (OPS-18 mount thư mục KEK) lên production.

| # | Việc | Ai | Trạng thái |
|---|---|---|---|
| G2-1 | Chọn repo thử (tên theo §1) và bật ruleset cho `main` | Owner | `CHƯA CẤU HÌNH` — kiểm phần project/repo bằng `--preflight` (`P3`), ruleset `main` kiểm bằng `pnpm ruleset:evidence` |
| G2-2 | Đặt trần ngân sách tháng `anthropic` cho org pilot (trang `/budgets`) | Owner | `CHƯA CẤU HÌNH` — kiểm bằng `--preflight` (`P5`) |
| G2-3 | Cấu hình KEK + WebAuthn trên VPS, đăng ký passkey, rồi **đặt key Anthropic trên UI** cho account của org pilot (`secret_ref` dạng `db:`), không dùng `env:`/`file:` mới | Owner | Chờ 0.13.1 — kiểm bằng `--preflight` (`P4`) |
| G2-4 | Agent của task thử: `model` trống (dùng mặc định) hoặc nằm trong `CODING_MODEL_ALLOWLIST`, nếu không run fail `model_not_allowed` (AGT-1) | Owner | kiểm bằng `--preflight` (`P6`) |
| G2-5 | Chốt nghĩa T10, T12 (§4) | Owner | Đã chốt (D-2026-12-31-04) |
| G2-6 | Đồng ý thêm `scripts/mo11-e2e.test.mjs` vào `test:scripts` (§5) | Owner | Chưa duyệt |
| G2-7 | Chạy 4 kịch bản §2, đính kèm bằng chứng `./mo11-out/evidence/` vào PR riêng | Owner chạy, Claude soạn báo cáo | — |

MO-12 và MO-13 vẫn chờ bằng chứng G2 (D-2026-12-25-01).
