# Vận hành runner instance theo org trên VPS runner (MO-10 / MO-10b / MO-10d)

> Tài liệu vận hành cho MO-10 (tách runner theo org của ADR-009 §2.3 trên mô hình systemd D6-4d), MO-10b (mỗi org một user/group Linux riêng) và MO-10d (Docker rootless theo user của từng org — quyết định Owner **D-2026-12-23-05**).
> Không chứa secret, token hay IP VPS thật.

## 1. Bố cục thư mục, quy tắc đặt tên user Linux, Docker rootless và unit systemd

Trên VPS runner dùng chung một bản cài đặt ứng dụng chỉ đọc ở `/opt/aidevteam-runner/current/`, còn mỗi org chạy dưới **một system user/group Linux riêng** (`<org_user>:<org_group>`, có home riêng để chứa cấu hình và dữ liệu Docker rootless, shell `/usr/sbin/nologin`, **không** thuộc nhóm `docker`) thông qua template `deploy/runner/aidevteam-remote-worker@.service` và drop-in `user.conf`.

### Đối chiếu tài liệu chính thức (MO-10d / MO-10e)

| Chủ đề | Tài liệu chính thức | Điểm đã đối chiếu | Trạng thái trên VPS thật |
|---|---|---|---|
| **Docker rootless** | https://docs.docker.com/engine/security/rootless/ · https://docs.docker.com/engine/security/rootless/#limiting-resources | Cần gói `uidmap` (`newuidmap`/`newgidmap`), dải `/etc/subuid` và `/etc/subgid` ≥ `65536` ID không chồng lấn cho mỗi user; cài qua `dockerd-rootless-setuptool.sh install --force` (tạo `~/.config/systemd/user/docker.service`, đọc `~/.config/docker/daemon.json`); bắt buộc `loginctl enable-linger <user>` để `user@<uid>.service` và daemon chạy bền không cần phiên đăng nhập; socket ở `/run/user/<uid>/docker.sock`, client dùng `DOCKER_HOST=unix:///run/user/<uid>/docker.sock`. Trong rootless, UID `0` trong container ánh xạ tới `<org_uid>`, còn UID `n ≥ 1` ánh xạ tới `subuid_start + (n - 1)` (UID `10001` → `subuid_start + 10000`). Giới hạn tài nguyên ở mức `docker run` (`--memory`, `--cpus`, `--pids-limit`) chỉ có hiệu lực trên **cgroup v2** kèm uỷ quyền systemd (`user@.service.d/delegate.conf` với `Delegate=cpu cpuset io memory pids`), mặc định systemd chỉ delegate `memory` và `pids`. Với user không đăng nhập tương tác, `sudo`/`su` không tự khởi tạo `XDG_RUNTIME_DIR`/`DBUS_SESSION_BUS_ADDRESS` nên cần `user@<uid>.service` và truyền rõ hai biến này (hoặc `machinectl shell`). | `UNVERIFIED` |
| **gVisor (`runsc`) với Docker rootless** | https://gvisor.dev/docs/user_guide/rootless/ · https://gvisor.dev/docs/user_guide/quick_start/docker/ | Tài liệu gVisor xác nhận hỗ trợ thông qua **Method 2 (Caller-Configured Userns)**: Docker rootless (`rootlesskit`/`newuidmap` + `/etc/subuid`) tạo user namespace rồi gọi `runsc` khai báo trong `~/.config/docker/daemon.json`. Cần `runtimeArgs: ["--ignore-cgroups"]` khi user không có quyền ghi trực tiếp host cgroup; hệ quả là **`runsc` không tạo/ghi cgroup cho container**, nên `docker run --memory/--cpus/--pids-limit` không tự áp được trong sandbox; `DirectFS` không hỗ trợ ở chế độ rootless. Mạng container rootless đi qua user-mode stack (`slirp4netns`/`pasta`/`gvisor-tap-vsock`), nhưng D6-5 chạy `--network none` nên container test không có egress mạng. | `UNVERIFIED` |
| **Systemd resource control & slice** | https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html · https://www.freedesktop.org/software/systemd/man/latest/systemd.slice.html · https://www.freedesktop.org/software/systemd/man/latest/user@.service.html | `systemd.resource-control(5)` định nghĩa `MemoryHigh=` (soft throttle/reclaim), `MemoryMax=` (hard limit, kích hoạt OOM killer trong cgroup đó), `MemorySwapMax=` (`0` để không đẩy RAM sang swap), `CPUQuota=` (phần trăm 1 core, vd `200%` = 2 core, hiển thị qua `systemctl show` dưới dạng `CPUQuotaPerSecUSec`), `TasksMax=` (số tiến trình/luồng tối đa), `IOWeight=` (trọng số I/O `1..10000` khi tranh chấp, chưa bật mặc định). Các đơn vị kích thước bộ nhớ dùng hậu tố `K`, `M`, `G`, `T` (cơ số 1024). Theo `systemd.slice(5)` và `user@.service(5)`, mọi tiến trình của `user@<uid>.service` (bao gồm `dockerd-rootless`, `containerd`, `runsc` và container) đều nằm trong `user-<uid>.slice`, cấu hình qua drop-in `[Slice]` tại `/etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf` (UID số). | `UNVERIFIED` (đã đối chiếu tài liệu; chờ kiểm tra chạy thật trên systemd/cgroup v2 của VPS) |
| **Systemd unit specifiers & hardening** | `systemd.unit(5)` · `systemd.exec(5)` (freedesktop.org) | Trong system unit (`/etc/systemd/system/*.service`), specifier **`%U` mở rộng thành UID của system manager (`0`), KHÔNG phải `User=`**. Do đó drop-in `user.conf` phải ghi **UID số tường minh** (`Environment=DOCKER_HOST=unix:///run/user/<uid>/docker.sock`). Ngoài ra `ProtectHome=yes` ẩn hoàn toàn `/run/user` và cấm `BindPaths=`/`ReadWritePaths=` bên dưới, nên template đổi sang **`ProtectHome=tmpfs`** kết hợp `BindPaths=/run/user/<uid>` và `ReadWritePaths=/run/user/<uid>` trong `user.conf`, cùng `[Unit] After=/Requires=user@<uid>.service`. | `UNVERIFIED` (đã đối chiếu tài liệu; chờ kiểm tra chạy thật trên systemd của VPS) |

> **Lưu ý D6-7 (`CODING_TEST_USERNS_UID_BASE`) khi dùng Docker rootless (`UNVERIFIED`):**
> `packages/worker-runtime/src/test-sandbox.ts` hiện tính UID được ánh xạ là `usernsUidBase + 10001` (theo quy ước `userns-remap` rootful). Vì Docker rootless ánh xạ container UID `10001` thành `subuid_start + 10000`, khi bật `CODING_TEST_SANDBOX_ENABLED=true` trên rootless tạm thời cần đặt `CODING_TEST_USERNS_UID_BASE=$((subuid_start - 1))` (hoặc cập nhật worker code ở task riêng sau khi xác minh trên VPS).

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
| Unit template theo org | `/etc/systemd/system/aidevteam-remote-worker@.service` | `0644 root:root` | `User=aidevrunner-%i`, `Group=aidevrunner-%i`, **không** có `SupplementaryGroups=docker`, **không** phụ thuộc system `docker.service`, `ProtectHome=tmpfs`, `ReadWritePaths=/srv/aidevteam-runner/orgs/%i` |
| Drop-in user, socket & giới hạn worker | `/etc/systemd/system/aidevteam-remote-worker@<org_slug>.service.d/user.conf` | `0644 root:root` | Ghi đè `User=<org_user>`, `Group=<org_user>`, `Environment=DOCKER_HOST=unix:///run/user/<uid>/docker.sock`, `BindPaths=/run/user/<uid>`, `ReadWritePaths=/run/user/<uid>`, `[Unit] After=/Requires=user@<uid>.service`, và giới hạn tài nguyên worker (`MemoryHigh`, `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax`) |
| Drop-in giới hạn slice theo org | `/etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf` | `0644 root:root` | Section `[Slice]` đặt `MemoryHigh`, `MemoryMax`, `MemorySwapMax=0`, `CPUQuota`, `TasksMax` bằng UID số (bao trùm `user@<uid>.service`, `dockerd-rootless`, `containerd`, `runsc` và mọi container của org) |
| Dải subuid / subgid theo org | `/etc/subuid`, `/etc/subgid` | `0644 root:root` | Mỗi `<org_user>` được cấp dải riêng `65536` ID (mặc định bắt đầu từ `200000`), không chồng lấn giữa các org hay `dockremap` |
| Home & cấu hình Docker rootless | `/home/<org_user>/.config/docker/daemon.json`, `~/.config/systemd/user/docker.service` | `0700` / `0644 <org_user>:<org_user>` | Khai báo runtime `runsc` với `--ignore-cgroups`; worker bị ẩn `/home` qua `ProtectHome=tmpfs` |
| Socket Docker rootless | `/run/user/<uid>/docker.sock` | `<org_user>:<org_user>` | Quản lý bởi `user@<uid>.service` (`loginctl enable-linger <org_user>`) |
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

   - Script suy ra `<org_user>` bằng `org_linux_user`, tạo user hệ thống bằng `useradd --system --create-home --home-dir /home/<org_user> --shell /usr/sbin/nologin` nếu chưa có (idempotent), **gỡ** user khỏi nhóm `docker` nếu có mặt (`gpasswd -d <org_user> docker`).
   - Script cấp dải `/etc/subuid` và `/etc/subgid` riêng (`65536` ID, mặc định từ `200000`, không chồng lấn giữa các org), bật `loginctl enable-linger <org_user>`, khởi chạy `user@<uid>.service`, gọi `dockerd-rootless-setuptool.sh install --force`, ghi `~/.config/docker/daemon.json` với runtime `runsc` (`--ignore-cgroups`) và kích hoạt `docker.service` user unit.
   - Script ghi drop-in `user.conf` với `User=<org_user>`, `Group=<org_user>`, `DOCKER_HOST=unix:///run/user/<uid>/docker.sock`, `BindPaths=/run/user/<uid>`, `ReadWritePaths=/run/user/<uid>`, và `After=/Requires=user@<uid>.service`.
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

5. **Cập nhật `/etc/aidevteam-runner/orgs/<org_slug>.env`, pull image cho daemon rootless và host egress firewall (nếu bật):**

   - Điền `CONTROL_CENTER_URL` (HTTPS), `CODING_TEST_IMAGE` (ghim digest `@sha256:...`), `CODING_TEST_USERNS_UID_BASE` nếu bật sandbox (xem ghi chú `subuid_start - 1` ở mục 1).
   - **Ảnh hưởng tới firewall egress (D6-9 / `host-egress-firewall.sh --user`):** Với Docker rootless, tiến trình `dockerd-rootless` và `docker pull` chạy bằng **UID của `<org_user>`** (không còn là `root`/system `dockerd`). Do đó:
     - Allowlist truyền vào `host-egress-firewall.sh --user <org_user>` **phải mở `ghcr.io` và CDN blob của GitHub Container Registry (`tcp 443`)** cùng DNS (`udp/tcp 53` nếu dùng hostname), hoặc operator phải pre-pull `CODING_TEST_IMAGE` dưới `<org_user>` trước khi khoá allowlist chặt.
     - Lưu ý hiện tại `host-egress-firewall.sh` dùng chung tên chain `AIDEV-RUNNER-HOST-OUT` cho mọi UID được gắn hook (không chạy `--remove` khi các org khác vẫn đang dùng chain này).
     - Áp dụng rule cho UID của `<org_user>`:

     ```bash
     sudo deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --user <org_user> --apply
     ```

   - Nếu registry cần đăng nhập hoặc muốn pre-pull image cho daemon rootless của `<org_user>` (vì daemon rootless dùng `~/.local/share/docker`, tách biệt hoàn toàn với `/var/lib/docker`):

     ```bash
     # Nếu repo image private (PAT read:packages, D-2026-12-12-17):
     sudo -u <org_user> env HOME=/home/<org_user> DOCKER_HOST=unix:///run/user/<uid>/docker.sock docker login ghcr.io -u <owner> --password-stdin
     sudo -u <org_user> env HOME=/home/<org_user> DOCKER_HOST=unix:///run/user/<uid>/docker.sock docker pull ghcr.io/<owner>/aidevteam-runner@sha256:<digest>
     ```

6. **Chạy preflight chỉ đọc theo org:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org <org_slug> [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<digest>]
   ```

   Preflight xác minh:
   - user/group Linux `<org_user>` tồn tại, khác `aidevrunner` và `root`, **không thuộc nhóm `docker`** (FAIL ngay nếu còn trong nhóm `docker`), không trùng với org khác;
   - `loginctl enable-linger` đã bật cho `<org_user>`, dải `/etc/subuid` và `/etc/subgid` hợp lệ (≥ `65536` ID) và không chồng lấn với org/user khác;
   - socket rootless `/run/user/<uid>/docker.sock` tồn tại và `docker info` qua socket đó xác nhận chế độ `rootless` + runtime `runsc`;
   - unit template đặt `User=aidevrunner-%i` / `Group=aidevrunner-%i`, **không** có `SupplementaryGroups=docker`, không phụ thuộc `docker.service`, `ProtectHome=tmpfs`; drop-in `user.conf` đặt đúng `User=<org_user>`, `Group=<org_user>`, `DOCKER_HOST=unix:///run/user/<uid>/docker.sock` (UID số, không dùng `%U`), `BindPaths`/`ReadWritePaths=/run/user/<uid>` và `After=/Requires=user@<uid>.service`;
   - thư mục org tồn tại với quyền `0750` (`<org_user>:<org_user>`), thư mục cha cho phép traverse an toàn (không world-writable);
   - file token có quyền `0400`, owner/group `<org_user>:<org_user>`, không phải symlink (chỉ `stat`, không đọc nội dung), không cho group/other đọc;
   - file env có quyền `0640` (`root:<org_user>`), đủ khoá và trỏ đúng `/srv/aidevteam-runner/orgs/<org_slug>/{repos,worktrees}` và `/etc/aidevteam-runner/orgs/<org_slug>.token`;
   - trên toàn bộ các org đã cấu hình: không có hai org nào dùng chung thư mục `repos`/`worktrees`, file token, `WORKER_LABEL`, hay user/group Linux, và không org nào thuộc nhóm `docker`; mọi token/env của từng org không bị group/other đọc được;
   - tổng `WORKER_CONCURRENCY` ≤ `--global-cap` (mặc định `3`), host egress firewall khớp UID của `<org_user>`, và khi bật sandbox/`--test-image` có cảnh báo nếu chain `AIDEV-RUNNER-HOST-OUT` chưa có rule `tcp/443` cho rootless pull.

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

## 4b. Chuyển đổi org đang chạy với nhóm `docker` sang Docker rootless per-org (MO-10d)

Áp dụng cho các org đã triển khai từ MO-10b (đang chạy dưới `<org_user>` có `SupplementaryGroups=docker` và `/var/run/docker.sock`):

### Điều kiện chuẩn bị trên VPS runner (làm 1 lần)

```bash
sudo apt-get update && sudo apt-get install -y uidmap dbus-user-session docker-ce-rootless-extras
```

### Các bước chuyển đổi cho từng org

1. **Xác định `<org_user>` và UID của org:**

   ```bash
   ORG=<org_slug>
   ORG_USER="$(bash -c 'source deploy/runner/org-user-lib.sh && org_linux_user "$1"' _ "$ORG")"
   ORG_UID="$(id -u "$ORG_USER")"
   ```

2. **Dừng service của org (drain run đang chạy theo `TimeoutStopSec=1000`):**

   ```bash
   sudo systemctl stop "aidevteam-remote-worker@${ORG}"
   ```

3. **Chạy `add-org-runner.sh` để chuyển sang rootless:**

   Script tự giữ nguyên `.env` và `.token`, tạo home `/home/${ORG_USER}` nếu trước đó tạo với `--no-create-home`, **gỡ** `<org_user>` khỏi nhóm `docker`, cấp dải `/etc/subuid`/`/etc/subgid` không chồng lấn, bật linger, cài daemon rootless + `runsc`, cập nhật unit template và drop-in `user.conf`:

   ```bash
   sudo deploy/runner/add-org-runner.sh --org "$ORG"
   ```

4. **Pull lại `CODING_TEST_IMAGE` vào daemon rootless mới của `<org_user>`:**

   Daemon rootless dùng `~/.local/share/docker`, **không** dùng chung cache image của `/var/lib/docker`:

   ```bash
   # Nếu image private trên ghcr.io, login bằng PAT read:packages dưới user org:
   sudo -u "$ORG_USER" env HOME="/home/$ORG_USER" DOCKER_HOST="unix:///run/user/${ORG_UID}/docker.sock" docker login ghcr.io -u <owner> --password-stdin
   sudo -u "$ORG_USER" env HOME="/home/$ORG_USER" DOCKER_HOST="unix:///run/user/${ORG_UID}/docker.sock" docker pull "ghcr.io/<owner>/aidevteam-runner@sha256:<digest>"
   ```

5. **Cập nhật host egress firewall allowlist (D6-9) & `CODING_TEST_USERNS_UID_BASE` (nếu bật sandbox):**

   - Bổ sung IPv4 của `ghcr.io` + CDN (`tcp 443`) và DNS vào `/etc/aidevteam-runner/host-egress.allow`, rồi áp dụng lại:

     ```bash
     sudo deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --user "$ORG_USER" --apply
     ```

   - Nếu `CODING_TEST_SANDBOX_ENABLED=true`, kiểm tra `subuid_start` trong `/etc/subuid` (`grep "^${ORG_USER}:" /etc/subuid`) và đặt `CODING_TEST_USERNS_UID_BASE=$((subuid_start - 1))` trong `/etc/aidevteam-runner/orgs/${ORG}.env` (`UNVERIFIED` trên VPS thật).

6. **Kiểm tra preflight và khởi động lại:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org "$ORG" --test-image "ghcr.io/<owner>/aidevteam-runner@sha256:<digest>"
   sudo systemctl start "aidevteam-remote-worker@${ORG}"
   ```

### Ước lượng RAM thêm mỗi daemon & lệnh đo cho operator

- **Ước lượng RAM thêm mỗi daemon rootless (`rootlesskit` + `dockerd` + `containerd`):** `UNVERIFIED` cho tới khi đo trên VPS runner thật (dự kiến mỗi org daemon tiêu tốn thêm bộ nhớ nền riêng thay vì dùng chung 1 daemon trung tâm; cần theo dõi tổng RAM trên VPS 4 vCPU khi chạy 2–3 org đồng thời).
- **Lệnh đo thực tế trên VPS cho operator:**

  ```bash
  # RSS/VSZ của tiến trình rootless daemon + worker theo từng org user:
  ps -u "$ORG_USER" -o pid,ppid,rss:10,vsz:10,cmd
  # Tổng quan bộ nhớ host & cgroup user slice:
  free -m
  systemctl status "user@${ORG_UID}.service"
  systemd-cgtop -n 1 --depth=3 "user.slice/user-${ORG_UID}.slice"
  ```

### Rollback từ Docker rootless về nhóm `docker` (nếu rootless/`runsc` lỗi trên VPS)

1. Dừng worker của org:
   `sudo systemctl stop "aidevteam-remote-worker@${ORG}"`
2. Đưa `<org_user>` trở lại nhóm `docker`:
   `sudo usermod -aG docker "$ORG_USER"`
3. Ghi drop-in rollback để gắn lại `SupplementaryGroups=docker`, bỏ `DOCKER_HOST` rootless và phụ thuộc `docker.service` hệ thống:

   ```bash
   cat <<EOF | sudo tee "/etc/systemd/system/aidevteam-remote-worker@${ORG}.service.d/user.conf" >/dev/null
   [Unit]
   After=docker.service
   Requires=docker.service

   [Service]
   User=${ORG_USER}
   Group=${ORG_USER}
   SupplementaryGroups=docker
   Environment=DOCKER_HOST=
   EOF
   sudo systemctl daemon-reload
   ```

4. Nếu đang bật `CODING_TEST_SANDBOX_ENABLED=true`, trả `CODING_TEST_USERNS_UID_BASE` về gốc `dockremap` trong `/etc/subuid` (từ `RUNNER_ISOLATION.md` bước 2).
5. Khởi động lại worker (dùng lại `/var/run/docker.sock`):
   `sudo systemctl start "aidevteam-remote-worker@${ORG}"`

## 4c. Giới hạn tài nguyên theo org (MO-10e)

> **Trạng thái trên VPS thật:** `UNVERIFIED` (mọi hành vi cgroup/OOM/throttle trên VPS cần được operator chạy kiểm chứng bằng hướng dẫn bên dưới).

### Vì sao cần giới hạn ở tầng systemd

Trong cấu hình Docker rootless theo org (MO-10d), gVisor `runsc` được cấu hình với `runtimeArgs: ["--ignore-cgroups"]` theo tài liệu gVisor rootless khi user không có quyền ghi trực tiếp cgroup của host. Hệ quả là **`runsc` không tạo/áp cgroup cho container sandbox**, nên các cờ `docker run --memory/--cpus/--pids-limit` không có hiệu lực cưỡng chế thật trong sandbox.

Để một org không thể dùng hết RAM, CPU hoặc số tiến trình của toàn VPS runner (ảnh hưởng sang các org khác và vượt cap toàn VPS của ADR-009), giới hạn tài nguyên được áp ở **tầng systemd của host** (PID 1 `systemd` quản lý trực tiếp trên cgroup v2) cho cả hai nhóm tiến trình của mỗi org:

1. **Slice của user org (`user-<uid>.slice`):** áp qua `/etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf` (dùng UID số, không dùng specifier). Slice này bao trùm `user@<uid>.service`, `dockerd-rootless`, `containerd`, `runsc` và mọi container của org đó.
2. **Unit worker Node (`aidevteam-remote-worker@<org_slug>.service`):** áp trong drop-in `/etc/systemd/system/aidevteam-remote-worker@<org_slug>.service.d/user.conf`.

Ghi chú về `user@.service.d/delegate.conf`: tài liệu Docker rootless nêu `Delegate=cpu cpuset io memory pids` để `docker run --memory/--cpus` uỷ quyền controller xuống container con. Do `runsc` dùng `--ignore-cgroups`, việc cấp phát slice `user-<uid>.slice` ở tầng systemd root không phụ thuộc vào `runsc` ghi cgroup; tuy nhiên tác động thực tế của cả hai trên VPS cần kiểm chứng (`UNVERIFIED`).

### Tham số, biến môi trường và ngân sách VPS

| Thành phần | Cờ CLI (`add-org-runner.sh`) | Biến môi trường | Mặc định | Định dạng hợp lệ |
|---|---|---|---|---|
| Slice `MemoryMax` | `--org-memory-max` | `ORG_MEMORY_MAX` | `4G` | Số nguyên dương, có thể kèm `K`/`M`/`G`/`T` (cơ số 1024) |
| Slice `MemoryHigh` | `--org-memory-high` | `ORG_MEMORY_HIGH` | `75%` của `ORG_MEMORY_MAX` (vd `3G`) | Như trên, bắt buộc `≤ ORG_MEMORY_MAX` |
| Slice `CPUQuota` | `--org-cpu-quota` | `ORG_CPU_QUOTA` | `200%` | Số nguyên dương kèm `%` (vd `150%`, `200%`) |
| Slice `TasksMax` | `--org-tasks-max` | `ORG_TASKS_MAX` | `1024` | Số nguyên dương (vd `1024`) |
| Worker `MemoryMax` | `--worker-memory-max` | `WORKER_MEMORY_MAX` | `1G` | Số nguyên dương, có thể kèm `K`/`M`/`G`/`T` |
| Worker `MemoryHigh` | `--worker-memory-high` | `WORKER_MEMORY_HIGH` | `75%` của `WORKER_MEMORY_MAX` (vd `768M`) | Như trên, bắt buộc `≤ WORKER_MEMORY_MAX` |
| Worker `CPUQuota` | `--worker-cpu-quota` | `WORKER_CPU_QUOTA` | `100%` | Số nguyên dương kèm `%` |
| Worker `TasksMax` | `--worker-tasks-max` | `WORKER_TASKS_MAX` | `256` | Số nguyên dương |
| Ngân sách RAM VPS | `--vps-memory-budget` | `VPS_MEMORY_BUDGET` | `12G` | Số nguyên dương, có thể kèm `K`/`M`/`G`/`T` |

- `MemorySwapMax=0` được ghi cố định cho cả slice và worker drop-in để ngăn tiến trình đẩy bộ nhớ sang swap gây chậm toàn VPS.
- `IOWeight` (`systemd.resource-control(5)`, `1..10000`) là tuỳ chọn bổ sung nếu sau này phát hiện tranh chấp I/O đĩa giữa các org (chưa đặt mặc định, `UNVERIFIED` nhu cầu trên VPS).
- `add-org-runner.sh` cộng `MemoryMax` của mọi file `user-*.slice.d/50-aidevteam-limits.conf` đã cấp phát (trừ chính org đang cập nhật) với `ORG_MEMORY_MAX` mới; nếu vượt `VPS_MEMORY_BUDGET` sẽ từ chối ngay trước khi ghi bất kỳ file nào. Operator cần chừa thêm RAM ngoài `VPS_MEMORY_BUDGET` cho hệ điều hành, systemd và các unit `aidevteam-remote-worker@*`.

### Cách đặt / đổi giá trị

1. **Xem trước nội dung sẽ ghi bằng `--dry-run`:**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> \
     --org-memory-max 4G --org-cpu-quota 200% --org-tasks-max 1024 \
     --worker-memory-max 1G --vps-memory-budget 12G --dry-run
   ```

2. **Áp dụng hoặc cập nhật giới hạn cho org (idempotent, `add-org-runner.sh` tự chạy `systemctl daemon-reload`):**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> \
     --org-memory-max 2G --org-memory-high 1536M --org-cpu-quota 150% --org-tasks-max 1024
   ```

   Hoặc truyền qua biến môi trường (`ORG_MEMORY_MAX=2G ORG_CPU_QUOTA=150% ...`). Nếu org đã tồn tại, chạy lại `add-org-runner.sh` chỉ cập nhật drop-in giới hạn (giữ nguyên `.env`, `.token`, `subuid`/`subgid` và dữ liệu).

### Cách kiểm tra hiệu lực

1. **Kiểm tra qua preflight chỉ đọc:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org <org_slug>
   ```

   Preflight xác nhận cả `/etc/systemd/system/user-<uid>.slice.d/50-aidevteam-limits.conf` lẫn drop-in của `aidevteam-remote-worker@<org_slug>.service` đều tồn tại, đủ khoá và `systemctl show` trả giá trị hiệu lực không phải `infinity` (với `MemorySwapMax=0`).

2. **Kiểm tra trực tiếp qua `systemctl show` và `systemd-cgtop`:**

   ```bash
   ORG_UID="$(id -u "$(bash -c 'source deploy/runner/org-user-lib.sh && org_linux_user "$1"' _ "<org_slug>")")"
   systemctl show "user-${ORG_UID}.slice" -p MemoryMax -p MemoryHigh -p MemorySwapMax -p CPUQuotaPerSecUSec -p TasksMax
   systemctl show "aidevteam-remote-worker@<org_slug>.service" -p MemoryMax -p MemoryHigh -p MemorySwapMax -p CPUQuotaPerSecUSec -p TasksMax
   systemd-cgtop -n 1 --depth=3 "user.slice/user-${ORG_UID}.slice"
   ```

### Cách test OOM thủ công trên VPS (`UNVERIFIED` cho tới khi operator chạy)

Thực hiện trên VPS thử nghiệm có tối thiểu 2 org (`org-a` và `org-b`) đang ở trạng thái sẵn sàng (khuyên dùng mức giới hạn nhỏ tạm thời cho `org-a`, ví dụ `--org-memory-max 512M`):

1. Đảm bảo `aidevteam-remote-worker@org-b` đang chạy bình thường (hoặc đang chạy một tác vụ nhẹ như `sleep 60` trong container của `org-b`).
2. Chạy một container test trong rootless Docker của `org-a` cố tình cấp phát RAM vượt `MemoryMax` của `user-<uid_a>.slice`:

   ```bash
   ORG_A_UID="$(id -u <org_a_user>)"
   sudo -u <org_a_user> env HOME="/home/<org_a_user>" DOCKER_HOST="unix:///run/user/${ORG_A_UID}/docker.sock" \
     docker run --rm --runtime runsc --network none --read-only --entrypoint node \
     "<CODING_TEST_IMAGE>" -e 'const a=[]; while(true){ a.push(Buffer.alloc(64*1024*1024)); }'
   ```

3. **Kết quả kỳ vọng (`UNVERIFIED` trên VPS):**
   - Kernel OOM killer trong cgroup `user-${ORG_A_UID}.slice` kết thúc tiến trình vượt ngưỡng của `org-a` (kiểm tra `dmesg -T | tail -n 30` hoặc `journalctl -k -n 30` và `systemctl status "user-${ORG_A_UID}.slice"`).
   - Toàn hệ thống host không bị treo, và `aidevteam-remote-worker@org-b` cùng container của `org-b` tiếp tục chạy bình thường (`systemctl is-active aidevteam-remote-worker@org-b`).
4. Sau khi thử xong, đặt lại `ORG_MEMORY_MAX` của `org-a` về giá trị sản xuất bằng `add-org-runner.sh` và kiểm tra lại `preflight.sh --org org-a`.

### Rollback giới hạn tài nguyên

1. Xoá drop-in giới hạn của user slice và các dòng giới hạn trong `user.conf` của worker:

   ```bash
   sudo rm -f "/etc/systemd/system/user-${ORG_UID}.slice.d/50-aidevteam-limits.conf"
   sudo sed -i -E '/^(MemoryHigh|MemoryMax|MemorySwapMax|CPUQuota|TasksMax)=/d' \
     "/etc/systemd/system/aidevteam-remote-worker@${ORG}.service.d/user.conf"
   sudo systemctl daemon-reload
   ```

2. Xác nhận `systemctl show "user-${ORG_UID}.slice" -p MemoryMax -p CPUQuotaPerSecUSec` quay về `infinity` (hoặc giá trị mặc định của hệ thống).

## 4d. Mạng riêng cho container `sdk_agent` (SDK-2d)

> **Trạng thái trên VPS thật:** `UNVERIFIED` (đã đối chiếu tài liệu chính thức; chờ kiểm chứng thực tế trên VPS trước khi bật `SDK_AGENT_ENABLED=true`).

### Vì sao container `sdk_agent` không dùng chung allowlist `AIDEV-RUNNER-HOST-OUT`

Trên Docker rootless (MO-10d), traffic ra ngoài của container đi qua `slirp4netns`/`pasta` (RootlessKit) dưới UID `<org_user>` và không đi qua chain `DOCKER-USER` của Docker rootful. Vì `<org_user>` dùng chung `AIDEV-RUNNER-HOST-OUT` cho worker `git` (tới `github.com`), `docker pull` (`ghcr.io`) và Control Center, nếu container `sdk_agent` gắn bất kỳ mạng Docker nào có egress (ví dụ `sdk_agent_egress` hay `bridge`), code hoặc prompt injection bên trong container `sdk_agent` sẽ chạm được tới các đích trong allowlist chung của `<org_user>` (như `github.com` hay `ghcr.io`).

### Đối chiếu tài liệu chính thức & chọn phương án (SDK-2d)

| Chủ đề | Tài liệu chính thức | Điểm đã đối chiếu | Trạng thái trên VPS thật |
|---|---|---|---|
| **Docker rootless & RootlessKit networking** | https://docs.docker.com/engine/security/rootless/ · https://docs.docker.com/engine/security/rootless/troubleshooting/ · https://github.com/rootless-containers/rootlesskit | Docker rootless dùng user-mode network driver (`slirp4netns`/`pasta`) trong RootlessKit; traffic ra ngoài xuất phát từ tiến trình của user host nên firewall `iptables -m owner --uid-owner` không phân biệt được container `sdk_agent` với worker `git`/`docker pull` cùng UID. | `UNVERIFIED` |
| **gVisor networking (`--network=none`)** | https://gvisor.dev/docs/user_guide/networking/ | gVisor dùng userspace `netstack` hoàn toàn trong Sentry. Khi cấu hình `--network=none`, sandbox bị cắt hoàn toàn khỏi mạng ngoài nhưng vẫn giữ giao diện loopback nội bộ (`127.0.0.1`) trong `netstack` (tách biệt với loopback của host). | `UNVERIFIED` |
| **gVisor host Unix-domain sockets (`--host-uds=open`)** | https://gvisor.dev/docs/user_guide/filesystem/ · `runsc/config/config.go` (`github.com/google/gvisor`) | Mặc định `--host-uds=none` chặn truy cập UDS của host. `--host-uds=open` là mức tối thiểu cho phép mở/kết nối tới socket UDS **đã tồn tại** được bind-mount từ host (không cấp quyền tạo socket mới trên host như `create`/`all`). Trên Linux (`unix(7)`), `sun_path` tối đa 108 byte (107 ký tự + NUL). | `UNVERIFIED` |

Đánh giá 3 phương án:

| Phương án | Mô tả | Kết quả |
|---|---|---|
| **a. `--network none` + relay loopback HTTP → UDS + forwarder trên host** | Container `sdk_agent` chạy `--network none`. Entrypoint `sdk-relay` trong `aidevteam-runner` lắng nghe `127.0.0.1:<port>` và chuyển tiếp qua UDS mount tại `/run/sdk-relay/p.sock` tới forwarder trên host trong tiến trình worker; forwarder chỉ cho phép `POST /llm-proxy/v1/messages` (query rỗng hoặc `beta=true`) tới đúng `CONTROL_CENTER_URL/llm-proxy`. | **ĐÃ CHỌN (SDK-2d, lượt 2)** |
| **b. User Linux thứ hai cho mỗi org (`adra-<slug>`)** | Chạy thêm daemon rootless riêng cho `sdk_agent` để tách UID firewall. | Không chọn (nhân đôi số daemon rootless, RAM nền và unit/subuid trên VPS 4 vCPU) |
| **c. Lọc egress trong network namespace của RootlessKit** | Chèn rule lọc trong user-mode netns của `slirp4netns`/`pasta`. | `UNVERIFIED` độ bền qua restart `docker.service`; phức tạp và kém an toàn hơn `--network none` |

### Cấu trúc triển khai phương án (a)

1. **Image `aidevteam-runner` (`deploy/runner/Dockerfile`, `deploy/runner/sdk-relay-entrypoint.mjs`):**
   - Cài `/usr/local/bin/sdk-relay` (trỏ tới `/opt/sdk-agent/relay-entrypoint.mjs`) và thư mục `/run/sdk-relay` (owner `10001:10001`).
   - Khi khởi chạy container với `--network none`, `sdk-relay` mở HTTP loopback `127.0.0.1:18080` trong `netstack`, chỉ nhận `POST` tới `/v1/messages` hoặc `/llm-proxy/v1/messages` (query rỗng hoặc `beta=true`), ánh xạ sang `/llm-proxy/v1/messages` qua `/run/sdk-relay/p.sock`, rồi spawn `/usr/local/bin/claude` với `ANTHROPIC_BASE_URL=http://127.0.0.1:18080`.
2. **Host forwarder trong tiến trình worker (`packages/worker-runtime/src/sdk-agent/relay.ts`, `apps/api/src/runs/remote/sdk-agent-runner.ts`):**
   - Mỗi run tạo thư mục gốc socket `/run/user/<uid>/sdk-relay` (`0700` thuộc `<org_user>`) và socket riêng `<run16>/p.sock` (tổng độ dài ≤ 107 byte theo giới hạn `sun_path`; file socket `0666` trong thư mục cha `0700` để UID `10001` bên trong gVisor Sentry mở được mà user khác trên host không truy cập được — `UNVERIFIED` trên VPS).
   - Forwarder chỉ chấp nhận `POST /llm-proxy/v1/messages` (query rỗng hoặc `beta=true`), chặn mọi đường dẫn/method/query khác (`404`/`400`), và chuyển tiếp bằng `fetch(..., { redirect: "error" })` tới đúng `proxyBaseUrl` đã cấu hình. Kết thúc/huỷ run → kill container trước rồi đóng và xoá ngay thư mục socket của run.
3. **Cấu hình daemon rootless và env per-org (`deploy/runner/add-org-runner.sh`, `deploy/runner/preflight.sh`):**
   - `~/.config/docker/daemon.json` của `<org_user>` khai báo `"runtimeArgs": ["--ignore-cgroups", "--host-uds=open"]`.
   - `/etc/aidevteam-runner/orgs/<slug>.env` đặt `SDK_AGENT_NETWORK=none`, `SDK_AGENT_RELAY_SOCKET_DIR=/run/user/<uid>/sdk-relay`, `SDK_AGENT_RELAY_PORT=18080`.
   - `sandbox.ts` và `remote-worker-config.ts` **từ chối khởi động (fail closed)** nếu `SDK_AGENT_NETWORK=none` mà thiếu cấu hình relay UDS, hoặc nếu `SDK_AGENT_NETWORK` là `host`/`bridge`/`default`.
   - `preflight.sh --org` khi `SDK_AGENT_ENABLED=true` **FAIL** nếu `SDK_AGENT_NETWORK != none`, thiếu `SDK_AGENT_RELAY_SOCKET_DIR`, thiếu `--host-uds=open` trong `daemon.json`, hoặc hai org trùng thư mục socket.

## 5. Quyết định cô lập Docker cho worker (Đã chọn Phương án A — D-2026-12-23-05)

Việc tách user Linux per-org (MO-10b) chặn **truy cập trực tiếp qua hệ thống tệp host** và `/proc` giữa các org (worker của org A không mở được `.token`, `.env`, `repos`, `worktrees` của org B, và có rule `iptables -m owner --uid-owner` riêng).

Tuy nhiên, ở MO-10b worker vẫn giữ `SupplementaryGroups=docker` (`/var/run/docker.sock` tương đương quyền `root` trên host). Owner đã chọn **Phương án A (D-2026-12-23-05)** và triển khai trong **MO-10d**:

| Phương án | Mô tả | Trạng thái | Lưu ý / Việc cần kiểm chứng trên VPS |
|---|---|---|---|
| **A. Docker rootless theo user** | Chạy `dockerd-rootless.sh` riêng cho từng `<org_user>` với socket riêng (`/run/user/<uid>/docker.sock`); **bỏ** `SupplementaryGroups=docker` khỏi unit template | **ĐÃ CHỌN (D-2026-12-23-05, MO-10d)** | Tài liệu gVisor xác nhận hỗ trợ `runsc` dưới rootless (Method 2). Cần xác minh thực tế trên VPS: `runsc --ignore-cgroups` + giới hạn tài nguyên trên cgroup v2, ánh xạ `CODING_TEST_USERNS_UID_BASE=$((subuid_start - 1))` với `setfacl` (D6-7), và mức tiêu thụ RAM thêm cho mỗi daemon |
| **B. Socket proxy chỉ cho phép tạo container gVisor** | Giữ 1 Docker daemon trung tâm, đặt proxy đứng trước `/var/run/docker.sock` chỉ cho phép `POST /containers/create` với `runsc` | Không chọn (giữ tham khảo) | — |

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
   ADR-009 §2.3 nêu "Docker network riêng" cho mỗi runner container. Trên mô hình systemd host, từ MO-10d mỗi org dùng user Linux riêng, Docker daemon rootless riêng (`/run/user/<uid>/docker.sock`, không còn `SupplementaryGroups=docker`) và gắn `host-egress-firewall.sh --user <org_user>` riêng (bao gồm traffic `docker pull` qua `ghcr.io` do chạy bằng UID của user). Các container chạy test của repo sản phẩm vẫn tách biệt bằng `--runtime runsc --network none --read-only` (D6-5).

## 8. Owner cần kiểm tra

- Xác minh thực tế trên VPS runner với Docker rootless + `runsc` + giới hạn tài nguyên systemd (MO-10d / MO-10e, trạng thái hiện tại `UNVERIFIED`):
  - `preflight.sh --org <slug> --test-image …` PASS trên daemon rootless thật (bao gồm `user-<uid>.slice.d/50-aidevteam-limits.conf` và `systemctl show` trả giá trị không phải `infinity`);
  - kiểm chứng thực tế trên VPS bằng `systemctl show`, `systemd-cgtop` và bài test OOM thủ công ở mục 4c (container của `org-a` cấp phát vượt `MemoryMax` bị kill trong `user-<uid_a>.slice`, `org-b` không bị ảnh hưởng);
  - kiểm chứng `--memory`/`--cpus`/`--pids-limit` vs giới hạn `user-<uid>.slice` trên host cgroup v2 khi `daemon.json` đặt `--ignore-cgroups` cho `runsc`;
  - kiểm chứng D6-7 `setfacl` khi `CODING_TEST_USERNS_UID_BASE=$((subuid_start - 1))` (hoặc quyết định có cần sửa `test-sandbox.ts` hỗ trợ rootless offset riêng ở task sau);
  - đo mức tiêu thụ RAM thực tế mỗi daemon rootless bằng `ps` / `systemd-cgtop` và cập nhật allowlist `host-egress.allow` với IP của `ghcr.io` + CDN.
- Xác nhận chấp nhận 3 điểm lệch so với ADR-009 §2.3 ở mục 7 (giữ mô hình systemd `@.service` + drop-in `user.conf`, đường dẫn `/srv/aidevteam-runner/orgs/<slug>` và `/etc/aidevteam-runner/orgs/<slug>.token` mode `0400`).
- Chạy `deploy/runner/measure-concurrency.sh` trên VPS runner thật khi kích hoạt nhiều org để chốt kết quả đo R-36 (`NOT RUN` ở MO-10 / MO-10b / MO-10d) và xác nhận cap `3` run trên 4 vCPU.
- Bổ sung `bash tests/deploy/test_runner_per_org.sh` vào `.github/workflows/ci.yml` (nếu chưa có) vì task MO-10d không sửa `.github/`.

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
5. **Dependency, tài liệu chính thức SDK và tách binary khỏi image `api` (`SDK-2c`):**
   - **Đối chiếu tài liệu chính thức TypeScript Agent SDK** (`https://code.claude.com/docs/en/agent-sdk/typescript`) và type file `apps/api/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` phiên bản `0.3.355`:
     - `Options.pathToClaudeCodeExecutable?: string` — đường dẫn tuyệt đối tới binary `claude` bên trong container (`/usr/local/bin/claude`), bỏ qua kiểm tra binary nền tảng trên host của SDK.
     - `Options.spawnClaudeCodeProcess?: (options: SpawnOptions) => SpawnedProcess` — hook sinh tiến trình tuỳ chỉnh nhận `{ command, args, cwd, env, signal }` và trả về `SpawnedProcess` (`stdin`, `stdout`, `killed`, `exitCode`, `signalCode`, `kill`, `on`/`once`/`off`).
   - **Cách ly gVisor và mạng trên runner (`packages/worker-runtime/src/sdk-agent/sandbox.ts`):**
     - `SdkAgentRunner` bắt buộc truyền `pathToClaudeCodeExecutable` + `spawnClaudeCodeProcess` qua `buildQueryOptions()` (không có đường gọi `claude` trực tiếp trên host).
     - Tiến trình `claude` chạy qua Docker rootless của org (`DOCKER_HOST` từ MO-10d) với `--runtime=runsc`, `--user 10001:10001`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--pids-limit`, `--memory`, `--cpus`, `--tmpfs` cho `/tmp`, `HOME` (`/tmp/sdk-home`) và `CLAUDE_CONFIG_DIR` (`/tmp/sdk-config`), chỉ mount worktree của run vào `/workspace`, và env chỉ gồm allowlist `SDK_AGENT_ENV_ALLOWLIST` (`ANTHROPIC_API_KEY` truyền qua env của CLI `docker`, không lộ trên argv). Huỷ run / timeout → gọi `docker kill <container>`.
     - `--network` bắt buộc là `none` kèm relay UDS cục bộ cho mỗi org trên VPS rootless (`SDK_AGENT_NETWORK=none`, `SDK_AGENT_RELAY_SOCKET_DIR=/run/user/<uid>/sdk-relay`, `SDK_AGENT_RELAY_PORT=18080`; `sandbox.ts` từ chối `none` nếu thiếu cấu hình relay UDS và luôn từ chối `host`, `bridge`, `default`). `~/.config/docker/daemon.json` của org phải cấu hình `--host-uds=open` cho `runsc` (xem mục 4d). Trên container, `sdk-relay` mở loopback `127.0.0.1:18080` chuyển qua `/run/sdk-relay/p.sock` tới forwarder của worker; forwarder chỉ cho phép `POST /llm-proxy/v1/messages` (query rỗng hoặc `beta=true`) tới đúng URL proxy LLM. Hành vi thật trên VPS (`runsc --host-uds=open`, `setfacl`, socket UDS rootless) hiện là `UNVERIFIED`.
   - **Image runner và image `api`:**
     - Gói `@anthropic-ai/claude-agent-sdk` được pin chính xác `0.3.355` trong `deploy/runner/Dockerfile` (`aidevteam-runner`, không `--omit=optional`, cài binary `claude` tại `/usr/local/bin/claude`), và worker chỉ nhận `SDK_AGENT_IMAGE` có digest `@sha256:...` (từ chối tag).
     - Trong `apps/api/package.json`, `@anthropic-ai/claude-agent-sdk` chuyển từ `dependencies` sang `devDependencies` (và `remote-worker-main.ts` nạp động qua `sdk-loader.ts` chỉ khi `SDK_AGENT_ENABLED=true`), nên `pnpm --filter @aidevteam/api deploy --legacy --prod` không kéo binary `claude` (~300 MB) vào image `api` production; worker khởi động bình thường khi gói SDK không có mặt và cờ tắt. Khi bật cờ trên runner VPS, operator truyền `--sdk-image` cho `deploy/runner/install-remote-worker.sh` (chỉ copy phần JS điều khiển từ `aidevteam-runner`, không copy binary lên host) hoặc đặt `SDK_AGENT_SDK_PATH`.
   - **License:** độc quyền của Anthropic (`SEE LICENSE IN README.md` — `© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance`); không sửa binary, không vô hiệu hóa cơ chế xác thực, giữ nguyên `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` và firewall egress.
6. **Kiểm tra egress thủ công cho container `sdk_agent` trên VPS trước khi bật (`UNVERIFIED`):**
   - Trước khi bật `SDK_AGENT_ENABLED=true`, operator phải chạy `preflight.sh --control-center-url https://<domain>/api --org <org_slug>` (xác nhận PASS) và kiểm tra thực tế từ bên trong container `sdk_agent` của `<org_user>` (`--runtime=runsc --network=none --read-only --user=10001:10001`, mount thư mục socket của forwarder thử nghiệm vào `/run/sdk-relay`, chạy dưới `DOCKER_HOST=unix:///run/user/<uid>/docker.sock`):
     1. **Tới proxy LLM qua relay được:** gọi `http://127.0.0.1:18080/v1/messages` (không kèm hoặc kèm token giả) từ trong container nhận phản hồi HTTP `401` từ proxy LLM Control Center (chứng minh relay UDS + `--host-uds=open` hoạt động thông suốt).
     2. **Chặn đường dẫn khác trên relay:** gọi `http://127.0.0.1:18080/v1/messages/count_tokens` hoặc `GET http://127.0.0.1:18080/api/health` từ trong container nhận `404` ngay từ relay/forwarder (không chuyển tiếp lên Control Center).
     3. **Chặn egress trực tiếp (`github.com`, `ghcr.io`, `api.anthropic.com`, IP metadata `169.254.169.254`):** thử kết nối TCP/HTTPS từ trong container tới từng đích trên (`github.com:443`, `ghcr.io:443`, `api.anthropic.com:443`, `169.254.169.254:80` và IP RFC 5737 `192.0.2.1:443`) đều phải thất bại ngay (`ENETUNREACH` / lỗi kết nối do `--network=none`).
     4. **Dọn socket sau khi dừng:** kiểm tra trên host không còn file `.sock` của phiên thử trong `/run/user/<uid>/sdk-relay/`.
