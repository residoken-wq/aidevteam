# Vận hành runner instance theo org trên VPS runner (MO-10 / MO-10b)

> Tài liệu vận hành cho MO-10 (tách runner theo org của ADR-009 §2.3 trên mô hình systemd D6-4d) và MO-10b (mỗi org một user/group Linux riêng).
> Không chứa secret, token hay IP VPS thật.

## 1. Bố cục thư mục, quy tắc đặt tên user Linux và unit systemd

Trên VPS runner dùng chung một bản cài đặt ứng dụng chỉ đọc ở `/opt/aidevteam-runner/current/`, còn mỗi org chạy dưới **một system user/group Linux riêng** (`<org_user>:<org_group>`, không tạo home, shell `/usr/sbin/nologin`) thông qua template `deploy/runner/aidevteam-remote-worker@.service` và drop-in `user.conf`.

### Quy tắc tên user Linux per-org (`org_linux_user`)

Linux giới hạn tên user tối đa **32 ký tự** (`LOGIN_NAME_MAX`), trong khi `<org_slug>` có độ dài 2–63 ký tự (`^[a-z0-9][a-z0-9-]{1,62}$`). Hàm `org_linux_user` trong `deploy/runner/org-user-lib.sh` (dùng chung cho cả `add-org-runner.sh` và `preflight.sh`) tính tên `<org_user>` (và `<org_group>` trùng tên) như sau:

- Nếu độ dài `<org_slug>` **≤ 20** ký tự:
  `aidevrunner-<org_slug>` (tối đa 32 ký tự, khớp trực tiếp `User=aidevrunner-%i` / `Group=aidevrunner-%i` trong unit template).
  Ví dụ: `acme-org` → `aidevrunner-acme-org`.
- Nếu độ dài `<org_slug>` **> 20** ký tự:
  `adr-<prefix>-<hash6>`, trong đó:
  - `hash6` = 6 ký tự hex thường đầu của `SHA-256(<org_slug>)` (không newline cuối, ví dụ `printf '%s' "<org_slug>" | sha256sum | cut -c1-6`);
  - `prefix` = tối đa 21 ký tự đầu của `<org_slug>`, cắt bỏ `-` ở cuối (nếu rỗng thì dùng `org`).
  Tổng độ dài ≤ `4 + 21 + 1 + 6 = 32` ký tự, luôn hợp lệ với `useradd` (`^[a-z_][a-z0-9_-]{0,31}$`) và không bao giờ trùng tiền tố `aidevrunner-`.

Vì systemd template `%i` không thể tự cắt chuỗi và băm SHA-256, `add-org-runner.sh` luôn sinh file drop-in `/etc/systemd/system/aidevteam-remote-worker@<org_slug>.service.d/user.conf` đặt tường minh `User=<org_user>` và `Group=<org_user>`.

| Thành phần | Đường dẫn | Quyền / Chủ sở hữu | Ghi chú |
|---|---|---|---|
| Unit template theo org | `/etc/systemd/system/aidevteam-remote-worker@.service` | `0644 root:root` | `User=aidevrunner-%i`, `Group=aidevrunner-%i`, `SupplementaryGroups=docker`, `ReadWritePaths=/srv/aidevteam-runner/orgs/%i` |
| Drop-in user theo org | `/etc/systemd/system/aidevteam-remote-worker@<org_slug>.service.d/user.conf` | `0644 root:root` | Ghi đè `User=<org_user>` và `Group=<org_user>` theo `org_linux_user` (bắt buộc cho slug > 20 ký tự, đồng nhất cho mọi org) |
| Unit mặc định cũ (D6-4d) | `/etc/systemd/system/aidevteam-remote-worker.service` | `0644 root:root` | Giữ nguyên không xoá cho org mặc định (nếu đang chạy bằng `aidevrunner`) |
| Thư mục cha cho phép traverse | `/srv/aidevteam-runner`, `/srv/aidevteam-runner/orgs`, `/etc/aidevteam-runner`, `/etc/aidevteam-runner/orgs` | `0751` / `0711 root:root` | Bật bit `o+x` (`--x`) để từng `<org_user>` đi qua vào đúng file/thư mục của mình nhưng không liệt kê được org khác (`0711`) |
| Env của org | `/etc/aidevteam-runner/orgs/<org_slug>.env` | `0640 root:<org_user>` | Chỉ `root` và `<org_user>` đọc được; không ghi đè nếu đã tồn tại |
| Token của org | `/etc/aidevteam-runner/orgs/<org_slug>.token` | `0400 <org_user>:<org_user>` | Chỉ `<org_user>` (và `root`) đọc được; script không đọc hay in nội dung |
| Mirror git của org | `/srv/aidevteam-runner/orgs/<org_slug>/repos` | `0750 <org_user>:<org_user>` | Tách rời hoàn toàn ở mức user Linux với các org khác |
| Worktree per-run của org | `/srv/aidevteam-runner/orgs/<org_slug>/worktrees` | `0750 <org_user>:<org_user>` | Xoá sau mỗi run, ghi bằng chứng vào `log` của run |

## 2. Thêm runner instance cho một org

Chạy các bước sau bằng quyền `root` trên VPS runner và máy operator có quyền `admin-cli`:

1. **Kiểm tra thử (`--dry-run`) trước khi ghi xuống đĩa:**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> --concurrency 1 --dry-run
   ```

2. **Tạo user/group riêng, thư mục, drop-in và env per-org (chưa start service):**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> [--label runner-<org_slug>] [--concurrency 1|2] [--global-cap 3]
   ```

   - Script suy ra `<org_user>` bằng `org_linux_user`, tạo user hệ thống bằng `useradd --system --no-create-home --shell /usr/sbin/nologin` nếu chưa có (idempotent).
   - Script từ chối nếu tổng `WORKER_CONCURRENCY` của unit cũ (`/etc/aidevteam-runner/remote-worker.env` nếu có) cộng mọi file `/etc/aidevteam-runner/orgs/*.env` vượt `--global-cap` (mặc định `3`).
   - Nếu `/etc/aidevteam-runner/orgs/<org_slug>.env` đã tồn tại, script giữ nguyên nội dung (không đọc, không ghi đè) và chuẩn hoá quyền `0640 root:<org_user>`.

3. **Tạo credential runner gắn org trên Control Center (MO-04):**

   Token chỉ hiển thị **một lần** ở stdout (DB chỉ lưu SHA-256):

   ```bash
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential create <org_slug> <label> <expires_days 1..90> <github_user_id> --max-concurrency <1|2>
   ```

4. **Ghi token vào `/etc/aidevteam-runner/orgs/<org_slug>.token` (`0400`, owner `<org_user>:<org_user>`):**

   Không dán token trực tiếp trên dòng lệnh để tránh lưu lịch sử shell (xem `<org_user>` từ output bước 2 hoặc `source deploy/runner/org-user-lib.sh && org_linux_user <org_slug>`):

   ```bash
   sudo install -m 0400 -o <org_user> -g <org_user> /dev/null /etc/aidevteam-runner/orgs/<org_slug>.token
   read -rs tok; printf '%s' "$tok" | sudo tee /etc/aidevteam-runner/orgs/<org_slug>.token >/dev/null; unset tok
   ```

5. **Cập nhật `/etc/aidevteam-runner/orgs/<org_slug>.env` và host egress firewall (nếu bật):**

   - Điền `CONTROL_CENTER_URL` (HTTPS), `CODING_TEST_IMAGE` (ghim digest `@sha256:...`), `CODING_TEST_USERNS_UID_BASE` nếu bật sandbox theo `docs/operations/D6_ENABLEMENT.md`.
   - Nếu VPS bật host egress firewall (D6-9), áp dụng rule cho UID của `<org_user>`:

     ```bash
     sudo deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --user <org_user> --apply
     ```

6. **Chạy preflight chỉ đọc theo org:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org <org_slug> [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<digest>]
   ```

   Preflight xác minh:
   - user/group Linux `<org_user>` tồn tại, khác `aidevrunner` và `root`, không trùng với org khác;
   - unit template đặt `User=aidevrunner-%i` / `Group=aidevrunner-%i` và drop-in `user.conf` đặt đúng `User=<org_user>` / `Group=<org_user>` (thuộc `root`, không cho group/other ghi);
   - thư mục org tồn tại với quyền `0750` (`<org_user>:<org_user>`), thư mục cha cho phép traverse an toàn (không world-writable);
   - file token có quyền `0400`, owner/group `<org_user>:<org_user>`, không phải symlink (chỉ `stat`, không đọc nội dung), không cho group/other đọc;
   - file env có quyền `0640` (`root:<org_user>`), đủ khoá và trỏ đúng `/srv/aidevteam-runner/orgs/<org_slug>/{repos,worktrees}` và `/etc/aidevteam-runner/orgs/<org_slug>.token`;
   - trên toàn bộ các org đã cấu hình: không có hai org nào dùng chung thư mục `repos`/`worktrees`, file token, `WORKER_LABEL`, hay user/group Linux; mọi token/env của từng org không bị group/other đọc được;
   - tổng `WORKER_CONCURRENCY` ≤ `--global-cap` (mặc định `3`), và host egress firewall (nếu kiểm) khớp UID của `<org_user>`.

7. **Bật service khi preflight PASS:**

   ```bash
   sudo systemctl enable --now aidevteam-remote-worker@<org_slug>
   ```

## 3. Gỡ / tắt runner instance của một org

1. **Dừng và vô hiệu hoá unit systemd (không xoá dữ liệu):**

   ```bash
   sudo deploy/runner/add-org-runner.sh --remove --org <org_slug>
   ```

   Lệnh này chỉ chạy `systemctl disable --now aidevteam-remote-worker@<org_slug>`; thư mục `/srv/aidevteam-runner/orgs/<org_slug>`, file `.env`, file `.token`, user `<org_user>` và drop-in được giữ nguyên để phục vụ đối soát/khôi phục.

2. **Thu hồi credential trên Control Center ngay lập tức:**

   ```bash
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential list <org_slug>
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential revoke <credential_id> <github_user_id>
   ```

   Mọi request tiếp theo dùng token đã thu hồi sẽ nhận `401`.

3. **Dọn dữ liệu khi offboard vĩnh viễn (tuỳ chọn, làm tay sau khi sao lưu/đối soát):**

   Xoá thủ công `/srv/aidevteam-runner/orgs/<org_slug>`, `/etc/aidevteam-runner/orgs/<org_slug>.env`, `/etc/aidevteam-runner/orgs/<org_slug>.token`, `/etc/systemd/system/aidevteam-remote-worker@<org_slug>.service.d/user.conf`, gỡ rule `host-egress-firewall.sh --user <org_user> --remove` (nếu có) rồi `userdel <org_user>`.

## 4. Chuyển đổi org đang chạy bằng `aidevrunner` sang user riêng (MO-10b)

Áp dụng cho mỗi org đã được cấp phát từ MO-10 (đang chạy dưới user chung `aidevrunner`):

### Các bước chuyển đổi

1. **Xác định `<org_user>` của org (dùng đúng hàm trong repo):**

   ```bash
   ORG=<org_slug>
   ORG_USER="$(bash -c 'source deploy/runner/org-user-lib.sh && org_linux_user "$1"' _ "$ORG")"
   echo "ORG=$ORG -> ORG_USER=$ORG_USER"
   ```

2. **Dừng service của org (để run đang chạy tự drain theo `TimeoutStopSec=1000`):**

   ```bash
   sudo systemctl stop "aidevteam-remote-worker@${ORG}"
   ```

3. **Tạo user Linux riêng, cập nhật unit template + drop-in `user.conf` và giữ nguyên `.env`:**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org "$ORG"
   ```

4. **Chuyển quyền sở hữu dữ liệu, token và env sang `<org_user>`:**

   ```bash
   sudo chown -R "${ORG_USER}:${ORG_USER}" "/srv/aidevteam-runner/orgs/${ORG}"
   sudo chmod 0750 "/srv/aidevteam-runner/orgs/${ORG}" \
     "/srv/aidevteam-runner/orgs/${ORG}/repos" \
     "/srv/aidevteam-runner/orgs/${ORG}/worktrees"
   sudo chown "${ORG_USER}:${ORG_USER}" "/etc/aidevteam-runner/orgs/${ORG}.token"
   sudo chmod 0400 "/etc/aidevteam-runner/orgs/${ORG}.token"
   sudo chown "root:${ORG_USER}" "/etc/aidevteam-runner/orgs/${ORG}.env"
   sudo chmod 0640 "/etc/aidevteam-runner/orgs/${ORG}.env"
   ```

5. **Áp dụng host egress firewall cho `<org_user>` (nếu đang dùng D6-9):**

   ```bash
   sudo deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --user "$ORG_USER" --apply
   ```

6. **Kiểm tra preflight và khởi động lại:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org "$ORG" [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<digest>]
   sudo systemctl start "aidevteam-remote-worker@${ORG}"
   ps -o user:32,group:32,cmd -p "$(systemctl show -p MainPID --value "aidevteam-remote-worker@${ORG}")"
   ```

### Rollback về `aidevrunner` (nếu service không lên hoặc lỗi quyền)

1. Dừng instance đang lỗi:
   `sudo systemctl stop "aidevteam-remote-worker@${ORG}"`
2. Đặt lại drop-in về `aidevrunner`:

   ```bash
   printf '[Service]\nUser=aidevrunner\nGroup=aidevrunner\n' | sudo tee "/etc/systemd/system/aidevteam-remote-worker@${ORG}.service.d/user.conf" >/dev/null
   sudo systemctl daemon-reload
   ```

3. Trả quyền sở hữu về `aidevrunner`:

   ```bash
   sudo chown -R aidevrunner:aidevrunner "/srv/aidevteam-runner/orgs/${ORG}"
   sudo chown aidevrunner:aidevrunner "/etc/aidevteam-runner/orgs/${ORG}.token"
   sudo chmod 0400 "/etc/aidevteam-runner/orgs/${ORG}.token"
   sudo chown root:aidevrunner "/etc/aidevteam-runner/orgs/${ORG}.env"
   sudo chmod 0640 "/etc/aidevteam-runner/orgs/${ORG}.env"
   ```

4. Khởi động lại service:
   `sudo systemctl start "aidevteam-remote-worker@${ORG}"`

## 5. Giới hạn cô lập khi còn `SupplementaryGroups=docker` (Cần Owner chọn)

Việc tách user Linux per-org (MO-10b) chặn **truy cập trực tiếp qua hệ thống tệp host** và `/proc` giữa các org (worker của org A không mở được `.token`, `.env`, `repos`, `worktrees` của org B, và có rule `iptables -m owner --uid-owner` riêng).

Tuy nhiên, **cô lập chưa hoàn toàn khi worker vẫn còn `SupplementaryGroups=docker`:** trên Linux, quyền truy cập Docker daemon socket (`/var/run/docker.sock`) **tương đương quyền `root` trên host**. Nếu tiến trình worker của một org bị chiếm quyền thực thi mã tuỳ ý, nó vẫn có thể gọi Docker API để tạo container mount `/etc/aidevteam-runner/orgs/<org khác>.token` hoặc ghi lên host. Task MO-10b **giữ nguyên** `SupplementaryGroups=docker` để không tự đổi mô hình Docker đang chạy D6-5/D6-7, và đề xuất 2 phương án để Owner quyết định cho bước tiếp theo:

| Phương án | Mô tả | Ưu điểm | Nhược điểm / Việc cần kiểm chứng |
|---|---|---|---|
| **A. Docker rootless theo user** | Chạy `dockerd-rootless.sh` riêng cho từng `<org_user>` với socket riêng (`$XDG_RUNTIME_DIR/docker.sock`); bỏ `SupplementaryGroups=docker` khỏi unit template | Cô lập hoàn toàn daemon Docker, container, image cache và socket giữa các org; loại bỏ quyền tương đương `root` qua `/var/run/docker.sock` | Cần xác minh tương thích giữa `dockerd-rootless` với runtime `runsc` (gVisor), `userns-remap` và `setfacl` (D6-7), cũng như mức tiêu thụ RAM/CPU trên VPS 4 vCPU |
| **B. Socket proxy chỉ cho phép tạo container gVisor** | Giữ 1 Docker daemon trung tâm, đặt proxy đứng trước `/var/run/docker.sock` (xác thực theo UID/socket per-org) chỉ cho phép `POST /containers/create` với `HostConfig.Runtime="runsc"`, `NetworkMode="none"`, `ReadonlyRootfs=true`, chỉ bind-mount đúng `/srv/aidevteam-runner/orgs/<slug>/worktrees/...`; từ chối bind `/etc/aidevteam-runner`, `--privileged`, `--userns=host` | Nhẹ tài nguyên trên VPS 4 vCPU, giữ nguyên cấu hình `runsc` + `userns-remap` D6-5/D6-7 | Cần triển khai và kiểm định bảo mật cho socket proxy (chặn bypass API Docker như `Binds`, `Mounts`, `Devices`, `CapAdd`) |

## 6. Giới hạn đồng thời (Cap) và đo R-36

- **Tầng API (`apps/api/src/runs/run-queue.service.ts`):** giới hạn cứng theo credential (`runner_credentials.max_concurrency` ∈ `1..2`) và toàn VPS (`RUNNER_GLOBAL_MAX_CONCURRENCY`, mặc định `3`) trong cùng transaction claim.
- **Tầng VPS runner:** `add-org-runner.sh` và `preflight.sh --org` từ chối nếu tổng `WORKER_CONCURRENCY` vượt `--global-cap` (mặc định `3`).
- **Dọn worktree có bằng chứng:** `RemoteRunQueue` + `createRemoteCodingRunner` đo dung lượng thư mục worktree trước và sau khi xoá, ghi dòng `worktree_cleanup path=<path> bytes_before=<N> bytes_after=<M> removed=<true|false>` vào `log` của run qua hàm `redact()`.
- **Đo thời gian build/test khi 1, 2, 3 run đồng thời (R-36):**

  ```bash
  # Từ API chỉ đọc (hoặc file JSON xuất từ GET /api/runs):
  deploy/runner/measure-concurrency.sh --runs-json <runs.json>
  deploy/runner/measure-concurrency.sh --api-url https://<domain>/api --cookie-file <cookie.txt>
  # Hoặc từ log có cấu trúc (concurrency=1|2|3 duration_ms=...):
  deploy/runner/measure-concurrency.sh --log-file <runner-bench.log>
  ```

  **Trạng thái đo trên VPS thật:** `NOT RUN` (chưa chạy trên VPS runner thật trong task MO-10 / MO-10b).

## 7. Lệch so với ADR-009

ADR-009 §2.3 mô tả bố trí runner theo Compose project (`aidevteam-runner-<org_slug>`), nhưng triển khai D6-4d thực tế chạy worker trực tiếp trên host bằng systemd (`aidevteam-remote-worker.service`), còn code dự án chạy trong container gVisor do worker khởi tạo. Thực hiện MO-10 / MO-10b giữ nguyên mô hình systemd đang chạy, dẫn tới các điểm lệch sau so với ADR-009 §2.3 (ADR không bị sửa, ghi nhận để Owner quyết):

1. **Systemd template (`aidevteam-remote-worker@.service`) + drop-in `user.conf` thay cho Docker Compose project (`aidevteam-runner-<org_slug>`):**
   Mỗi org là một systemd instance chạy `/opt/aidevteam-runner/current/node .../remote-worker-main.js` dưới user Linux riêng (`<org_user>`), với `EnvironmentFile=/etc/aidevteam-runner/orgs/%i.env` và `ReadWritePaths=/srv/aidevteam-runner/orgs/%i`.
2. **Đường dẫn dữ liệu và token theo quy ước D6-4d:**
   - ADR-009 §2.3 ghi `/srv/runner/<org_slug>/` và `/etc/aidevteam/runner-<org_slug>.token` (`0600`).
   - Thực tế D6-4d đang dùng gốc `/srv/aidevteam-runner/` và `/etc/aidevteam-runner/` với file token quyền `0400` (`<org_user>:<org_user>`), file env quyền `0640` (`root:<org_user>`). MO-10 / MO-10b đặt theo cấu trúc D6-4d: `/srv/aidevteam-runner/orgs/<slug>/{repos,worktrees}`, `/etc/aidevteam-runner/orgs/<slug>.env` (`0640`), `/etc/aidevteam-runner/orgs/<slug>.token` (`0400`).
3. **Docker socket và host egress firewall:**
   ADR-009 §2.3 nêu "Docker network riêng" cho mỗi runner container. Trên mô hình systemd host, các instance của từng org đã tách user Linux riêng và có thể gắn `host-egress-firewall.sh --user <org_user>` riêng, nhưng vẫn dùng chung Docker daemon qua `SupplementaryGroups=docker` (xem giới hạn và 2 phương án ở mục 5). Các container chạy test của repo sản phẩm vẫn tách biệt bằng `--runtime runsc --network none --read-only` (D6-5).

## 8. Owner cần kiểm tra

- Chọn phương án cô lập Docker cho worker (Phương án A: Docker rootless theo user, hoặc Phương án B: socket proxy chỉ cho phép tạo container gVisor) ở mục 5 để bỏ `SupplementaryGroups=docker`.
- Xác nhận chấp nhận 3 điểm lệch so với ADR-009 §2.3 ở mục 7 (giữ mô hình systemd `@.service` + drop-in `user.conf`, đường dẫn `/srv/aidevteam-runner/orgs/<slug>` và `/etc/aidevteam-runner/orgs/<slug>.token` mode `0400`).
- Chạy `deploy/runner/measure-concurrency.sh` trên VPS runner thật khi kích hoạt nhiều org để chốt kết quả đo R-36 (`NOT RUN` ở MO-10 / MO-10b) và xác nhận cap `3` run trên 4 vCPU.
- Bổ sung `bash tests/deploy/test_runner_per_org.sh` vào `.github/workflows/ci.yml` (nếu chưa có) vì task MO-10b không sửa `.github/`.

## 9. Điều kiện trước khi bật `sdk_agent` (ADR-013 §2.1, §2.8, §5)

> **Trạng thái hiện tại:** Mọi cờ giữ tắt (`SDK_AGENT_ENABLED=false` trên cả Control Center lẫn runner; `orgs.sdk_agent_enabled = false`, `orgs.sdk_agent_run_budget_usd_micros = NULL`). Không bật khi chưa hoàn tất toàn bộ các điều kiện dưới đây.

1. **Xác minh SDK-0 trên VPS runner Linux thật (`NOT RUN` ở SDK-0 / SDK-2b):**
   - **SDK-0 mục 3:** chạy được binary `claude` chính thức trong container gVisor (`runsc`) với user không phải `root`, rootfs chỉ đọc và đĩa tạm `/tmp` (không sửa binary, không dùng `--omit=optional` khi cài).
   - **SDK-0 mục 6:** đo RAM đỉnh, thời gian chạy và chi phí thật trên 3 task mẫu để xác nhận biên tài nguyên (trên Windows mới đo được ~358 MB gói + ~190–220 MB RAM tiến trình con ở kịch bản giả).
2. **Owner duyệt riêng trước khi bật:**
   - Bật `sdk_agent` trên production hoặc đổi phạm vi org đều phải có quyết định riêng của Owner trong `docs/governance/DECISION_LOG.md` (ADR-013 §2.1, §2.8).
   - Đã rà soát điều khoản Anthropic (`docs/operations/PROVIDER_COMPLIANCE.md`) trước khi mở cho bất kỳ org nào khác org mặc định (`DEFAULT_BUDGET_ORG`).
3. **Cờ theo org và trần chi phí mỗi run:**
   - Chỉ org được Platform Operator bật `orgs.sdk_agent_enabled = true` và đặt `orgs.sdk_agent_run_budget_usd_micros > 0` mới chạy được (NULL = từ chối fail closed).
   - Ở giai đoạn đầu, Control Center chỉ cho phép org mặc định claim/proxy `sdk_agent` (ADR-013 §2.8).
4. **Cap đồng thời toàn VPS = 1 run `sdk_agent`:**
   - `SDK_AGENT_MAX_CONCURRENCY = 1` trên toàn VPS runner (`apps/api/src/runs/run-queue.service.ts`), và nằm chung trong giới hạn toàn VPS với `remote_coding` (`RUNNER_GLOBAL_MAX_CONCURRENCY`, mặc định `3`).
5. **Dependency và License (`@anthropic-ai/claude-agent-sdk`):**
   - Gói `@anthropic-ai/claude-agent-sdk` được pin chính xác phiên bản `0.3.355` trong `apps/api/package.json` và `pnpm-lock.yaml`, cài đầy đủ optional binary (không dùng `--omit=optional`).
   - **Lý do thêm:** worker `sdk_agent` cần `query()` của SDK để chạy vòng lặp agent nhiều lượt qua LLM proxy của Control Center.
   - **License:** độc quyền của Anthropic (`SEE LICENSE IN README.md` — `© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance`); không sửa binary, không vô hiệu hóa cơ chế xác thực, giữ nguyên `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` và firewall egress.
