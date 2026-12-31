# Bản sao backup ngoài VPS (R-33 / OPS-02)

> Quyết định D-2026-12-04-04 (Owner, 04/12/2026): máy 1 kéo backup về thư mục Google Drive for Desktop, dùng tài khoản Gmail cá nhân, **bắt buộc mã hoá bằng `age`** trước khi file rời VPS (PACE policy mục 3).
> Người thực hiện: **Owner**. Claude không thao tác trên VPS production, không giữ key. Mọi lệnh dưới đây do Owner chạy.

## 1. Thiết kế

```text
VPS 192.168.250.40                                      Máy 1 (Windows)                    Google Drive
02:30  backup.sh ──► /var/backups/aidevteam/*.dump  (bản rõ, chỉ root đọc)
02:45  backup-offsite-encrypt.sh
         └─► /var/backups/aidevteam-offsite/*.dump.age  (mã hoá, nhóm aidevteam-offsite đọc)
                         ▲  scp (user aidevteam-offsite, SSH key riêng, chỉ đọc bản mã hoá)
08:00                    └──────── pull-offsite-backup.ps1 ──► G:\My Drive\aidevteam-backup ──► đồng bộ lên Drive
```

- **Bản rõ không rời VPS.** Máy 1 và Google Drive chỉ chứa file `.age`.
- **Private key `age` chỉ do Owner giữ offline** (password manager và một bản dự phòng). Key không nằm trên VPS, trong Drive hay trong repo. Cả hai script đều tự từ chối chạy nếu phát hiện private key ở sai chỗ.
- **Phạm vi của user SSH `aidevteam-offsite`:** user này không có sudo, chỉ đọc được thư mục bản mã hoá. Nếu lộ SSH key, người khác chỉ lấy được bản mã hoá.
- **Số bản giữ lại:** 14 bản dump ở mỗi nơi (VPS và Drive).
- **Neo niêm phong audit (P1-08F):** `backup.sh` ghi thêm `aidevteam-<UTC>.anchor.jsonl` khi có lô niêm phong. File này đi cùng đường: mã hoá thành `.anchor.jsonl.age`, kéo về sau các bản dump, và **không** bị xoá theo số bản giữ lại. Neo lỗi làm script báo lỗi (VPS exit 2, máy 1 exit 1) nhưng không giữ lại bản dump nào. Cách dùng: `AUDIT_SEAL.md` §3.

| Thành phần | File trong repo | Test |
|---|---|---|
| Mã hoá trên VPS | `deploy/backup-offsite-encrypt.sh` | `bash tests/backup/test_offsite_encrypt.sh` (CI, job `ci`) |
| Kéo về máy 1 | `deploy/windows/pull-offsite-backup.ps1` | `powershell -NoProfile -ExecutionPolicy Bypass -File tests/backup/test_pull_offsite.ps1` (chạy trên Windows) |

## 2. Các bước Owner thực hiện

### B1. Tạo cặp key `age`
Làm trên máy cá nhân của Owner. **Không** làm trên VPS, **không** đặt key trong thư mục Drive.

1. Cài `age`. Trang phát hành chính thức: <https://github.com/FiloSottile/age/releases>. Trên Windows có thể dùng winget, nhưng ID gói cần kiểm tra bằng `winget search age` (`UNVERIFIED`).
2. Tạo key:
   ```text
   age-keygen -o aidevteam-backup-key.txt
   ```
   Lệnh in ra dòng `Public key: age1...`. Đó là **public key**, dùng ở B3.
3. Mở file `aidevteam-backup-key.txt`. Chép toàn bộ nội dung, gồm dòng `AGE-SECRET-KEY-1...`, vào password manager. Tạo thêm một bản dự phòng offline (USB cất riêng hoặc giấy).
4. **Xoá file `aidevteam-backup-key.txt`** sau khi đã lưu.
   **Mất private key nghĩa là mất khả năng khôi phục mọi bản backup ngoài VPS.**

### B2. Cập nhật script trên VPS
```text
rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src
sudo cp /tmp/aidevteam-src/deploy/backup-offsite-encrypt.sh /opt/aidevteam/ && sudo chmod 755 /opt/aidevteam/backup-offsite-encrypt.sh
sudo apt-get install -y age && age --version
```
Kết quả mong đợi: `age --version` in ra số phiên bản. Sau đó chạy `age --help` để xác nhận có hai cờ `-R` và `-o`.

Khi script này đổi (ví dụ P1-08F thêm file neo), chạy lại B2: bước chuẩn bị release không cài `backup-offsite-encrypt.sh`. `backup.sh` thì được release so sánh và cài như các script khác.

### B3. Tạo public key, nhóm và user chỉ đọc trên VPS
```text
echo 'age1...THAY_BẰNG_PUBLIC_KEY_Ở_B1...' | sudo tee /etc/aidevteam/backup-age-recipients.txt && sudo chmod 644 /etc/aidevteam/backup-age-recipients.txt
sudo groupadd --system aidevteam-offsite
sudo useradd --create-home --shell /bin/bash --gid aidevteam-offsite aidevteam-offsite && sudo passwd -l aidevteam-offsite
```
Chỉ dán **public key** (`age1...`). Script sẽ dừng nếu file này chứa `AGE-SECRET-KEY`.

### B4. Chạy thử mã hoá, rồi đặt lịch
```text
sudo /opt/aidevteam/backup-offsite-encrypt.sh && sudo ls -l /var/backups/aidevteam-offsite
```
Kết quả mong đợi:
- log có dòng `offsite encrypted file=aidevteam-….dump.age`;
- file có quyền `-rw-r-----`, chủ `root`, nhóm `aidevteam-offsite`.

Đặt lịch chạy lúc 19:45 UTC (02:45 giờ Việt Nam), sau cron backup 15 phút:
```text
echo '45 19 * * * root /opt/aidevteam/backup-offsite-encrypt.sh >> /var/log/aidevteam-backup.log 2>&1' | sudo tee /etc/cron.d/aidevteam-backup-offsite && sudo chmod 644 /etc/cron.d/aidevteam-backup-offsite
```

### B5. Tạo SSH key trên máy 1 và cấp quyền đọc
1. **Trên máy 1 (PowerShell)**, kiểm tra máy 1 tới được cổng SSH của VPS. Lần kiểm tra LAN trước từng bị timeout ở firewall.
   ```text
   Test-NetConnection 192.168.250.40 -Port 22
   ```
   `TcpTestSucceeded : False` → cần mở firewall cho đúng IP máy 1 tới cổng 22, hoặc chọn máy khác để kéo backup.
2. **Trên máy 1**, tạo key không passphrase để chạy tự động. Key này chỉ đọc được bản mã hoá.
   ```text
   ssh-keygen -t ed25519 -f $env:USERPROFILE\.ssh\aidevteam_offsite_ed25519 -N '""' -C aidevteam-offsite-pull
   Get-Content $env:USERPROFILE\.ssh\aidevteam_offsite_ed25519.pub
   ```
3. **Trên VPS**, dán public key vừa in, có giới hạn. Thay `<IP_MÁY_1>` bằng IP LAN của máy 1:
   ```text
   sudo install -d -m 700 -o aidevteam-offsite -g aidevteam-offsite /home/aidevteam-offsite/.ssh
   echo 'restrict,from="<IP_MÁY_1>" ssh-ed25519 AAAA...THAY... aidevteam-offsite-pull' | sudo tee /home/aidevteam-offsite/.ssh/authorized_keys
   sudo chown aidevteam-offsite:aidevteam-offsite /home/aidevteam-offsite/.ssh/authorized_keys && sudo chmod 600 /home/aidevteam-offsite/.ssh/authorized_keys
   ```
4. **Trên máy 1**, kết nối lần đầu để chấp nhận host key. Script chạy với `StrictHostKeyChecking=yes`.
   ```text
   ssh -i $env:USERPROFILE\.ssh\aidevteam_offsite_ed25519 aidevteam-offsite@192.168.250.40 ls -1 /var/backups/aidevteam-offsite
   ```
   Kết quả mong đợi: danh sách file `.age`. Thử `ls /var/backups/aidevteam` phải bị `Permission denied`.

### B6. Chạy thử trên máy 1, rồi đặt lịch
1. Tạo thư mục trong Google Drive for Desktop, ví dụ `G:\My Drive\aidevteam-backup`. Ổ `G:` tuỳ máy.
2. Chạy thử. Lần đầu dùng `-DryRun`, sau đó chạy lại không có `-DryRun`:
   ```text
   powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\admin\Documents\GitHub\aidevteam\deploy\windows\pull-offsite-backup.ps1 -RemoteHost aidevteam-offsite@192.168.250.40 -IdentityFile $env:USERPROFILE\.ssh\aidevteam_offsite_ed25519 -DestDir "G:\My Drive\aidevteam-backup" -LogFile $env:USERPROFILE\aidevteam-offsite.log -DryRun
   ```
3. Đặt lịch chạy lúc 08:00 hằng ngày, dưới tài khoản Windows đang đăng nhập (Drive chỉ mount khi đã đăng nhập):
   ```text
   schtasks /create /tn aidevteam-offsite-backup /sc daily /st 08:00 /tr "powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\admin\Documents\GitHub\aidevteam\deploy\windows\pull-offsite-backup.ps1 -RemoteHost aidevteam-offsite@192.168.250.40 -IdentityFile C:\Users\admin\.ssh\aidevteam_offsite_ed25519 -DestDir \"G:\My Drive\aidevteam-backup\" -LogFile C:\Users\admin\aidevteam-offsite.log"
   ```
   Script chạy từ bản checkout repo trên máy 1. Sau khi PR được merge, `git pull` để có bản mới nhất.

### B7. Diễn tập khôi phục từ Drive (bắt buộc, ít nhất 1 lần)
1. Trên máy có `age` và PostgreSQL, tải một file `.age` từ Drive.
2. Lấy private key từ password manager ra một file tạm, ví dụ `key.txt`, rồi giải mã:
   ```text
   age -d -i key.txt -o aidevteam-….dump aidevteam-….dump.age
   ```
3. Restore vào DB rỗng bằng `deploy/restore.sh`, như U8-1 trong runbook.
4. **Xoá** file `key.txt` và file `.dump` bản rõ ngay sau khi xong.
5. Ghi kết quả (ngày, `schema_version`) vào `ENVIRONMENT_INVENTORY.md`. Khi đó R-33 mới chuyển sang `Giảm`.

## 3. Kiểm tra hằng ngày
- **VPS:** `tail -5 /var/log/aidevteam-backup.log` có cả dòng `backup ok` và `offsite done encrypted=1 … anchors=1` (`anchors=0` khi niêm phong audit chưa bật).
- **Máy 1:** `Get-Content $env:USERPROFILE\aidevteam-offsite.log -Tail 3` có dòng `copied file=…`.
- **Google Drive:** file `.age` mới nhất trên web Drive có ngày hôm nay.

## 4. Rủi ro còn lại
| Rủi ro | Mức xử lý |
|---|---|
| Mất private key `age` thì không khôi phục được bản ngoài VPS | Lưu 2 nơi offline (B1); diễn tập B7 |
| Máy 1 tắt thì Drive chậm cập nhật | VPS vẫn giữ 14 bản; máy 1 bật lại sẽ tự kéo các bản còn thiếu |
| Tài khoản Gmail cá nhân bị chiếm | Kẻ chiếm chỉ thấy bản mã hoá; nên bật 2FA cho tài khoản Google |
| SSH key trên máy 1 không có passphrase | `restrict`, `from=`, user không sudo, chỉ đọc bản mã hoá |
