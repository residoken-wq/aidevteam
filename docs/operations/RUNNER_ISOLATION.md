# P4-06: Kiến trúc và Quy trình Cách ly Runner (Phương án A)

> Quyết định duyệt: **D-2026-11-30-11 (Phương án A)**  
> Mục tiêu: Cách ly hoàn toàn môi trường thực thi worker/runner trực tiếp trên VPS hiện tại (`192.168.250.30`), không thuê sandbox ngoài.  
> Trạng thái xác minh trên VPS: `CHƯA CHẠY` (Cấu hình và script được chuẩn bị và kiểm thử tĩnh/dry-run trên máy phát triển; việc chạy và nghiệm thu trên VPS thực tế do Owner/operator thực hiện).

---

## 1. Mô hình đe dọa (Threat Model) và Đối chiếu rủi ro

Đối chiếu với `docs/operations/THREAT_MODEL.md` và `RISKS.md`:

| Mã đe dọa / Rủi ro | Mô tả mối đe dọa | Kịch bản tấn công | Hậu quả nếu không cách ly |
|---|---|---|---|
| **T-01 / R-09** | Prompt injection từ task/issue/code | Mã độc được worker tải hoặc sinh ra và thực thi trong container | Chiếm quyền điều khiển môi trường chạy, thực thi lệnh tùy ý |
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
 7. Mạng riêng runner_egress (172.30.252.0/24) + Host Firewall (DOCKER-USER chain, default-deny)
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
   - **Cơ chế lọc Egress ở firewall host:** gVisor không tự động lọc egress network traffic. Vì vậy, script `deploy/runner-firewall.sh` tạo chain `AIDEV-RUNNER` móc vào chuỗi `DOCKER-USER` của iptables trên host.
   - **Thứ tự thực thi luật tường lửa:**
     1. Cho phép gói tin kết nối đã thiết lập (`ESTABLISHED,RELATED`).
     2. **Chặn tuyệt đối** tới metadata (`169.254.169.254`), mạng private/LAN (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), và loopback (`127.0.0.0/8`). Dù allowlist có cấu hình địa chỉ thuộc dải này, luật chặn LAN/metadata vẫn đứng trước và chặn hoàn toàn.
     3. Cho phép từng dòng trong file allowlist (`<IPv4/CIDR> <tcp|udp> <port>`).
     4. Ghi log cảnh báo có giới hạn tần suất (`LOG --limit 5/min`) và **DROP** mọi gói tin còn lại.
   - **Vì sao Allowlist dùng IP/CIDR thay vì tên miền?**
     Tường lửa iptables hoạt động ở tầng Network/Transport (L3/L4), không phân giải tên miền DNS trong runtime. Nếu cho phép tên miền, hệ thống sẽ gặp rủi ro DNS spoofing/poisoning, và việc mở cổng DNS tự do (UDP 53) có thể bị lợi dụng để trích xuất dữ liệu qua DNS tunneling. Mặc định DNS bị chặn; nếu runner cần truy vấn DNS, người vận hành phải chỉ định rõ IP của resolver trong allowlist.

---

## 3. Các bước cài đặt và cấu hình trên VPS (`192.168.250.30`)

> [!IMPORTANT]
> Toàn bộ các bước dưới đây do **Owner/operator** thực hiện trực tiếp trên VPS. Các lệnh và flag cần được đối chiếu lại với tài liệu chính thức tại thời điểm cài đặt (`UNVERIFIED`).

### Bước 1: Cài đặt gVisor (`runsc`)
Tham khảo hướng dẫn chính thức: `https://gvisor.dev/docs/user_guide/install/`

```bash
# Trên VPS (Ubuntu/Debian):
sudo apt-get update && sudo apt-get install -y apt-transport-https ca-certificates curl gnupg

curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://gvisor.dev/apt release main" | sudo tee /etc/apt/sources.list.d/gvisor.list > /dev/null

sudo apt-get update && sudo apt-get install -y runsc
```

### Bước 2: Đăng ký runtime `runsc` với Docker
Cấu hình file `/etc/docker/daemon.json` (hoặc `~/.config/docker/daemon.json` nếu chạy Docker Rootless):

```json
{
  "runtimes": {
    "runsc": {
      "path": "/usr/local/bin/runsc"
    }
  }
}
```

Khởi động lại Docker daemon để áp dụng cấu hình:
```bash
sudo systemctl restart docker
# Hoặc với rootless:
# systemctl --user restart docker
```

Kiểm tra Docker đã nhận runtime:
```bash
docker info | grep -i runsc
```

### Bước 3: Cấu hình và kích hoạt Tường lửa Egress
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

### Bước 4: Lưu luật tường lửa bền qua reboot
Cài đặt `iptables-persistent` hoặc cấu hình systemd service để nạp lại quy tắc khi máy chủ khởi động lại:
```bash
sudo apt-get install -y iptables-persistent
sudo netfilter-persistent save
```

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
| 6 | Kết nối tới IP LAN `192.168.250.x` bị chặn | `docker run --rm --runtime=runsc --network=aidevteam_runner_egress curlimages/curl:8.5.0 --connect-timeout 3 http://192.168.250.30:3001/health/live` | Timeout (bị chặn bởi luật cấm RFC1918) | `CHƯA CHẠY` |
| 7 | Kết nối tới IP trong allowlist thành công | `docker run --rm --runtime=runsc --network=aidevteam_runner_egress curlimages/curl:8.5.0 --connect-timeout 5 https://<IP_TRONG_ALLOWLIST>:<PORT>` | Kết nối thành công, nhận phản hồi HTTP | `CHƯA CHẠY` |
| 8 | Không lộ biến môi trường Control Center | `docker compose -f deploy/compose.runner.yaml run --rm runner env` | Chỉ hiển thị các biến cho phép (`HOME`, `GIT_TERMINAL_PROMPT`, `NODE_ENV`); không có `DATABASE_URL` hay secret nào | `CHƯA CHẠY` |

---

## 5. Giới hạn đã biết và Điều kiện nâng cấp lên Phương án B

### Giới hạn của Phương án A (gVisor + Docker rootless):
1. **Không phải máy ảo phần cứng hoàn chỉnh (Hardware VM):** gVisor ảo hóa lớp gọi hệ thống (syscall virtualization) thay vì ảo hóa phần cứng (hardware virtualization). Nếu xuất hiện lỗ hổng zero-day trong cơ chế chuyển tiếp syscall hoặc rò rỉ bộ nhớ nghiêm trọng trong nhân Go của Sentry, ranh giới cách ly có thể bị ảnh hưởng.
2. **Hiệu năng hệ thống tập tin (File I/O Overhead):** Hệ thống tập tin ảo Gofer của gVisor có độ trễ cao hơn hệ thống tập tin trực tiếp của Linux kernel. Đối với các tác vụ biên dịch lớn hoặc thao tác hàng chục nghìn file nhỏ, tốc độ thực thi có thể chậm hơn 20–40%.
3. **Syscall coverage:** Một số syscall nâng cao hoặc chuyên biệt (như io_uring, một số cờ ptrace đặc thù) chưa được hỗ trợ đầy đủ trong gVisor.

### Khi nào cần nâng cấp lên Phương án B (MicroVM / Sandbox chuyên dụng):
- Khi hệ thống yêu cầu chạy workload không tin cậy của bên thứ ba trong mô hình đa khách hàng (multi-tenant) với SLA bảo mật pháp lý cao.
- Khi tác vụ cần quyền `root` thực sự hoặc cần nạp kernel module riêng.
- Khi tải I/O biên dịch vượt quá ngưỡng chấp nhận được của gVisor, cần chuyển sang MicroVM (Firecracker / Cloud Hypervisor) hoặc dịch vụ external sandbox có kiểm soát.
