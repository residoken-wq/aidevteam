# Runbook đổi KEK mã hoá envelope (SEC-4, ADR-015 §2.5)

> **Lưu ý bảo mật:** Tài liệu này **chỉ ghi tên file và tên biến môi trường** — tuyệt đối **không** ghi giá trị KEK, DEK, API key, domain hay IP.
> **Trạng thái trên VPS:** Các lệnh dưới đây đối chiếu theo `USAGE_ANALYTICS.md` §5 và `deploy/compose.yaml`, **chưa chạy trên VPS thực tế (`UNVERIFIED`)**.

---

## 1. Điều kiện tiên quyết

- Người vận hành có quyền SSH vào VPS chứa Docker stack Control Center.
- Tài khoản thực hiện (`<actor_github_user_id>`) đã có trong bảng `user_allowlist`.
- Thư mục KEK trên host `/etc/aidevteam/kek` (chủ sở hữu uid `1000` = user `node` trong image, quyền `0500`) được khai báo trong `/opt/aidevteam/host.env` bằng `PROVIDER_SECRET_KEK_HOST_DIR=/etc/aidevteam/kek`; `deploy/compose.yaml` (OPS-18) mount thư mục này chỉ đọc vào `api` và `worker` tại `/run/secrets/kek`, khớp `PROVIDER_SECRET_KEK_DIR`.
  - Bản `compose.yaml` trên VPS phải có dòng mount này (cài từ release có OPS-18). Bản cũ hơn không mount, nên `db:` secret store không bật được dù `app.env` đã đúng.
- **Không** xoá file KEK cũ (`aidev-kek-v<OLD>`) trước khi bước kiểm tra `--dry-run` báo `0` bản ghi còn lại. Thiếu file KEK cũ sẽ khiến lệnh `rewrap` dừng và fail closed, đồng thời tiến trình `api` không giải mã được các bản ghi chưa bọc lại.

---

## 2. Quy trình xoay vòng KEK từ phiên bản `<OLD>` sang `<N>`

### Bước 1 — Tạo file KEK mới trên host

Tạo 32 byte ngẫu nhiên (256-bit), ghi dạng hex (64 ký tự) vào file `aidev-kek-v<N>` trong thư mục KEK trên host, chủ sở hữu uid `1000`, quyền `0400` (`UNVERIFIED` trên VPS thực tế). File thuộc `root` thì container (user `node`) không đọc được và `db:` store tắt:

```sh
openssl rand -hex 32 | sudo tee /etc/aidevteam/kek/aidev-kek-v<N> >/dev/null
sudo chown 1000:1000 /etc/aidevteam/kek/aidev-kek-v<N>
sudo chmod 0400 /etc/aidevteam/kek/aidev-kek-v<N>
```

Kiểm tra nhanh trên host (`UNVERIFIED`):
- File `aidev-kek-v<N>` là regular file (không phải symlink), chủ sở hữu `1000:1000`, quyền `0400` (không mở cho group/other).
- Không in nội dung file ra terminal/log/chat.
- File KEK cũ (`aidev-kek-v<OLD>`) vẫn giữ nguyên trong `/etc/aidevteam/kek`.

### Bước 2 — Đặt vào thư mục mount chỉ đọc và kiểm tra biến môi trường

Trong `/etc/aidevteam/app.env` (quyền `0600`), bảo đảm các biến sau trỏ tới thư mục mount chỉ đọc trong container:

- `PROVIDER_SECRET_KEK_DIR=/run/secrets/kek`
- `PROVIDER_SECRET_KEK_CURRENT=<N>`

> **Quan trọng:** Không copy KEK vào `app.env`, repo, hoặc bản backup DB. KEK chỉ nằm trong file mount chỉ đọc trên host.

### Bước 3 — Tạo lại dịch vụ `api` (và `worker`)

Cập nhật `PROVIDER_SECRET_KEK_CURRENT=<N>` xong, tạo lại các container sử dụng khoá (`UNVERIFIED` trên VPS thực tế) — `restart` không nạp lại `app.env` (`env_file` chỉ đọc khi tạo container):

```sh
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --no-deps --force-recreate api worker
```

Từ thời điểm này, key mới tạo trên UI/API sẽ được mã hoá bằng `aidev-kek-v<N>`, còn key cũ vẫn giải mã được bằng `aidev-kek-v<OLD>`.

### Bước 4 — Chạy `rewrap --dry-run` để kiểm tra số bản ghi

```sh
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js provider secret rewrap --to-kek <N> <actor_github_user_id> --dry-run
```

Kiểm tra kết quả in ra:
- `dry_run=true`
- `by_version=...` cho thấy số bản ghi đang nằm ở các phiên bản cũ (`remaining=<số bản ghi cần bọc lại>`).
- Bước này chỉ đọc và đếm, không ghi DB hay `audit_events`.

### Bước 5 — Chạy `rewrap` thật

```sh
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js provider secret rewrap --to-kek <N> <actor_github_user_id>
```

Tuỳ chọn: thêm `--batch <n>` (mặc định `100`, tối đa `10000`) nếu cần điều chỉnh kích thước lô transaction.

Hành vi an toàn của lệnh:
- Xác nhận `<actor_github_user_id>` nằm trong `user_allowlist`.
- Kiểm tra file `aidev-kek-v<N>` và **mọi** file `aidev-kek-v<OLD>` đang được DB tham chiếu đều tồn tại trước khi mở transaction ghi; nếu thiếu bất kỳ file nào thì dừng và không ghi gì.
- Mỗi lô chạy trong một transaction riêng (`SELECT ... FOR UPDATE`), dùng `rewrapProviderSecret` để giải bọc DEK bằng KEK cũ, mã hoá lại payload với AAD mới chứa `kek_version = <N>` và bọc DEK bằng KEK `<N>`, cập nhật `kek_version` và `rotated_at`, rồi ghi audit `provider.secret_rewrapped` (`from_versions`, `to_version`, `count`).
- Nếu có lỗi giữa chừng, lô bị lỗi tự động rollback; các lô trước đó giữ nguyên và có thể chạy lại cùng lệnh (idempotent).

### Bước 6 — Xác minh lại bằng `--dry-run` trước khi gỡ KEK cũ

Chạy lại `--dry-run`:

```sh
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js provider secret rewrap --to-kek <N> <actor_github_user_id> --dry-run
```

**Chỉ tiếp tục Bước 7 khi output xác nhận `remaining=0` và `remaining_by_version=none`** (tức `0` bản ghi còn ở phiên bản KEK cũ).

### Bước 7 — Gỡ KEK cũ và tạo lại container

Sau khi `--dry-run` báo `0` bản ghi dùng phiên bản cũ (`UNVERIFIED` trên VPS thực tế):

```sh
sudo rm /etc/aidevteam/kek/aidev-kek-v<OLD>
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --no-deps --force-recreate api worker
```

Tạo lại container để xoá bản sao KEK cũ khỏi bộ nhớ của các tiến trình đang chạy.
