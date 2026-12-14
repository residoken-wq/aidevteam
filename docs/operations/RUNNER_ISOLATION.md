# P4-06: Kiến trúc và Quy trình Cách ly Runner (Phương án B — VPS riêng)

> Quyết định duyệt: **D-2026-11-30-11 (Phương án A)**, sửa bởi **D-2026-11-30-16** và **D-2026-12-01-01** (chuyển sang phương án B). Theo D-2026-11-30-16: Docker chạy **rootful kèm `userns-remap`**, không dùng rootless. Lý do: ở chế độ rootless, traffic của container đi qua slirp4netns/RootlessKit, không qua chain `DOCKER-USER` của host, nên firewall egress sẽ không có tác dụng.  
> **D-2026-12-01-01 (Phương án B):** runner chạy trên **VPS/VM riêng**, tách khỏi VPS production/staging (`192.168.250.40`). Toàn bộ lớp bảo vệ bên dưới giữ nguyên trên VPS runner. Không thuê sandbox ngoài (code PACE không rời hạ tầng của PACE). Thông số, IP, chi phí VPS runner: `CHƯA CẤU HÌNH` (Owner cung cấp).
> Trạng thái xác minh trên VPS: `CHƯA CHẠY` (Cấu hình và script được chuẩn bị và kiểm thử tĩnh/dry-run trên máy phát triển; việc chạy và nghiệm thu trên VPS thực tế do Owner/operator thực hiện).

---

## 1. Mô hình đe dọa (Threat Model) và Đối chiếu rủi ro

Đối chiếu với `docs/operations/THREAT_MODEL.md` và `RISKS.md`:

| Mã đe dọa / Rủi ro | Mô tả mối đe dọa | Kịch bản tấn công | Hậu quả nếu không cách ly |
|---|---|---|---|
| **T-01** | Prompt injection từ task/issue/code | Mã độc được worker tải hoặc sinh ra và thực thi trong container | Chiếm quyền điều khiển môi trường chạy, thực thi lệnh tùy ý |
| **T-02 / §6.2-1** | Lộ credential Control Center | Kẻ tấn công hoặc script độc đọc `process.env` / `/proc/1/environ` | Lộ `DATABASE_URL`, token GitHub, session secret của Control Center |
| **Container Escape** | Vượt ranh giới container | Lỗ hổng Linux kernel hoặc cấu hình container lỏng lẻo | Chiếm quyền root trên máy chủ VPS host |
| **Lateral Movement** | Tấn công mạng nội bộ LAN / Staging / Prod | Runner kết nối tới port nội bộ (`:3001` API, `:5432` PostgreSQL, `:3301` Web, `:3302` Staging) | Chiếm quyền điều khiển database và các dịch vụ khác trên VPS |
| **Data Exfiltration** | Trích xuất dữ liệu trái phép ra ngoài | Gửi mã nguồn, tài sản sở hữu trí tuệ hoặc dữ liệu dự án về máy chủ C2 qua Internet | Rò rỉ dữ liệu nhạy cảm ra ngoài biên giới tin cậy |
| **Host Takeover via Docker** | Chiếm quyền Docker host qua socket | Container mount `/var/run/docker.sock` | Dùng Docker daemon để tạo container privileged kiểm soát toàn bộ host |

---

## 2. Kiến trúc các lớp bảo vệ (Defense-in-Depth)

Hệ thống triển khai 7 lớp phòng thủ độc lập:

```text
[ Không gian Worker / Task ]
         │
         ▼
 1. Non-root User (UID/GID 10001, USER directive cuối)
         │
         ▼
 2. Read-only Rootfs + tmpfs noexec/nosuid + Không mount docker.sock
         │
         ▼
 3. Giới hạn Linux Capabilities (cap_drop: ALL, no-new-privileges)
         │
         ▼
 4. Cách ly nhân Linux qua gVisor (runtime: runsc)
         │
         ▼
 5. Giới hạn tài nguyên (pids_limit, mem_limit, cpus)
         │
         ▼
 6. Allowlist biến môi trường nghiêm ngặt (không env_file, không secret)
         │
         ▼
 7. Mạng riêng runner_egress (172.30.252.0/24) + Host Firewall (DOCKER-USER và INPUT, default-deny)
         │
 8. userns-remap: UID trong container ánh xạ sang dải UID không đặc quyền trên host
         │
   [ Internet / LAN bị chặn mặc định ]
```

### Chi tiết các lớp và rủi ro được triệt tiêu:

1. **gVisor sandbox (`runtime: runsc`):**
   - Thay vì chia sẻ trực tiếp kernel của host như runc thông thường, gVisor đóng vai trò một kernel độc lập (Sentry) viết bằng Go, mô phỏng lại các Linux syscalls.
   - Triệt tiêu nguy cơ khai thác lỗ hổng kernel của host để leo thang hoặc container escape.

2. **Người dùng không đặc quyền (`user: "10001:10001"`):**
   - User `runner` được tạo trong Dockerfile với UID/GID 10001. Chỉ thị `USER 10001:10001` đặt ở cuối Dockerfile.
   - Không cài đặt `sudo`, `docker`, `ssh`, `curl`, `wget` trong image.

3. **Hệ thống tập tin chỉ đọc (`read_only: true`):**
   - Root filesystem của container là read-only. Worker không thể chỉnh sửa các binary hệ thống hoặc cài đặt phần mềm độc hại vào OS.
   - Thư mục `/tmp` được mount dạng `tmpfs` có cờ `noexec,nosuid,nodev` với giới hạn dung lượng (`64m`).
   - Tuyệt đối không mount `/var/run/docker.sock` hoặc bất kỳ đường dẫn nhạy cảm nào của host (`/etc`, `/root`, `/home`).
   - Chỉ mount duy nhất một volume làm việc: `${RUNNER_WORKSPACE_DIR}:/workspace:rw`.

4. **Giới hạn đặc quyền và tài nguyên:**
   - `cap_drop: [ALL]` loại bỏ toàn bộ Linux capabilities.
   - `security_opt: [no-new-privileges:true]` chặn việc tăng đặc quyền thông qua binary setuid.
   - `pids_limit`, `mem_limit`, `cpus` ngăn chặn tấn công DoS và fork-bomb làm nghẽn VPS.

5. **Cách ly biến môi trường (Khắc phục T-02, CLAUDE.md §6.2-1):**
   - Container không sử dụng `env_file`. Không nạp bất kỳ file môi trường nào của Control Center (`/etc/aidevteam/*.env`).
   - Biến môi trường chỉ được khai báo tường minh qua allowlist trong `environment:` (`HOME=/tmp`, `GIT_TERMINAL_PROMPT=0`, `NODE_ENV=production`).

6. **Chính sách mạng và Tường lửa Egress (Host Firewall):**
   - Network riêng `runner_egress` với subnet `${RUNNER_SUBNET:-172.30.252.0/24}`, tách biệt hoàn toàn khỏi production (`172.30.250.0/24`), staging (`172.30.251.0/24`) và app internal network.
   - Đặt cờ `enable_ipv6: false` trong compose network. Toàn bộ chính sách firewall quản lý qua IPv4.
   - **Lọc egress ở firewall host:** gVisor không tự lọc traffic đi ra, nên `deploy/runner-firewall.sh` tạo **hai** chain:
     - `AIDEV-RUNNER`, móc từ `DOCKER-USER` (chain FORWARD). Lọc traffic từ runner đi qua host ra ngoài: Internet, LAN, các container khác.
     - `AIDEV-RUNNER-IN`, móc từ `INPUT`. Lọc traffic từ runner tới **chính host**: địa chỉ gateway của network runner, IP LAN của host, các port đã publish như `:3301`, `:3302`. Gói tin gửi tới host đi vào INPUT chứ không qua `DOCKER-USER`; thiếu hook này thì runner gọi được mọi dịch vụ đang lắng nghe trên host. Chain này chỉ nhận gói trả lời, còn lại DROP hết.
   - Chỉ hoạt động với Docker **rootful**. Ở rootless, traffic không qua các chain này (D-2026-11-30-16).
   - **Thứ tự luật trong `AIDEV-RUNNER`:**
     1. Cho phép gói tin của kết nối đã thiết lập (`ESTABLISHED,RELATED`).
     2. **Chặn tuyệt đối**, dù allowlist có ghi:
        - metadata `169.254.169.254`;
        - `0.0.0.0/8`;
        - RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`);
        - CGNAT `100.64.0.0/10`;
        - loopback `127.0.0.0/8`;
        - link-local `169.254.0.0/16`;
        - multicast `224.0.0.0/4`;
        - dải dự phòng `240.0.0.0/4`.
     3. Cho phép từng dòng trong allowlist (`<IPv4/CIDR> <tcp|udp> <port>`).
     4. Ghi log có giới hạn tần suất (`LOG --limit 5/min`), rồi **DROP** mọi gói còn lại.
   - Chế độ `--dry-run` và `--apply` dùng **cùng một danh sách luật**: luật in ra khi dry-run đúng là luật sẽ được áp.
   - **Vì sao Allowlist dùng IP/CIDR thay vì tên miền?**
     Tường lửa iptables hoạt động ở tầng Network/Transport (L3/L4), không phân giải tên miền DNS trong runtime. Nếu cho phép tên miền, hệ thống sẽ gặp rủi ro DNS spoofing/poisoning, và việc mở cổng DNS tự do (UDP 53) có thể bị lợi dụng để trích xuất dữ liệu qua DNS tunneling. Mặc định DNS bị chặn; nếu runner cần truy vấn DNS, người vận hành phải chỉ định rõ IP của resolver trong allowlist.

---

## 3. Các bước cài đặt và cấu hình trên VPS runner (`CHƯA CẤU HÌNH`)

> Mọi bước dưới đây làm trên **VPS runner riêng**, **không** làm trên VPS production/staging `192.168.250.40`.

> [!IMPORTANT]
> Toàn bộ các bước dưới đây do **Owner/operator** thực hiện trực tiếp trên VPS. Các lệnh và flag cần được đối chiếu lại với tài liệu chính thức tại thời điểm cài đặt (`UNVERIFIED`).

### Bước 1: Cài đặt gVisor (`runsc`), `git` và `acl`
Tham khảo hướng dẫn chính thức: `https://gvisor.dev/docs/user_guide/install/`

```bash
# Trên VPS (Ubuntu/Debian):
sudo apt-get update && sudo apt-get install -y apt-transport-https ca-certificates curl gnupg git acl

curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://gvisor.dev/apt release main" | sudo tee /etc/apt/sources.list.d/gvisor.list > /dev/null

sudo apt-get update && sudo apt-get install -y runsc
```

(`git` và `acl` (`setfacl`) được dùng để cấp ACL trên worktree cho container khi bật `userns-remap`, D6-7; `install-remote-worker.sh` ở Bước 5 kiểm tra sẵn hai công cụ này.)

### Bước 2: Đăng ký runtime `runsc` và bật `userns-remap` (Docker rootful)

Sửa `/etc/docker/daemon.json`. Ghép vào file hiện có, **không** ghi đè các cấu hình khác:

```json
{
  "userns-remap": "default",
  "runtimes": {
    "runsc": {
      "path": "<đường dẫn thật của runsc, xem `command -v runsc`>"
    }
  }
}
```

- Tài liệu gVisor cũng có lệnh `sudo runsc install` để tự ghi phần `runtimes`. Đối chiếu tài liệu chính thức trước khi dùng (UNVERIFIED).
- `userns-remap: "default"` theo tài liệu Docker (https://docs.docker.com/engine/security/userns-remap/). Docker tạo user `dockremap` và một dải UID phụ (`/etc/subuid`, `/etc/subgid`). UID 10001 trong container sẽ thành UID `<gốc dải> + 10001` trên host.
- `userns-remap` là cấu hình toàn daemon. Với phương án B, daemon trên VPS runner chỉ chạy runner nên **không** ảnh hưởng container production/staging. Nếu sau này có thêm container khác trên VPS runner, chúng cũng chạy dưới remap.
- Thư mục workspace mount vào runner phải thuộc UID đã ánh xạ (`<gốc dải> + 10001`), không phải UID 10001 của host.

Khởi động lại Docker daemon:
```bash
sudo systemctl restart docker
```

Kiểm tra Docker đã nhận runtime và ghi lại gốc dải `dockremap` trong `/etc/subuid` (dùng cho `CODING_TEST_USERNS_UID_BASE` ở Bước 8):
```bash
docker info | grep -i runsc
grep '^dockremap:' /etc/subuid
```

### Bước 3: Cấu hình và kích hoạt Tường lửa Egress cho container (`deploy/runner-firewall.sh`)
1. Chuẩn bị file allowlist egress cho runner (ví dụ `/etc/aidevteam/runner-egress.allow`):
   ```bash
   sudo cp deploy/runner-egress.allow.example /etc/aidevteam/runner-egress.allow
   # Chỉnh sửa file và thêm các IP/CIDR được phép kết nối thực tế
   ```

2. Kiểm tra trước bằng cờ `--dry-run`:
   ```bash
   bash deploy/runner-firewall.sh --allow-file /etc/aidevteam/runner-egress.allow --subnet 172.30.252.0/24 --dry-run
   ```

3. Áp dụng luật vào iptables bằng cờ `--apply` (yêu cầu quyền root):
   ```bash
   sudo bash deploy/runner-firewall.sh --allow-file /etc/aidevteam/runner-egress.allow --subnet 172.30.252.0/24 --apply
   ```

### Bước 4: Đăng nhập `ghcr.io` bằng PAT riêng (`read:packages`, D-2026-12-12-17)

Đăng nhập ghcr bằng PAT riêng của VPS runner, chỉ có `read:packages` (D-2026-12-12-17):
```bash
sudo docker login ghcr.io -u <owner> --password-stdin
```
(Chạy bằng root, vì script cài ở Bước 5 chạy `docker create` bằng root. Token nhập từ stdin, không đặt trong lệnh, file script hay chat.)

### Bước 5: Cài worker từ xa bằng `install-remote-worker.sh` (D6-4d, operator chạy tay, `CHƯA CHẠY`) — không start

Chạy `--dry-run` trước để xem kế hoạch, rồi cài thật:
```bash
sudo deploy/runner/install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:<digest> --dry-run
sudo deploy/runner/install-remote-worker.sh --image ghcr.io/<owner>/aidevteam-api@sha256:<digest>
```
Script tự tạo user hệ thống `aidevrunner`, thư mục `/etc/aidevteam-runner` (quyền `0750`, chủ sở hữu `root:aidevrunner`), giải nén app và `node` từ image, cài unit systemd và file mẫu `remote-worker.env`; **không** start service.

### Bước 6: Cấu hình và kích hoạt Tường lửa Egress cho tiến trình worker trên host (D6-9)

Tiến trình worker từ xa chạy **trên host** VPS runner dưới user `aidevrunner` (`deploy/runner/aidevteam-remote-worker.service`), xử lý nội dung không tin cậy và giữ token worker cùng token git ngắn hạn. Khác với `deploy/runner-firewall.sh` (chỉ lọc container qua `DOCKER-USER` và `INPUT`), `deploy/runner/host-egress-firewall.sh` lọc traffic đi ra từ chính user `aidevrunner` qua chain `OUTPUT` (`-m owner --uid-owner <uid>` → chain `AIDEV-RUNNER-HOST-OUT` cho IPv4 và `ip6tables` cho IPv6).

1. Chuẩn bị file allowlist cho worker trên host (thư mục `/etc/aidevteam-runner` đã được `install-remote-worker.sh` ở Bước 5 tạo với quyền `0750`, chủ sở hữu `root:aidevrunner`):
   ```bash
   sudo cp deploy/runner/host-egress.allow.example /etc/aidevteam-runner/host-egress.allow
   # Chỉ mở Control Center (tcp 443), dải IP git của GitHub (tcp 443, lấy từ https://api.github.com/meta khoá `git`, thay đổi theo thời gian)
   # và DNS resolver (udp/tcp 53) nếu dùng tên miền. Không ghi 0.0.0.0/0 hay prefix ngắn hơn /8.
   ```
   - `169.254.0.0/16` (bao gồm metadata `169.254.169.254`) luôn bị DROP trước mọi luật cho phép, dù allowlist có ghi.
   - RFC1918 không bị chặn cứng toàn cục ở đây vì Control Center có thể nằm trong mạng riêng; chỉ cho phép đúng IP/port operator khai báo.
   - Khi Control Center đi qua domain công khai: allowlist host egress ghi **IP công khai** mà domain phân giải ra, cổng `tcp 443`; nếu IP của domain đổi (CDN, đổi nhà cung cấp) thì phải cập nhật allowlist rồi chạy `--apply` lại.
   - Cuối chain dùng `REJECT` (thay cho `DROP`) để worker lỗi ngay thay vì treo tới timeout. IPv6 chỉ giữ `ESTABLISHED,RELATED`, `lo`, rồi `REJECT` toàn bộ egress mới.
   - **Rủi ro loopback (`-o lo` → ACCEPT):** luật cho phép traffic qua loopback cục bộ của host VPS runner. Vì vậy `aidevrunner` vẫn kết nối được tới dịch vụ lắng nghe trên `127.0.0.1`/`::1` của chính VPS runner (chỉ chấp nhận khi VPS runner tách riêng, không chạy DB/Control Center cục bộ).
   - **Rủi ro DNS qua loopback (`UNVERIFIED`):** vì `-o lo` mở toàn bộ loopback, tiến trình `aidevrunner` vẫn hỏi được resolver cục bộ trên loopback (ví dụ `127.0.0.53` của `systemd-resolved`). Resolver này chạy dưới user khác nên không bị chain `AIDEV-RUNNER-HOST-OUT` lọc, và có thể phân giải mọi tên miền — tức DNS vẫn là kênh có thể rò rỉ dữ liệu (DNS tunneling) dù allowlist không mở port 53 ra ngoài.
   - **Cách giảm thiểu đề xuất cho operator (`UNVERIFIED`, chưa bật tự động trong script):**
     - Cấu hình `systemd-resolved` chỉ dùng resolver nội bộ / allowlist được kiểm soát (hoặc tắt stub listener nếu không dùng).
     - Hoặc bỏ luật `-o lo -j ACCEPT` khi VPS runner không cần resolver cục bộ (ví dụ allowlist và `CONTROL_CENTER_URL` dùng IP trực tiếp, hoặc chỉ giữ `-d 127.0.0.53` khi thật sự cần). Cần xác minh thực tế bằng mục 13 trong checklist §4.

2. Kiểm tra trước bằng `--dry-run` (không cần quyền root; in đúng fragment cho `iptables-restore --noflush` và `ip6tables-restore --noflush`):
   ```bash
   bash deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --dry-run
   ```

3. Áp dụng luật nguyên khối bằng `--apply` (yêu cầu quyền root; dùng `iptables-restore --noflush` / `ip6tables-restore --noflush` để không bao giờ để chain đang hook thiếu `REJECT` cuối; chạy lại nhiều lần không nhân đôi hook):
   ```bash
   sudo bash deploy/runner/host-egress-firewall.sh --allow-file /etc/aidevteam-runner/host-egress.allow --apply
   ```

4. Lưu qua reboot bằng `netfilter-persistent save` ở Bước 7 bên dưới. Lưu ý thứ tự với Docker: Docker chỉ quản lý các chain/hook riêng của container (`DOCKER`, `DOCKER-USER`, `DOCKER-ISOLATION-*`), không động vào hook `OUTPUT -m owner` và chain `AIDEV-RUNNER-HOST-OUT` (`UNVERIFIED` trên VPS thật).

5. Kiểm tra nhanh từ user `aidevrunner` tới một IP ngoài allowlist (phải bị từ chối **ngay lập tức** bởi `REJECT`, không treo tới timeout):
   ```bash
   sudo -u aidevrunner curl --connect-timeout 3 https://<IP ngoài allowlist>
   ```
   Gỡ luật khi cần bảo trì bằng `sudo bash deploy/runner/host-egress-firewall.sh --remove`.

### Bước 7: Lưu luật tường lửa bền qua reboot
Cài đặt `iptables-persistent` hoặc cấu hình systemd service để nạp lại quy tắc khi máy chủ khởi động lại (lưu cả luật container ở Bước 3 và luật host worker ở Bước 6):
```bash
sudo apt-get install -y iptables-persistent
sudo netfilter-persistent save
```

### Bước 8: Token worker, `remote-worker.env` và kiểm tra `preflight.sh`

1. Ghi token worker vào `/etc/aidevteam-runner/worker-token` (`chown aidevrunner`, `chmod 0400`). Đưa SHA-256 của token cho Control Center (`WORKER_API_TOKEN_SHA256`). Không dán token vào chat, issue hay repo (xem lệnh tạo token trong `docs/operations/D6_ENABLEMENT.md` mục 3).
2. Sửa `/etc/aidevteam-runner/remote-worker.env` (`CONTROL_CENTER_URL`…; đặt thêm `CODING_TEST_USERNS_UID_BASE` lấy từ dòng `dockremap` trong `/etc/subuid` ở Bước 2 khi bật sandbox với `userns-remap`). Giữ `WORKER_REMOTE_PUBLISH_ENABLED=false` và `CODING_TEST_SANDBOX_ENABLED=false` cho tới khi xong mục 4 và các điều kiện ở `REAL_AGENT_RUN.md` §3.5.
3. Chạy kiểm tra trước khi bật bằng `deploy/runner/preflight.sh` (xem `docs/operations/D6_ENABLEMENT.md` mục 2).

### Bước 9: Start service — chỉ khi Owner duyệt nấc 1 (`D6_ENABLEMENT.md`)

**Không** start service trong lúc cài đặt. Chỉ chạy lệnh dưới đây khi Owner đã duyệt bật nấc 1 theo `docs/operations/D6_ENABLEMENT.md` (D6-6b):
```bash
sudo systemctl enable --now aidevteam-remote-worker
journalctl -u aidevteam-remote-worker
```

Bật theo từng nấc, kèm kiểm tra `deploy/runner/preflight.sh`, tạo token và đường lui: `docs/operations/D6_ENABLEMENT.md` (D6-6b). Mỗi nấc cần Owner duyệt riêng.

---

### Kết nối VPS runner ↔ Control Center (đã triển khai ở D6-4a…D6-4d, còn tắt bằng cờ trên production — Release 0.6, 14/12/2026)

- Thiết kế và code: `docs/architecture/REAL_AGENT_RUN.md` mục 3.1–3.5 (Worker API, worker từ xa, test trong `runsc`, triển khai).
- VPS runner không cần chung LAN/VPN với VPS production; chỉ cần HTTPS ra ngoài tới domain công khai và đặt `CONTROL_CENTER_URL=https://<domain>/api` (web chỉ chuyển tiếp `/api/*` sang api).
- Firewall vẫn chặn RFC1918 từ **container** runner, nên container không gọi được VPS production `192.168.250.40` hay mạng LAN.
- Cơ chế đã triển khai (D6-4a…D6-4d, D-2026-12-12-14): agent trên **host** VPS runner (không phải trong container) kéo job qua HTTPS với credential riêng có phạm vi tối thiểu; Control Center không mở kết nối vào VPS runner. Trên production (Release 0.6, 14/12/2026) các cờ vẫn đang tắt, chỉ bật theo từng nấc khi Owner duyệt (`docs/operations/D6_ENABLEMENT.md`).
- VPS runner **không** giữ secret của Control Center (`DATABASE_URL`, session secret, OAuth secret).

---

## 4. Checklist xác minh trên VPS

Bảng kiểm tra xác minh mức độ cách ly của runner trên môi trường VPS thực tế.  
Tất cả các mục đang ở trạng thái **`CHƯA CHẠY`** (sẽ được kiểm tra và ghi nhận khi triển khai VPS).

| STT | Hạng mục kiểm tra | Lệnh thực hiện trên VPS | Kết quả mong đợi | Trạng thái |
|:---:|---|---|---|:---:|
| 1 | Container chạy dưới gVisor | `docker run --rm --runtime=runsc aidevteam-runner dmesg \| head -n 5` | Xuất hiện dòng khởi động của gVisor (`Starting gVisor...`) | `CHƯA CHẠY` |
| 2 | Chạy dưới UID/GID 10001 | `docker run --rm --runtime=runsc aidevteam-runner id` | `uid=10001(runner) gid=10001(runner)` | `CHƯA CHẠY` |
| 3 | Ghi vào rootfs bị từ chối | `docker run --rm --runtime=runsc --read-only aidevteam-runner touch /test_file` | Lỗi `Read-only file system`, mã thoát khác 0 | `CHƯA CHẠY` |
| 4 | Không thấy `docker.sock` | `docker run --rm --runtime=runsc aidevteam-runner ls -la /var/run/docker.sock` | Lỗi `No such file or directory`, mã thoát khác 0 | `CHƯA CHẠY` |
| 5 | Kết nối tới IP ngoài allowlist bị chặn | `docker run --rm --runtime=runsc --network=aidevteam_runner_egress curlimages/curl:8.5.0 --connect-timeout 3 http://93.184.216.34` | Timeout (kết nối bị firewall DROP) | `CHƯA CHẠY` |
| 6 | Kết nối tới IP LAN `192.168.250.x` bị chặn | `docker run --rm --runtime=runsc --network=aidevteam_runner_egress curlimages/curl:8.5.0 --connect-timeout 3 http://192.168.250.40:3001/health/live` | Timeout (bị chặn bởi luật cấm RFC1918) | `CHƯA CHẠY` |
| 7 | Kết nối tới IP trong allowlist thành công | `docker run --rm --runtime=runsc --network=aidevteam_runner_egress curlimages/curl:8.5.0 --connect-timeout 5 https://<IP_TRONG_ALLOWLIST>:<PORT>` | Kết nối thành công, nhận phản hồi HTTP | `CHƯA CHẠY` |
| 9 | Runner không gọi được dịch vụ trên chính host (chain INPUT) | Từ container runner: kết nối tới IP gateway của network runner (`docker network inspect <runner network>`) và tới port publish trên host | Timeout ở mọi port | `CHƯA CHẠY` |
| 10 | userns-remap có hiệu lực | Trên host: `ps -o uid,cmd` tìm tiến trình của runner | UID trên host = `<gốc dải subuid> + 10001`, **không** phải 10001 hay 0 | `CHƯA CHẠY` |
| 11 | DNS qua resolver nhúng của Docker (`127.0.0.11`) | Từ container runner: phân giải một tên miền ngoài allowlist | Ghi lại kết quả. Nếu phân giải được thì DNS là kênh có thể rò rỉ dữ liệu, xem mục 5 | `CHƯA CHẠY` |
| 12 | Firewall egress cho tiến trình host `aidevrunner` chặn IP ngoài allowlist (D6-9) | `sudo -u aidevrunner curl --connect-timeout 3 https://<IP ngoài allowlist>` | Kết nối bị từ chối ngay (`REJECT`, lỗi trước timeout), cả IPv4 và IPv6 | `CHƯA CHẠY` |
| 13 | DNS qua loopback từ tiến trình host `aidevrunner` (D6-9) | Từ user `aidevrunner`: phân giải một tên miền bất kỳ (`sudo -u aidevrunner getent hosts <tên_miền_bất_kỳ>`) | Ghi lại kết quả. Nếu phân giải được qua resolver cục bộ (`127.0.0.53`) thì DNS là kênh có thể rò rỉ dữ liệu, xem Bước 6 | `CHƯA CHẠY` |
| 8 | Không lộ biến môi trường Control Center | `docker compose -f deploy/compose.runner.yaml run --rm runner env` | Chỉ hiển thị các biến cho phép (`HOME`, `GIT_TERMINAL_PROMPT`, `NODE_ENV`); không có `DATABASE_URL` hay secret nào | `CHƯA CHẠY` |

---

## 5. Giới hạn đã biết và Điều kiện nâng cấp lên MicroVM / sandbox chuyên dụng

### Giới hạn của cấu hình hiện tại (gVisor + Docker rootful + userns-remap, trên VPS runner riêng):
0. **DNS có thể đi vòng qua allowlist (UNVERIFIED).**
   - Trên network do người dùng tạo, container hỏi DNS qua resolver nhúng `127.0.0.11`.
   - Docker daemon trên host chuyển tiếp các truy vấn đó ra ngoài. Traffic này xuất phát từ host (chain OUTPUT), không qua `AIDEV-RUNNER`.
   - Hệ quả: runner có thể đẩy dữ liệu ra ngoài qua truy vấn DNS (DNS tunneling).
   - Cần xác minh ở checklist mục 11. Nếu đúng như vậy thì cần thêm biện pháp, ví dụ resolver nội bộ có allowlist, hoặc tắt DNS cho runner. Biện pháp cụ thể cần quyết định riêng.
1. **Không phải máy ảo phần cứng hoàn chỉnh (Hardware VM):** gVisor ảo hóa lớp gọi hệ thống (syscall virtualization) thay vì ảo hóa phần cứng (hardware virtualization). Nếu xuất hiện lỗ hổng zero-day trong cơ chế chuyển tiếp syscall hoặc rò rỉ bộ nhớ nghiêm trọng trong nhân Go của Sentry, ranh giới cách ly có thể bị ảnh hưởng.
2. **Hiệu năng hệ thống tập tin (File I/O Overhead):** Hệ thống tập tin ảo Gofer của gVisor có độ trễ cao hơn hệ thống tập tin trực tiếp của Linux kernel. Với tác vụ biên dịch lớn, hoặc thao tác trên rất nhiều file nhỏ, tốc độ có thể chậm hơn đáng kể so với runc. Mức chậm cụ thể chưa đo (UNVERIFIED), cần đo trên VPS.
3. **Syscall coverage:** Một số syscall nâng cao hoặc chuyên biệt (như io_uring, một số cờ ptrace đặc thù) chưa được hỗ trợ đầy đủ trong gVisor.

### Khi nào cần nâng cấp lên MicroVM / sandbox chuyên dụng (ngoài phương án B):
- Khi hệ thống yêu cầu chạy workload không tin cậy của bên thứ ba trong mô hình đa khách hàng (multi-tenant) với SLA bảo mật pháp lý cao.
- Khi tác vụ cần quyền `root` thực sự hoặc cần nạp kernel module riêng.
- Khi tải I/O biên dịch vượt quá ngưỡng chấp nhận được của gVisor, cần chuyển sang MicroVM (Firecracker / Cloud Hypervisor) hoặc dịch vụ external sandbox có kiểm soát.
