# D-6: Chuyển run từ mock sang agent chạy code thật

> **Trạng thái:** `PROPOSED`, chờ Owner review. Căn cứ **D-2026-12-12-07** (Owner duyệt D-6, 12/12/2026):
> - Adapter Claude (P4-10) được nối vào dispatch.
> - Agent chạy trong runner cách ly (P4-06).
> - Được gửi code repo `tdcx` sang Anthropic.
> - Làm từng phần nhỏ, mỗi phần một PR để Owner review.
> - Bật thật trên production cần Owner duyệt riêng.
>
> Tên repo sản phẩm không ghi vào repo public (R-28). Tài liệu này gọi là "repo sản phẩm".

## 1. Hiện trạng (main, 12/12/2026)

| Thành phần | Có gì | Thiếu gì |
|---|---|---|
| Hàng đợi run (P4-02, P4-04, P4-08) | `RunQueue` có claim, lease, heartbeat, reaper, retry, DLQ. `WorkerProcess` (`apps/api/dist/worker-main.js`) gọi `MockRunner` | Runner thật |
| Adapter Claude (P4-10) | `ClaudeCodingAdapter` (và `GeminiCodingAdapter` ở GEM-1) cài chung interface `ProviderAdapter` với `metadata` chỉ đọc, đóng băng (`id`, `provider`, `capabilities: ["propose_patch"]`, `auth`, `license`); `buildCodingAdapterRegistry` kiểm schema, khớp `provider` và capability lúc khởi động (fail closed). `proposePatch` gửi file và task, nhận unified diff (structured output). `verifyCodingPatch` fail closed: chặn tạo, xoá, đổi tên file, binary, `.github/`, `.env*`, `deploy/`, `migrations/`. Ngân sách chung `provider_usage` | Chưa nối vào dispatch. Chưa gọi API thật (`UNVERIFIED`) |
| Worktree (P4-05) | `prepareTaskWorkspace` / `finishTaskWorkspace`: mỗi run một worktree, branch `ai/*`, kiểm ref được bảo vệ không đổi, git chạy với env allowlist | Chưa có bước lấy repo sản phẩm về máy runner |
| Task contract (P3) | `allowedPaths`, `forbiddenPaths`, `testCommands`, acceptance criteria, có bước duyệt | Chưa dùng để chọn file gửi cho agent |
| Runner cách ly (P4-06) | `deploy/compose.runner.yaml` (gVisor, userns-remap, không docker.sock), `deploy/runner-firewall.sh` (egress default deny) | VPS runner `CHƯA CẤU HÌNH`. Kết nối runner ↔ Control Center chưa thiết kế |
| GitHub App `conixaicenter` | Pull requests, Issues, Checks: Read & write. **Contents: Read-only** (D-2026-12-01-06) | Không đẩy được branch |

## 2. Luồng mục tiêu

```text
Task có contract đã duyệt ── dispatch ──▶ run QUEUED
        │
worker (trên VPS runner) claim run
        │
1. Lấy repo sản phẩm (mirror, token installation chỉ đọc)
2. prepareTaskWorkspace → worktree riêng, branch ai/<task>-<slug>
3. Chọn file theo contract.allowedPaths, bỏ forbiddenPaths, tối đa 20 file / 400.000 ký tự
4. ClaudeCodingAdapter.proposePatch (gửi code sang Anthropic, D-6)
5. verifyCodingPatch + kiểm touchedPaths ⊆ allowedPaths, ∉ forbiddenPaths
6. git apply --check, rồi git apply, rồi commit (định danh bot)
7. finishTaskWorkspace: kiểm ref được bảo vệ, lấy headSha
8. (D6-5) chạy contract.testCommands trong sandbox
9. (D6-3) đẩy branch ai/*, mở PR **draft**: người review rồi mới merge
        │
run SUCCEEDED / FAILED, kèm branch, headSha, số dòng patch (không lưu nội dung code vào log)
```

Nguyên tắc giữ nguyên:
- Agent chỉ **đề xuất** patch. Code của agent không bao giờ tự merge; mọi PR đều là draft, có người review (quy tắc 6 của PACE policy).
- Adapter không chạy lệnh. Bước 1–7 không chạy code của repo sản phẩm. `git apply` chạy với hook tắt và env allowlist.
- Bước 8 **có** chạy code của repo sản phẩm, nên bắt buộc chạy trong runner gVisor (P4-06).
- Fail closed ở mọi bước, kể cả khi: ngân sách vượt, model từ chối, patch không hợp lệ, `git apply` lỗi, ref được bảo vệ bị đổi, lease mất.

### Phiên bản cấu hình agent khi run đang chạy (P2-05C)

- Khi run chuyển sang `RUNNING`, `agent_runs.agent_config_version_id` ghi lại phiên bản cấu hình agent tại thời điểm claim. Trong lúc run chạy, cả 4 điểm đọc runtime (`CodingAdapterResolver.runBinding`, `ClaudeCodingAdapter`, `loadCodingRunContext` dùng cho `WorkerRunService` / `CodingRunner`, và `/llm-proxy` `authenticate`) đều lấy `model` và `provider_account_id` từ `agent_config_versions` (join theo `id` và `org_id`), kể cả khi giá trị trong phiên bản là `NULL` (không dùng `COALESCE` fallback sang `agents`). Run cũ chưa có `agent_config_version_id` vẫn đọc từ `agents`.
- **Hệ quả vận hành:** sửa `model` hoặc đổi `provider_account_id` của agent không ảnh hưởng đến run đang chạy (chỉ áp dụng cho run mới hoặc lần claim sau). Các kiểm tra an toàn (`usage_mode`, `license_status`, `archived_at` của tài khoản provider, thu hồi token/secret) vẫn đọc trạng thái hiện tại. Tắt hoặc lưu trữ **agent** chỉ chặn lúc dispatch, không dừng run đang chạy. Muốn dừng ngay hoặc cắt quyền truy cập của run đang chạy thì phải huỷ run hoặc khoá/lưu trữ/chuyển `usage_mode = assisted`/thu hồi secret của tài khoản provider.

## 3. Chia phần (mỗi phần một PR, Owner review)

| ID | Phần | Chạm | Cần Owner trước khi làm |
|---|---|---|---|
| **D6-1** | `CodingRunner`: bước 2–7 trên một repo đã có sẵn ở máy worker. Cờ `CODING_RUNNER_ENABLED` (mặc định `false`, không bật chung với mock). Output schema riêng. Test bằng Claude client giả và repo git tạm | `apps/api/src/runs/**`, `worker-config.ts`, `packages/contracts` | Không (đã có D-6) |
| **D6-2** | Lấy repo sản phẩm: mirror `git fetch` bằng token installation của App (Contents read). Token đưa qua credential helper, không nằm trong argv, env của tiến trình con hay log | `packages/worker-runtime/**`, `apps/api/src/github/**` | Không |
| **D6-3** | Đẩy branch `ai/*` và mở PR draft, gắn với task (`task_pull_requests`) | `apps/api/src/github/**` | Q1 đã duyệt (D-2026-12-12-13); Owner còn phải đổi quyền App trên GitHub |
| **D6-4a** | Worker API `/worker-api/v1`: đăng ký instance, heartbeat, claim (kèm contract đã duyệt), complete. Xác thực bằng token worker (server chỉ lưu SHA-256) | `apps/api/**`, `packages/contracts` | Không (Q3 đã chọn API) |
| **D6-4b** | API theo từng run (mục 3.2) cho runner: (1) cấp token GitHub ngắn hạn chỉ cho repo của run (sync/push); (2) gọi Claude ở Control Center (API key không rời Control Center); (3) mở PR draft ở Control Center | `apps/api/**` | Không |
| **D6-4c** | (mục 3.3) Client worker từ xa: `CodingRunner` dùng Worker API thay cho DB, GitHub App và API key | `apps/api/**` | Không |
| **D6-4d** | (mục 3.5) Triển khai worker trên VPS runner (image có `git`, compose runner, firewall chỉ mở tới Control Center và GitHub) | `deploy/**` | **Có: Q2** |
| **D6-5** | (mục 3.4) Chạy `contract.testCommands` trong container gVisor, ghi kết quả vào run | `packages/worker-runtime/**`, `deploy/**` | Sau D6-4 |
| **D6-6a** | (mục 3.6) Định tuyến run theo loại worker: loại `remote_coding`; Worker API chỉ phát run `remote_coding`, vòng mock chỉ nhận run `mock` | `apps/api/**`, `packages/db` (migration 0046), `packages/contracts`, `apps/web` | Không |
| **D6-6b** | Script kiểm tra trước khi bật (`deploy/runner/preflight.sh`, test `tests/deploy/test_runner_preflight.sh` trong CI) và runbook bật theo nấc 1–4 (`docs/operations/D6_ENABLEMENT.md`) | `deploy/**`, `docs/**`, `.github/workflows/ci.yml` | Không |
| **D6-7** | (mục 3.5) Cấp ACL trên worktree cho container test khi Docker bật `userns-remap` (`CODING_TEST_USERNS_UID_BASE`, `setfacl -P`, fail closed `tests_sandbox_acl_failed`) | `packages/worker-runtime/**`, `apps/api/**`, `deploy/runner/**`, `docs/**` | Kiểm trên VPS thật (`UNVERIFIED`) |
| **D6-8** | (mục 3.6) Chặn dispatch và retry tự động tới worker `remote_coding` (`409 remote_worker_disabled`) khi `WORKER_API_ENABLED` hoặc `WORKER_API_CODING_ENABLED` đang tắt | `apps/api/**`, `apps/web/**`, `docs/**` | Không |
| **D6-9** | (mục 3.5) Allowlist egress cho tiến trình worker trên host VPS runner (`deploy/runner/host-egress-firewall.sh`, kiểm tra chỉ đọc trong `preflight.sh`, allowlist mẫu và tài liệu) | `deploy/runner/**`, `tests/deploy/**`, `docs/**` | Kiểm trên VPS thật (`UNVERIFIED`) |
| **D6-6c** | Bật thật trên production cho repo sản phẩm, theo runbook D6-6b. Không có staging (D-2026-12-02-03), nên bật từng nấc trên production với một task thử | `app.env` trên VPS production và env trên VPS runner (operator) | **Có: Owner duyệt riêng từng nấc (D-6)** |

D6-1 và D6-2 làm được ngay, không cần thêm quyết định. Hai phần này chưa ghi gì ra ngoài: chưa đẩy code lên GitHub, chưa bật trên production.

### 3.1 Worker API (D6-4a)

- **Bật/tắt:** `WORKER_API_ENABLED=true` mới bật; khi tắt, mọi đường dẫn `/worker-api/**` trả 404.
- **Xác thực:** header `Authorization: Bearer <token worker>`.
  - Control Center chỉ lưu SHA-256 của token, trong `WORKER_API_TOKEN_SHA256` (có thể nhiều giá trị để xoay vòng); so sánh constant-time.
  - Không dùng session hay cookie.
- **Thao tác trên run:** mỗi lệnh cần `claimToken` của run. `complete` cần thêm `instanceId` đang giữ lease.
- **Lease:** `WORKER_API_LEASE_MS` (mặc định 120 giây). Heartbeat mỗi 1/3 lease. Lease hết hạn thì reaper hiện có đưa run về hàng đợi hoặc dead letter.
- **Contract:** `claim` chỉ trả contract khi đã duyệt **và** hash trùng bản đã duyệt; nếu không, trả `contract: null` và runner phải fail run.
- **Summary và log** do runner gửi đi qua `redact` và bị cắt độ dài trước khi lưu.
- **Runner không giữ:** credential DB, private key GitHub App, `ANTHROPIC_API_KEY`. Các việc cần những thứ này nằm ở D6-4b.

### 3.2 Dịch vụ theo run (D6-4b)

- **Bật/tắt:** `WORKER_API_CODING_ENABLED=true`, cần thêm `WORKER_API_ENABLED`, `CLAUDE_MANAGER_ENABLED` và GitHub App (`GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`). Phần push/PR cần thêm `WORKER_API_PUBLISH_ENABLED=true`. Khi tắt, ba route dưới đây trả 404 (riêng push/PR trả 403).
- **Điều kiện chung:** token worker hợp lệ; `instanceId` + `claimToken` đang giữ run `RUNNING`; contract đã duyệt và chưa đổi. Org, project và repo lấy từ run, không lấy từ request.
- `POST /worker-api/v1/runs/{runId}/repo-token`:
  - `purpose=fetch` cấp token Contents read;
  - `purpose=push` cấp token Contents write + Pull requests write, **mỗi claim một lần**;
  - token chỉ có quyền trên đúng repo gắn với project; phản hồi có `Cache-Control: no-store`; audit không ghi token.
- `POST /worker-api/v1/runs/{runId}/propose-patch`:
  - chỉ nhận file khớp `allowedPaths` và không khớp `forbiddenPaths`/denylist, tối đa 20 file, không trùng;
  - mô tả task do Control Center dựng từ contract, runner không gửi;
  - gọi Claude ở Control Center, dùng chung ngân sách tháng; **mỗi claim một lần**; `touchedPaths` phải nằm trong các file đã gửi;
  - route này nhận body JSON tới 2 MiB; các route khác giữ giới hạn mặc định.
- `POST /worker-api/v1/runs/{runId}/pull-request`:
  - branch phải đúng tên do run quyết định (`ai/t<n>-<slug>-<12 hex>`);
  - chỉ mở PR **draft**, không bao giờ merge; mỗi claim một lần;
  - sau khi mở, Control Center đọc lại PR. Nếu `head.sha` khác commit runner báo thì trả 409 `pull_request_head_mismatch`; PR draft vẫn còn để người kiểm tra.
- **Khác với D6-3 (cần Owner lưu ý, Q5):** ở D6-3 backend tự đẩy branch. Ở D6-4b, runner nhận token có quyền ghi trong tối đa 1 giờ. Nếu runner bị chiếm, token này đẩy được lên **mọi** branch của repo sản phẩm, kể cả `main` nếu `main` chưa được bảo vệ. Cách giảm:
  - giữ `WORKER_API_PUBLISH_ENABLED=false` cho tới khi repo sản phẩm có ruleset cho `main` (bắt buộc PR, không cho App bypass);
  - token chỉ cấp cho một repo, mỗi claim một lần, có audit;
  - code dự án chỉ chạy trong container gVisor không có mạng và không thấy token (D6-5).

### 3.3 Worker từ xa (D6-4c)

- **Chạy:** `node dist/remote-worker-main.js` (`pnpm --filter @aidevteam/api start:remote-worker`), trên VPS runner.
- **Cấu hình** (không có `DATABASE_URL`, key GitHub App hay `ANTHROPIC_API_KEY`):

  | Biến | Ý nghĩa |
  |---|---|
  | `CONTROL_CENTER_URL` | URL Control Center; bắt buộc `https` (chỉ cho `http` với loopback) |
  | `WORKER_API_TOKEN_FILE` | Đường dẫn tuyệt đối tới file chứa token worker. Token không đặt trong biến môi trường, để process con không thừa hưởng |
  | `WORKER_LABEL`, `WORKER_CONCURRENCY` | Nhãn (mặc định `runner`), số run song song 1..8 (mặc định 1) |
  | `RUNNER_TIMEOUT_MS` | 300000..3600000, mặc định 900000 |
  | `CODING_RUNNER_REPO_ROOT`, `CODING_RUNNER_WORKTREE_ROOT` | Hai thư mục tuyệt đối, tách rời |
  | `WORKER_REMOTE_PUBLISH_ENABLED` | `true` thì đẩy branch và mở PR draft (Control Center cũng phải bật `WORKER_API_PUBLISH_ENABLED`, D-2026-12-12-15) |

- **Cách làm:**
  - dùng lại vòng lặp `WorkerProcess`; hàng đợi là `RemoteRunQueue`, gọi Worker API thay cho PostgreSQL;
  - dùng lại `CodingRunner` của D6-1. Context lấy từ payload `claim`. Mirror repo dùng token `fetch`; patch do Control Center gọi Claude; publish dùng token `push` rồi gọi `pull-request`;
  - lease và heartbeat lấy theo phản hồi `register`. Heartbeat nhận 410 thì mọi run đang giữ coi như mất, kết quả bị bỏ;
  - client không theo redirect. Lỗi chỉ mang mã ngắn (`worker_api_409_run_not_held`), không chứa token.
- **Chưa làm:** đóng gói và triển khai trên VPS runner (D6-4d, chờ Q2).

### 3.4 Chạy test trong gVisor (D6-5)

- **Khi nào:** sau khi patch đã được commit lên branch của run và trước khi publish. Mỗi lệnh trong `contract.testCommands` chạy trong một container riêng; tổng thời gian của mọi lệnh bị giới hạn.
- **Container** (cùng chuẩn với `deploy/compose.runner.yaml`):
  - `docker run --rm --runtime runsc`, user `10001:10001`, `--read-only`, `--cap-drop ALL`, `no-new-privileges`;
  - giới hạn pids/memory/cpus; `/tmp` là tmpfs `noexec`;
  - chỉ mount worktree của run vào `/workspace`; không mount `docker.sock` hay thư mục `.git` của repo;
  - argv của lệnh truyền thẳng, không qua shell. Phần tử đầu là `--entrypoint`.
- **Mạng:** mặc định `--network none`. Có thể dùng một network có tên và được `deploy/runner-firewall.sh` chặn egress (ví dụ để cài dependency). Không cho `host`, `bridge`, `default`.
- **Docker CLI** chỉ nhận các biến môi trường `PATH`, `HOME`, `DOCKER_HOST`, `DOCKER_CONFIG`. Token worker nằm trong file, không nằm trong env, nên container không thấy.
- **Kết quả:**
  - test pass: summary ghi `N test command(s) passed`, rồi mới publish;
  - test fail hoặc hết giờ: run `FAILED` với `tests_failed: command i exit n — <500 ký tự cuối output>`. Output đã bỏ ký tự điều khiển và qua `redact`. **Không** push, không mở PR; commit chỉ nằm ở mirror trên VPS runner;
  - contract có `testCommands` mà worker không bật sandbox (worker trên VPS production): **không chạy test, không publish**. Summary ghi `not run (no sandbox)`.
- **Cấu hình** (chỉ worker từ xa):

  | Biến | Mặc định |
  |---|---|
  | `CODING_TEST_SANDBOX_ENABLED` | `false` |
  | `CODING_TEST_IMAGE` | bắt buộc khi bật; phải ghim digest `@sha256:` |
  | `CODING_TEST_NETWORK` | `none` |
  | `CODING_TEST_TIMEOUT_MS` | 600000 (tổng cho một run); `RUNNER_TIMEOUT_MS` phải ≥ giá trị này + 300000 |
  | `CODING_TEST_MEMORY`, `CODING_TEST_CPUS`, `CODING_TEST_PIDS_LIMIT` | `2g`, `2`, `256` |
  | `CODING_TEST_USERNS_UID_BASE` | không đặt (`null`); chỉ đặt khi sandbox bật và Docker bật `userns-remap` (gốc subuid từ `/etc/subuid`) |

- **Chưa kiểm chứng (UNVERIFIED):** chưa chạy với Docker/gVisor thật, vì máy dev không có `runsc` và chưa có VPS runner. Test chỉ kiểm argv và luồng bằng exec giả. Cần làm ở D6-4d:
  - dựng image test (toolchain của dự án);
  - kiểm quyền ghi worktree với `userns-remap` và việc xoá worktree sau khi container đã ghi file;
  - xác nhận `--runtime runsc` thật sự được dùng (checklist mục 4 của `RUNNER_ISOLATION.md`).
- **Lưu ý cho D6-4d:** worker chạy trên **host** VPS runner (đúng đề xuất ở `RUNNER_ISOLATION.md` bước 5) và cần gọi Docker. User được gọi Docker có quyền tương đương root trên VPS runner. Chấp nhận được vì VPS này chỉ giữ token worker và token GitHub ngắn hạn, không giữ secret của Control Center. Code của dự án chỉ chạy trong container `runsc`.

### 3.5 Triển khai worker trên VPS runner (D6-4d)

- **Mô hình:** worker chạy như **service systemd trên host** VPS runner (`deploy/runner/aidevteam-remote-worker.service`), dưới user hệ thống `aidevrunner` thuộc nhóm `docker`. Đây đúng là đề xuất ở `RUNNER_ISOLATION.md` bước 5: agent nằm trên host, chỉ gọi ra ngoài; Control Center không mở kết nối vào VPS runner. Code dự án chỉ chạy trong container `runsc` (D6-5).
- **Cài đặt:** operator chạy `deploy/runner/install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:…` bằng root. Script:
  - kiểm tra `docker`, `git`, `systemctl` và runtime `runsc` đã đăng ký;
  - tạo user `aidevrunner`; tạo thư mục `/srv/aidevteam-runner/{repos,worktrees}` (0750);
  - lấy `/app` và `node` từ **image api do CI build**, ghim theo digest; image này đã có `dist/remote-worker-main.js`. Bản cài nằm ở `/opt/aidevteam-runner/releases/<digest12>`, symlink `current` trỏ tới;
  - cài unit systemd. File env mẫu chỉ được chép khi chưa có, và script **không** đọc file env;
  - **không** chạm vào file token, **không** start service.
- **Unit systemd:** `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, chỉ ghi được `/srv/aidevteam-runner`. SIGTERM để worker chạy nốt các run (`TimeoutStopSec=1000`). Env lấy từ `/etc/aidevteam-runner/remote-worker.env` (mẫu: `deploy/runner/remote-worker.env.example`, không chứa secret). Token nằm ở `/etc/aidevteam-runner/worker-token` (0400).
- **Image test** (`deploy/runner/Dockerfile`): base ghim digest giống image api; có `git` và pnpm `10.34.9` chuẩn bị sẵn (theo `packageManager`); user 10001.
- **Test:** `bash tests/deploy/test_remote_worker.sh` (thêm vào CI): kiểm validation, dry-run, unit và file env mẫu. Unit test bảo đảm file env mẫu parse được bằng chính `loadRemoteWorkerConfig`.
- **Còn mở, cần Owner (Q2, Q6, Q7):**
  1. **Q2** (→ D-2026-12-12-16: Ubuntu; IP giữ ngoài repo public; phiên bản Ubuntu còn `CHƯA CẤU HÌNH`): OS và phiên bản của VPS runner, IP, cấu hình. `node` lấy từ image `bookworm` (glibc). Host cần glibc tương thích, ví dụ Debian 12 hoặc Ubuntu 22.04+ (**UNVERIFIED** cho tới khi biết OS).
  2. **Q6** (→ D-2026-12-12-17: PAT riêng `read:packages`): VPS runner kéo image api từ ghcr bằng gì. Ngoại lệ D-2026-12-02-04 (PAT `read:packages`) **chỉ áp dụng cho VPS production**, nên VPS runner cần một quyết định riêng: dùng token riêng, hoặc chép image qua `docker save`/`load` từ máy được phép kéo.
  3. **Q7** (→ D-2026-12-12-18: CI build `aidevteam-runner`): image test chưa được CI build và đẩy lên registry (`build-image.yml` mới build `apps/*/Dockerfile`). **Đề xuất:** thêm `deploy/runner/Dockerfile` vào workflow để có digest chính thức. Việc này sửa workflow nên cần Owner duyệt.
  4. **Firewall egress của host** cho worker: đã có script D6-9 (`deploy/runner/host-egress-firewall.sh` và mẫu `deploy/runner/host-egress.allow.example`), `UNVERIFIED` trên VPS. Chỉ mở tới Control Center (HTTPS), GitHub (git qua HTTPS, dải IP `git` lấy từ GitHub meta và thay đổi theo thời gian) và DNS resolver nếu dùng tên miền; chặn cứng `169.254.0.0/16` và chặn toàn bộ IPv6 mới của `aidevrunner`. `deploy/runner-firewall.sh` vẫn lọc riêng **container** (`DOCKER-USER`, `INPUT`). Phần `iptables`/`ip6tables` thật, `-m owner --uid-owner` trên kernel VPS, thứ tự với Docker sau reboot và dải IP GitHub còn `UNVERIFIED` trên VPS thật.
  5. **Quyền trên worktree khi bật `userns-remap` (đã làm D6-7, `UNVERIFIED` trên VPS):** unit dùng `UMask=0027`, nên container test (UID trên host = `CODING_TEST_USERNS_UID_BASE` + 10001) không đọc/ghi được worktree nếu không có ACL. D6-7 đã cài phần cấp ACL trước lệnh test đầu tiên: `setfacl -R -P -m` cho toàn bộ file/thư mục hiện có, rồi `setfacl -P -d -m` trên từng thư mục cho cả UID đã remap và UID worker (không theo symlink; fail closed với mã `tests_sandbox_acl_failed`, không chạy container test và không push/mở PR). ACL mặc định giữ quyền `rwX` cho worker nên đường dọn worktree hiện có (`finishTaskWorkspace` / `CodingRunner`) dự kiến vẫn xoá được file do container tạo, nhưng phần `setfacl`, `userns-remap`, `runsc` và dọn worktree vẫn **`UNVERIFIED`** trên VPS thật (chưa có trên máy dev). Giữ `CODING_TEST_SANDBOX_ENABLED=false` cho tới khi kiểm xong trên VPS thật.

### 3.6 Định tuyến run theo loại worker (D6-6a)

- **Lỗi được sửa:**
  - trước D6-6a, `RunQueue.claim` lấy **bất kỳ** run `QUEUED` nào, không xét worker;
  - trên VPS production, `worker-main.js` luôn chạy vòng lặp `WorkerProcess` với `MockRunner`;
  - vì vậy nếu bật worker từ xa, vòng mock trên production có thể giành run thật và đánh dấu xong bằng kết quả giả, hoặc worker từ xa giành run mock.
- **Cách làm:**
  - thêm loại worker `remote_coding` (migration 0046 nới CHECK của `workers.type`; `WORKER_TYPES` trong contracts);
  - `claim` lọc theo `workers.type` của run, mặc định `mock`. Vòng mock trong api, `worker-main` và `CodingRunner` cục bộ không đổi lời gọi, nên chỉ nhận run `mock`;
  - chỉ `POST /worker-api/v1/instances/{id}/claim` truyền `remote_coding`;
  - dispatch (và gate của retry tự động) chấp nhận cả hai loại. Run `remote_coding` nằm `QUEUED` cho tới khi worker từ xa nhận.
- **Giao diện:** form tạo worker có thêm ô chọn loại. Danh sách chọn worker khi dispatch hiện worker `remote_coding` kèm nhãn "(agent code thật)", vì dispatch tới worker này nghĩa là code repo sản phẩm được gửi sang Anthropic (D-6).
- **Rollback migration:** bản down **từ chối** chạy khi còn worker `remote_coding`. Không tự đổi chúng thành `mock`, vì như vậy vòng mock sẽ nhận run thật. Người vận hành phải xử lý các worker này trước.
- **Cổng chặn khi cờ tắt (D6-8):** cả dispatch (`RunDispatchService.dispatchInTransaction`, dùng chung cho `POST .../dispatch` và `POST .../reviews/:reviewId/fix`) lẫn retry tự động (`RunQueue.retryGateFailure`) chỉ cho phép worker `remote_coding` khi `WORKER_API_ENABLED` và `WORKER_API_CODING_ENABLED` cùng bật (`workerApi.enabled === true && workerApi.coding.enabled === true`). Khi tắt một trong hai cờ (nấc 0 hoặc nấc 1), dispatch bị từ chối `409 remote_worker_disabled` (không tạo run, không ghi audit `run.dispatched`), và retry tự động bị bỏ qua với lý do `remote_worker_disabled`. Worker `mock` không bị ảnh hưởng.
- **Chưa làm:** các run `remote_coding` **đã** `QUEUED` trước khi tắt cờ vẫn nằm trong hàng đợi; người vận hành tự hủy khi lui nấc.

## 4. Câu hỏi cho Owner

- **Q1 — Quyền Contents: Read & write cho App `conixaicenter`.** → **Owner duyệt 12/12/2026 (D-2026-12-12-13).** Cần để đẩy branch `ai/*` (D6-3). Ràng buộc đề xuất:
  - backend chỉ đẩy ref `refs/heads/ai/*`, không bao giờ đẩy `main`;
  - repo sản phẩm bật branch protection hoặc ruleset cho `main` (bắt buộc PR, không cho bypass);
  - cấp cho đúng repo sản phẩm, không cấp cho cả 5 repo nếu GitHub cho chọn.

  Đổi quyền App thì GitHub bắt chủ cài đặt chấp nhận lại; việc này Owner làm.
- **Q2 — VPS runner** (P4-06 phương án B) → **Owner trả lời (D-2026-12-12-16): Ubuntu, IP đã cung cấp (giữ ngoài repo public).** thông số, IP, chi phí đang `CHƯA CẤU HÌNH`. Nếu chưa có VPS, có cho D6-1..D6-3 tạm chạy trong service `worker` trên VPS production không? Lý do có thể cho: các bước này không chạy code của repo sản phẩm. **Đề xuất: không.** Giữ đúng D-6 và chờ VPS runner, vì worker trên VPS production chạm chung mạng với DB production.
- **Q3 — Kết nối runner ↔ Control Center.** → **Owner chọn (b) API (D-2026-12-12-14).** Hai phương án:
  - **(a)** worker trên VPS runner nối thẳng PostgreSQL bằng role DB riêng, quyền hẹp, qua mạng riêng (WireGuard);
  - **(b)** worker gọi API Control Center qua HTTPS bằng token worker riêng, không giữ credential DB.

  **Đề xuất (b):** runner chạy code không tin cậy, nên không nên giữ credential DB. Đổi lại phải làm thêm API claim/heartbeat/complete, khoảng 1 PR nữa.
- **Q5 — Token ghi repo nằm ở runner (D6-4b).** → **Owner chọn phương án đề xuất (D-2026-12-12-15).** Theo Q3, runner không nối DB và đẩy branch bằng token cài đặt ngắn hạn do Control Center cấp. Token này ghi được mọi branch của repo trong thời hạn của nó. **Đề xuất:** chỉ bật `WORKER_API_PUBLISH_ENABLED` sau khi Owner bật ruleset bảo vệ `main` trên repo sản phẩm. Phương án khác (runner gửi git bundle về để Control Center tự đẩy) không làm.
- **Q6 — VPS runner kéo image từ ghcr bằng gì (D6-4d).** → **Owner đồng ý đề xuất (D-2026-12-12-17).** PAT `read:packages` theo D-2026-12-02-04 chỉ dành cho VPS production. **Đề xuất:** một PAT classic riêng, chỉ có `read:packages`, có hạn, chỉ lưu trên VPS runner. Nếu không, operator dùng `docker save`/`load` từ máy được phép kéo.
- **Q7 — CI build image test (D6-4d).** → **Owner đồng ý (D-2026-12-12-18).** **Đề xuất:** thêm `deploy/runner/Dockerfile` vào `build-image.yml` để image test có digest chính thức trên ghcr.
- **Q4 — Model và chi phí.** Adapter dùng `claude-opus-5-5`, effort `high`, tối đa 32.000 token output mỗi lần gọi. Ngân sách chung `CLAUDE_MANAGER_MONTHLY_BUDGET_USD=50` (D-2026-12-12-06); vượt thì run fail (`budget_exceeded`). Không đổi gì nếu Owner không có ý kiến khác.

## 5. Rủi ro chính

| Rủi ro | Giảm thiểu |
|---|---|
| Prompt injection từ nội dung task hoặc code repo sản phẩm | Dữ liệu bọc trong `<untrusted_task_data>`, escape. Model chỉ trả JSON patch theo schema. Patch bị kiểm path. Không có tool chạy lệnh |
| Agent sửa file ngoài phạm vi | `touchedPaths` ⊆ file đã gửi ⊆ `allowedPaths`; `forbiddenPaths` và denylist (`.github/`, `.env*`, `deploy/`, `migrations/`) bị chặn hai lớp |
| Lộ token GitHub hoặc API key | Token installation ngắn hạn, qua credential helper; env tiến trình con theo allowlist; log qua `redact` |
| Code của agent vào `main` không qua người | Chỉ đẩy `ai/*`, PR draft, branch protection ở repo sản phẩm (Q1) |
| Chi phí vượt | Reserve ngân sách dưới advisory lock trước khi gọi; vượt thì fail closed |
| Lưu code repo sản phẩm vào DB Control Center | Run chỉ lưu tóm tắt, số file, số dòng patch, branch, SHA. Không lưu nội dung file hay patch |
