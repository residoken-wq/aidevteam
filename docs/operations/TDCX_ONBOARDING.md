# Onboarding repo `tdcx` vào Control Center: GitHub bước 1 (chỉ đọc)

> **Quyết định:** D-2026-12-12-05 (D-4: bật theo 2 bước, đọc trước, ghi sau). Liên quan: [GITHUB_APP.md](./GITHUB_APP.md) §3, §6; [AUTH_SETUP.md](./AUTH_SETUP.md).
> **Ai làm:** Owner (`residoken-wq`) làm trên GitHub và trên VPS. Claude chỉ soạn hướng dẫn, không thao tác cấu hình GitHub hay VPS (CLAUDE.md §0, §7).
> **Bí mật:** không dán private key, webhook secret hay nội dung `app.env` vào chat, issue hay repo. Không `cat` các file đó khi báo kết quả.
> **Tên repo thật** không ghi vào repo (R-28). Trong tài liệu này dùng `<owner>/<repo-tdcx>`.

## 0. Hiện trạng (theo `GITHUB_APP.md`)

- App `conixaicenter`, App ID `6002521`, Installation ID `187716338`, đã cài trên 5 repo được chọn.
- Quyền giai đoạn 2 đã duyệt (D-2026-12-01-06): Pull requests, Issues, Checks Read & write; Contents Read-only.
- Release 0.5 (OPS-09) đã có service `worker` và chỗ mount key. `host.env` đang để trống `GITHUB_APP_PRIVATE_KEY_HOST_FILE`, nên mọi vòng GitHub đang tắt.

## 1. B-3: thêm repo `tdcx` vào App đã cài

App đã có installation, nên **không cài mới**. Chỉ thêm repo vào installation hiện có:

1. Đăng nhập GitHub bằng `residoken-wq`.
2. Avatar góc phải → **Settings** → mục *Integrations* → **Applications** → tab **Installed GitHub Apps**.
3. Dòng `conixaicenter` → **Configure**.
4. Phần **Repository access**: giữ **Only select repositories** → **Select repositories** → chọn repo tdcx. Không chuyển sang *All repositories*.
5. **Save**.
6. Báo lại cho Claude:
   - đã thêm xong;
   - số repo đang chọn (kỳ vọng 6).

   Gửi tên `<owner>/<repo-tdcx>` trong chat là được (không bí mật), nhưng Claude sẽ không ghi tên này vào repo.

> Nhãn menu GitHub có thể khác theo thời điểm (`UNVERIFIED`). Đường tắt: `https://github.com/settings/installations` rồi chọn **Configure** ở dòng `conixaicenter`.

## 2. B-4: đặt private key trên VPS

Cần file `.pem` của App. Nếu không còn giữ file cũ:
1. GitHub → Settings → Developer settings → GitHub Apps → `conixaicenter` → **Private keys** → **Generate a private key**.
2. Sau khi bước 6 chạy ổn thì xoá key cũ không dùng.

Trên VPS (chạy bằng `sudo`):

```bash
sudo install -d -m 755 /etc/aidevteam
sudo install -o 1000 -g 1000 -m 600 /dev/null /etc/aidevteam/github-app.pem
sudo nano /etc/aidevteam/github-app.pem      # dán nội dung .pem, lưu lại
sudo stat -c '%a %u %s' /etc/aidevteam/github-app.pem
```

Kỳ vọng `stat` in ra `600 1000 <số byte lớn hơn 0>`. Chỉ gửi dòng này cho Claude, **không** gửi nội dung file.

Xoá file `.pem` đã tải về máy cá nhân sau khi chép xong.

## 3. B-4: sửa `host.env` và `app.env`

**`/opt/aidevteam/host.env`:** thêm hoặc sửa một dòng:

```text
GITHUB_APP_PRIVATE_KEY_HOST_FILE=/etc/aidevteam/github-app.pem
```

**`/etc/aidevteam/app.env`** (hoặc đường dẫn `APP_ENV_FILE` đang dùng): thêm các dòng sau. Giá trị webhook secret do anh/chị tự nhập và phải trùng với ô *Webhook secret* trong trang App. Nếu không còn nhớ giá trị cũ, đặt giá trị mới ở cả hai nơi; sinh bằng `openssl rand -hex 32`.

```text
GITHUB_APP_ID=6002521
GITHUB_APP_INSTALLATION_ID=187716338
GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/github_app_private_key
GITHUB_WEBHOOK_ENABLED=true
GITHUB_WEBHOOK_SECRET=<tự nhập, tối thiểu 32 ký tự>
GITHUB_SYNC_ENABLED=true
GITHUB_RECONCILE_ENABLED=true
```

**Bước 1 không bật** các cờ ghi sau. Chúng để dành cho bước 2, khi Owner xác nhận lại:
- `GITHUB_ISSUES_ENABLED`
- `GITHUB_CHECKS_PUBLISH_ENABLED`
- `CLAUDE_PR_REVIEW_ENABLED`
- `CLAUDE_MANAGER_ENABLED`

Nếu một cờ bật mà thiếu biến bắt buộc, `api` hoặc `worker` dừng khi khởi động và log tên biến thiếu.

## 4. Áp dụng cấu hình

```bash
cd /opt/aidevteam
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d api worker
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml ps
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml logs --tail 50 worker
```

Kỳ vọng:
- `api` và `worker` ở trạng thái `running`;
- log `worker` không có lỗi cấu hình và có dòng `worker started`.

Gửi Claude phần `ps` và các dòng log lỗi nếu có. Log không chứa secret.

## 5. Kiểm tra webhook

1. GitHub → Settings → Developer settings → GitHub Apps → `conixaicenter` → **Advanced** → **Recent Deliveries**.
2. Chọn lần `ping` gần nhất (hoặc bất kỳ delivery nào) → **Redeliver**.
3. Kỳ vọng response `202`.
   - Nếu `401`: webhook secret ở hai nơi không khớp.
   - Nếu `403` `app_mismatch`: header target của GitHub khác App ID. Audit `github.webhook_app_mismatch` ghi giá trị thật; báo Claude để đối chiếu (`GITHUB_APP.md` §4 mục 4).
4. Báo lại mã response và giá trị hai header `X-GitHub-Hook-Installation-Target-Type` / `-ID` của lần đó.

## 6. Gắn repo vào project tdcx

Repo xuất hiện trong bảng `github_repositories` sau khi webhook `installation_repositories` tới, hoặc sau khi bấm nút **Đồng bộ từ GitHub** trên tab GitHub của project. Sau đó gắn repo vào project (trên tab GitHub của project hoặc bằng CLI):

```bash
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js repo list <org_slug>
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js repo link <org_slug> <project_slug_tdcx> <owner>/<repo-tdcx>
```

Nếu lệnh báo `repository not found in github_repositories`, vào tab GitHub của project và bấm nút **Đồng bộ từ GitHub**, sau đó chạy lại.

## 7. Nghiệm thu bước 1

| # | Kiểm tra | Cách xem | Trạng thái |
|---|---|---|---|
| 1 | App có quyền trên repo tdcx | Trang Configure của App (mục 1) | `CHƯA CHẠY` |
| 2 | Key đúng quyền | `stat` ra `600 1000` (mục 2) | `CHƯA CHẠY` |
| 3 | `api`, `worker` chạy, không lỗi cấu hình | `ps` + log (mục 4) | `CHƯA CHẠY` |
| 4 | Webhook trả `202` | Recent Deliveries (mục 5) | `CHƯA CHẠY` |
| 5 | Repo gắn vào project tdcx | `repo link` thành công (mục 6) | `CHƯA CHẠY` |
| 6 | Trang `/projects/<project_slug_tdcx>/github` thấy PR và check | Trình duyệt | `CHƯA CHẠY` |

Bước 2 (tạo issue, đăng check, Claude review với ngân sách 50 USD/tháng theo D-2026-12-12-06) có hướng dẫn riêng sau khi bước 1 đạt đủ 6 mục.
