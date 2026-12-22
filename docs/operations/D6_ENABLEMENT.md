# D-6: Bật agent code thật theo từng nấc (D6-6)

> **Trạng thái:** `PROPOSED`, chờ Owner review.
> - Runbook này là **D6-6b**. Việc bật thật là **D6-6c**: operator làm tay, **Owner duyệt riêng từng nấc** (D-2026-12-12-07).
> - Claude không bật, không sửa `app.env`, không ghi quyết định thay Owner.
> - Không có staging (D-2026-12-02-03), nên mỗi nấc được bật trên production, với **một task thử** trên repo sản phẩm, và có đường lui riêng.
> - Tên repo sản phẩm và IP của VPS runner không ghi vào repo public (R-28, D-2026-12-12-16).

Thiết kế: `docs/architecture/REAL_AGENT_RUN.md` mục 3.1–3.6. Cài VPS runner: `docs/operations/RUNNER_ISOLATION.md` bước 1–9.

## 1. Điều kiện chung trước nấc 1

| # | Điều kiện | Ai làm | Cách kiểm |
|---|---|---|---|
| C1 | Bản Control Center có D6-4a…D6-6a đã chạy trên production, migration `0046` đã áp dụng | Operator (release theo `RELEASE_POLICY.md`) | `migrate status` không còn pending; tóm tắt `release.sh` |
| C2 | VPS runner đã xong bước 1–8 của `RUNNER_ISOLATION.md` (gVisor, `userns-remap`, firewall container, `docker login` bằng PAT riêng, script cài, **firewall egress host đã áp** ở bước 6, lưu tường lửa, `remote-worker.env` và `preflight.sh`; token tạo ở mục 3 nếu chưa làm ở bước 8), **chưa** start service (bước 9 chỉ chạy khi Owner duyệt nấc 1) | Operator | `preflight.sh` (mục 2) không còn FAIL, trừ hai mục token (chưa tạo) và Control Center (chưa bật) |
| C3 | Host VPS runner ra được Control Center (HTTPS), `github.com` và `ghcr.io`, với **firewall egress host đã áp** (`deploy/runner/host-egress-firewall.sh`, chỉ mở đúng allowlist) | Operator | `preflight.sh` kiểm Control Center và kiểm tra hook/chain firewall egress host (`WARN` khi cờ D-6 tắt, `FAIL` khi bật); GitHub và ghcr kiểm bằng `git ls-remote` và `docker pull` |
| C4 | Ngân sách Claude chung còn đủ (`CLAUDE_MANAGER_MONTHLY_BUDGET_USD`, D-2026-12-12-06) | Owner | Trang chi phí của Control Center |

## 2. Kiểm tra trước mỗi nấc: `preflight.sh`

Trên VPS runner, chạy từ bản checkout repo, như khi chạy `install-remote-worker.sh`:

```bash
sudo deploy/runner/preflight.sh --control-center-url https://<domain Control Center>/api
sudo deploy/runner/preflight.sh --control-center-url https://<domain Control Center>/api \
     --test-image ghcr.io/<owner>/aidevteam-runner@sha256:<digest>      # bắt buộc trước nấc 3
```

- Script chỉ đọc, không ghi, không start gì.
  - Với file token: chỉ xem metadata (mode, chủ sở hữu, kích thước), **không** đọc nội dung.
  - Với file env: chỉ đọc hai khoá cờ `WORKER_REMOTE_PUBLISH_ENABLED`, `CODING_TEST_SANDBOX_ENABLED` và khoá `CODING_TEST_USERNS_UID_BASE` (không in giá trị).
- Exit `0` là đạt, `1` là có mục FAIL, `2` là tham số sai.
- Lưu output (không có secret) làm bằng chứng của nấc.

## 3. Tạo token worker

Làm một lần, trên VPS runner, bằng root. Token không bao giờ hiện ra màn hình; operator chỉ thấy SHA-256 của nó.

```bash
sudo sh -c 'umask 077; openssl rand -hex 32 | tr -d "\n" > /etc/aidevteam-runner/worker-token'
sudo chown aidevrunner /etc/aidevteam-runner/worker-token
sudo chmod 0400 /etc/aidevteam-runner/worker-token
sudo sha256sum /etc/aidevteam-runner/worker-token | cut -d" " -f1    # chỉ in hash
```

- Hash đúng bằng giá trị Control Center so sánh, vì file không có xuống dòng và worker chỉ `trim()` token.
- Operator đặt hash vào `WORKER_API_TOKEN_SHA256` trong `/etc/aidevteam/app.env` trên VPS production.
- Hash không phải secret, nhưng vẫn không cần dán vào chat hay issue.
- **Xoay vòng token:**
  1. tạo token mới;
  2. đặt cả hai hash vào `WORKER_API_TOKEN_SHA256`, cách nhau bởi dấu phẩy;
  3. thay file trên runner, rồi restart worker;
  4. gỡ hash cũ.
- **Credential gắn org (MO-04, thay cho token chung):**
  - Tạo credential cho một org (in token ra stdout **một lần**, DB chỉ lưu SHA-256):
    `node packages/db/dist/admin-cli.js runner credential create <org_slug> <label> <expires_days 1..90> <github_user_id> [--max-concurrency 1|2]`
  - Liệt kê credential của org (chỉ hiện 8 ký tự đầu của hash):
    `node packages/db/dist/admin-cli.js runner credential list <org_slug>`
  - Thu hồi ngay lập tức (401 ở request kế tiếp):
    `node packages/db/dist/admin-cli.js runner credential revoke <credential_id> <github_user_id>`
  - Token chung `WORKER_API_TOKEN_SHA256` chỉ còn được chấp nhận khi đặt kèm `WORKER_API_LEGACY_TOKEN_ORG=<org_slug>` (thiếu biến sẽ trả 401 fail-closed). Giới hạn toàn VPS mặc định `RUNNER_GLOBAL_MAX_CONCURRENCY=3`.

## 4. Các nấc

Mỗi nấc: Owner duyệt → operator đổi cờ → khởi động lại (stack trên VPS production hoặc service trên VPS runner) → kiểm → ghi bằng chứng (mục 6). Không bật hai nấc cùng lúc.

### Nấc 0 — hiện trạng (mọi cờ tắt)

- Control Center: `WORKER_API_ENABLED=false`. Mọi đường dẫn `/worker-api/**` trả 404.
- Dispatch tới worker `remote_coding` bị từ chối `409 remote_worker_disabled` cho tới khi bật cả `WORKER_API_ENABLED` và `WORKER_API_CODING_ENABLED`.
- Runner: service đã cài, chưa start.

### Nấc 1 — Worker API, chưa có việc

| Ở đâu | Cờ |
|---|---|
| Control Center (`app.env`) | `WORKER_API_ENABLED=true`, `WORKER_API_TOKEN_SHA256=<hash>` |
| Runner (`remote-worker.env`) | `CONTROL_CENTER_URL=https://…/api`, `WORKER_REMOTE_PUBLISH_ENABLED=false`, `CODING_TEST_SANDBOX_ENABLED=false` |

- **Bật:** `sudo systemctl enable --now aidevteam-remote-worker`.
- **Kiểm:**
  - `preflight.sh` PASS;
  - `journalctl -u aidevteam-remote-worker` có dòng `remote worker started: instance=… label=… publish=false tests=off`, không có lỗi `worker_api_401_…`;
  - Control Center chưa có trang xem instance. Operator kiểm bảng `worker_instances` (chỉ SELECT `label`, `last_heartbeat_at`): có dòng nhãn `remote:<WORKER_LABEL>`, `last_heartbeat_at` tăng đều.
  - Chưa có worker `remote_coding` nào, nên chưa có run nào được phát. Nếu đã tạo worker `remote_coding`, dispatch tới nó vẫn bị từ chối `409 remote_worker_disabled` cho tới khi bật cả `WORKER_API_ENABLED` và `WORKER_API_CODING_ENABLED`.
- **Lui:** `sudo systemctl stop aidevteam-remote-worker`; `WORKER_API_ENABLED=false`.

### Nấc 2 — agent đề xuất patch, không đẩy, không chạy test

| Ở đâu | Cờ |
|---|---|
| Control Center | thêm `WORKER_API_CODING_ENABLED=true`. Cần sẵn `CLAUDE_MANAGER_ENABLED=true` và GitHub App (`GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_FILE`) |
| Runner | không đổi |

- **Chuẩn bị:**
  - tạo **một** worker loại `remote_coding`, gắn với project của repo sản phẩm (trang Worker, D6-6a);
  - chọn **một** task thử:
    - contract đã duyệt;
    - `allowedPaths` hẹp (ví dụ một thư mục tài liệu);
    - `testCommands` **rỗng**. Nếu có lệnh test mà sandbox chưa bật, worker không chạy test và không publish.
- **Chạy:** dispatch task thử tới worker đó. Danh sách chọn worker ghi "(agent code thật)".
- **Kỳ vọng:**
  - run `SUCCEEDED`, summary có số file và số dòng patch;
  - commit chỉ nằm ở mirror trên VPS runner; **không** có branch hay PR trên GitHub;
  - audit có `worker_api.fetch_token_issued` và `worker_api.patch_proposed`. Riêng `patch_proposed` tối đa một lần cho mỗi claim;
  - chi phí ghi vào `provider_usage`.
- **Kiểm thêm:** dispatch một task có `allowedPaths` không khớp file nào. Kỳ vọng run `FAILED` (fail closed), không gọi Claude.
- **Lui:**
  - archive worker `remote_coding`;
  - `WORKER_API_CODING_ENABLED=false`;
  - huỷ các run `remote_coding` còn `QUEUED` (đã xếp hàng trước khi tắt cờ). Dispatch và retry tự động mới tới `remote_coding` bị chặn `remote_worker_disabled` khi tắt cờ (`REAL_AGENT_RUN.md` §3.6).

### Nấc 3 — chạy test của contract trong gVisor

**Điều kiện (kiểm trên VPS thật):** đã cài cơ chế cấp ACL worktree (D6-7), nhưng `setfacl`, `userns-remap`, `runsc` và việc dọn worktree sau khi container ghi file vẫn **`UNVERIFIED`** trên VPS thật. Chỉ bật nấc này sau khi đã cài gói `acl` trên host, đặt `CODING_TEST_USERNS_UID_BASE` (lấy từ dòng `dockremap` trong `/etc/subuid`), `preflight.sh --test-image …` PASS và kiểm thử thành công với một task thử trên VPS thật.

| Ở đâu | Cờ |
|---|---|
| Runner | `CODING_TEST_SANDBOX_ENABLED=true`, `CODING_TEST_IMAGE=ghcr.io/<owner>/aidevteam-runner@sha256:<digest>` (digest do CI build, D-2026-12-12-18), `CODING_TEST_NETWORK=none`, `CODING_TEST_USERNS_UID_BASE=<gốc subuid từ /etc/subuid>` |

- **Kiểm:**
  - `preflight.sh --test-image …` PASS: gVisor, UID 10001, rootfs chỉ đọc, không có `docker.sock`, không có mạng;
  - checklist mục 4 của `RUNNER_ISOLATION.md` được ghi kết quả thật;
  - task thử có `testCommands`:
    - test pass: summary ghi `N test command(s) passed`;
    - test cố ý fail: run `FAILED` với `tests_failed: …`, không có gì được đẩy.
- **Lui:** `CODING_TEST_SANDBOX_ENABLED=false`, restart worker.

### Nấc 4 — đẩy branch `ai/*` và mở PR **draft**

- **Điều kiện riêng của nấc này:**
  - App `conixaicenter` có quyền Contents: Read & write và chủ cài đặt đã chấp nhận lại (Q1, D-2026-12-12-13);
  - repo sản phẩm có ruleset bảo vệ `main`: bắt buộc PR, không cho App bypass (D-2026-12-12-15);
  - nấc 2 đã chạy ổn.

| Ở đâu | Cờ |
|---|---|
| Control Center | `WORKER_API_PUBLISH_ENABLED=true` |
| Runner | `WORKER_REMOTE_PUBLISH_ENABLED=true` |

- **Kỳ vọng:**
  - PR **draft** trên repo sản phẩm, branch `ai/t<n>-<slug>-<12 hex>`, gắn với task;
  - audit có `worker_api.push_token_issued` và `worker_api.pull_request_requested`, mỗi loại tối đa một lần cho mỗi claim, cùng `worker_api.pull_request_opened`;
  - người review rồi mới merge. Control Center và agent **không bao giờ** merge.
- **Kiểm ruleset:** thử đẩy thẳng lên `main` bằng token của App phải bị GitHub từ chối. Operator làm, bằng chứng là thông báo lỗi.
- **Lui:**
  - tắt hai cờ publish;
  - đóng các PR draft không dùng;
  - xoá các branch `ai/*` thừa trên repo sản phẩm (người làm, sau khi xem).

## 5. Dừng khẩn cấp

| Tình huống | Làm ngay |
|---|---|
| Nghi VPS runner bị chiếm, hoặc token worker bị lộ | 1. `sudo systemctl stop aidevteam-remote-worker`.<br>2. Gỡ hash khỏi `WORKER_API_TOKEN_SHA256`, hoặc đặt `WORKER_API_ENABLED=false`, rồi restart Control Center.<br>3. Token GitHub đã cấp cho runner hết hạn sau tối đa 1 giờ. Xem audit `worker_api.fetch_token_issued` / `worker_api.push_token_issued` để biết run nào, lúc nào.<br>4. Coi là sự cố bảo mật (`OPS_RUNBOOK.md`) |
| Agent tạo PR lạ hoặc đẩy branch lạ | Tắt hai cờ publish. Kiểm ruleset của `main` trên repo sản phẩm. Đóng PR, xoá branch sau khi lưu bằng chứng |
| Chi phí tăng bất thường | `WORKER_API_CODING_ENABLED=false`. Ngân sách chung vẫn chặn cứng khi vượt (`budget_exceeded`) |
| Run kẹt `RUNNING` | Worker dừng thì lease hết hạn; reaper đưa run về hàng đợi hoặc dead letter như hiện nay |

## 6. Bằng chứng mỗi nấc

Ghi vào `docs/releases/` hoặc báo cáo vận hành. Không ghi secret, IP của VPS runner, tên repo sản phẩm hay nội dung code.

- Ngày giờ, nấc, ai duyệt (GitHub user ID số), ai bật.
- Output `preflight.sh` (exit code và tóm tắt).
- Run id của task thử, trạng thái, summary. Với nấc 4: số PR draft trên repo sản phẩm, ghi dạng tham chiếu nội bộ.
- Số dòng audit theo action `worker_api.*`.
- Chi phí của run (từ `provider_usage`).
- Đường lui đã thử hay chưa.

## 7. Mẫu quyết định Owner (Owner tự điền vào `DECISION_LOG.md`)

```text
D-YYYY-MM-DD-NN — D6-6c nấc <1|2|3|4>: <bật|không bật>
Phạm vi: project <slug nội bộ>, worker <slug>, task thử #<n>
Điều kiện đã kiểm: C1..C4 (+ điều kiện riêng của nấc)
Bằng chứng: <đường dẫn báo cáo>
Thời hạn xem lại: <ngày>
```

## 8. Còn mở

- Firewall egress cho **host** VPS runner (D6-9, `deploy/runner/host-egress-firewall.sh` và `preflight.sh`): đã có script nhưng `iptables`/`ip6tables` thật, `-m owner --uid-owner` trên kernel VPS, thứ tự với Docker sau reboot (`netfilter-persistent save`) và dải IP GitHub vẫn **`UNVERIFIED`** trên VPS thật.
- Quyền worktree khi bật `userns-remap` (§3.5 mục 5): đã cài ACL trong D6-7, cần kiểm trên VPS thật (`UNVERIFIED`) trước khi bật nấc 3.
- Các run `remote_coding` **đã** `QUEUED` trước khi tắt cờ vẫn nằm trong hàng đợi, người vận hành tự hủy (việc này không làm trong D6-8; dispatch và retry mới đã bị chặn bằng `remote_worker_disabled` khi thiếu `WORKER_API_ENABLED` hoặc `WORKER_API_CODING_ENABLED`).
- Phiên bản Ubuntu và cấu hình VPS runner: `CHƯA CẤU HÌNH` (D-2026-12-12-16).
