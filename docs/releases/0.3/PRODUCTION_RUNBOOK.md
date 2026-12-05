# Release 0.3: Production runbook (train 06/12/2026, 14:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (CLAUDE.md §0, §2-1).
> Image và SHA lấy từ `RELEASE_MANIFEST.md` cùng thư mục. Không dán secret, token, mật khẩu hay `DATABASE_URL` vào chat, issue hay file này.
>
> Khác Release 0.2:
> - **Lần đầu dùng `release.sh`**: một lệnh làm pull → kiểm tra cờ → backup → migrate → deploy → smoke → in tóm tắt. Vì vậy chạy `--dry-run` trước (A6);
> - policy 1.0.2: duyệt `/approve-production` **trước** deploy, `/approve-uat` **sau** UAT trên production;
> - 2 migration mới (0031, 0032). 0032 cần bảng `release_approvals` rỗng (A5);
> - `deploy.sh`, `backup.sh`, `restore.sh`, `smoke.sh` **không đổi** so với 0.2.

## A. Chuẩn bị (làm trước 14:00, chưa cần approval)

- [ ] **A1. Lấy script mới.** Chỉ `release.sh` là mới; các script khác giữ bản đang có.
  ```bash
  rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src && git -C /tmp/aidevteam-src log --oneline -1
  sudo install -o root -g root -m 755 /tmp/aidevteam-src/deploy/release.sh /opt/aidevteam/release.sh
  ls -l /opt/aidevteam/{release,deploy,backup,smoke}.sh
  ```
  - Commit in ra phải là `0c31870`, hoặc mới hơn nhưng chỉ thêm tài liệu release.
  - Phải thấy đủ 4 script. `release.sh` gọi `deploy.sh`, `backup.sh`, `smoke.sh` trong cùng thư mục `/opt/aidevteam`.
- [ ] **A2. Tạo file release-env** `/etc/aidevteam/release-0.3.env`. File này **không chứa secret**: mật khẩu DB vẫn chỉ nằm trong `.pgpass`.
  ```bash
  sudo tee /etc/aidevteam/release-0.3.env >/dev/null <<'EOF'
  API_IMAGE=ghcr.io/residoken-wq/aidevteam-api@sha256:7493203cd9afcd398fe89bdc48335a5a2d81a8d9b8b38613394c7121a1dcf8a7
  WEB_IMAGE=ghcr.io/residoken-wq/aidevteam-web@sha256:6e0d7834bb259da3e64d3107f094215401cb18d694c33ae4df1f41d1b1eb838a
  HEALTH_URLS=http://127.0.0.1:3001/health/ready http://192.168.250.40:3301/health
  SMOKE_API_URL=http://127.0.0.1:3001
  SMOKE_WEB_URL=http://192.168.250.40:3301
  PUBLIC_URL=https://aicenter.conix.cloud
  BACKUP_DIR=/var/backups/aidevteam
  PGHOST=192.168.250.40
  PGUSER=aidevteam
  PGDATABASE=aidevteam
  PGPASSFILE=/home/<user vận hành>/.pgpass
  APP_ENV_FILE=/etc/aidevteam/app.env
  EOF
  sudo sed -i 's/^  //' /etc/aidevteam/release-0.3.env
  sudo chown root:root /etc/aidevteam/release-0.3.env && sudo chmod 600 /etc/aidevteam/release-0.3.env
  ```
  - Sửa dòng `PGPASSFILE` thành đường dẫn tuyệt đối tới file `.pgpass` mà lệnh backup ở Release 0.2 đã dùng. Lý do: `release.sh` chạy bằng `sudo` nên HOME là `/root`. `release.sh` **không mở** file này, chỉ chuyển đường dẫn cho `backup.sh`.
  - Lệnh `sed` bỏ 2 dấu cách thụt đầu dòng (nếu có). Parser từ chối dòng có khoảng trắng đầu dòng hoặc CRLF.
  - **Không** đặt dấu ngoặc kép quanh giá trị `HEALTH_URLS`; parser từ chối.
- [ ] **A3. Pull image trước.** Việc này không đổi trạng thái đang chạy.
  ```bash
  sudo docker pull ghcr.io/residoken-wq/aidevteam-api@sha256:7493203cd9afcd398fe89bdc48335a5a2d81a8d9b8b38613394c7121a1dcf8a7
  sudo docker pull ghcr.io/residoken-wq/aidevteam-web@sha256:6e0d7834bb259da3e64d3107f094215401cb18d694c33ae4df1f41d1b1eb838a
  ```
- [ ] **A4. Kiểm tra `app.env` không bật cờ nào.** Lệnh chỉ in **tên** biến, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED|RELEASE_APPROVAL_VERIFY_ENABLED)=true' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** `none set`. Nếu có dòng nào được in ra, dừng lại và báo Claude. `release.sh` cũng kiểm tra lại ở bước 3 và hỏi `yes` nếu có cờ bật; khi đó trả lời **không** và báo Claude.
- [ ] **A5. Kiểm tra điều kiện của migration 0032** (manifest §5). Chạy bằng user vận hành, dùng `.pgpass` như khi backup:
  ```bash
  psql -h 192.168.250.40 -U aidevteam -d aidevteam -tAc "SELECT count(*) FROM release_approvals;"
  ```
  **Mong đợi:** `0`. Nếu khác `0`: **dừng, không deploy**, báo Claude con số (không gửi nội dung hàng).
- [ ] **A6. Dry-run `release.sh`.** Dùng URL approval giả nhưng đúng định dạng, đặt trong ngoặc kép:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.3.env --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR manifest>#issuecomment-1" --dry-run
  ```
  **Mong đợi:**
  - lần lượt các bước `==> [1/8]` … `[8/8]`;
  - các dòng `DRY-RUN: skip backup.sh`, `DRY-RUN: skip migrate status/up`;
  - `deploy.sh --dry-run` in lệnh `docker compose … pull/up`;
  - exit 0, không có `ERROR`/`die`.

  Lỗi ở bước 1 (ví dụ `release-env must be owned by root`, `invalid line`, `unknown key`) thì sửa file A2 rồi chạy lại. Gửi Claude dòng lỗi nếu không rõ.

## B. Owner duyệt (gần 14:00 ngày 06/12)

- [ ] **B1.** Comment trên PR manifest Release 0.3 (ô "Add a comment"), **đúng một dòng**, không sửa sau khi gửi:
  ```
  /approve-production <release_manifest_digest>
  ```
  - Digest nằm trong mô tả PR.
  - Approval có hiệu lực **120 phút** tính từ lúc comment (`ttl_minutes` của policy 1.0.2), nên comment ngay trước bước C.
  - Comment bị sửa thì không hợp lệ (policy 1.0.2); khi đó comment lại một dòng mới.
- [ ] **B2.** Claude đối chiếu qua GitHub API:
  - tác giả là ID `228839459`;
  - digest khớp;
  - thời điểm comment.

  Người vận hành lấy link comment (nút `…` → "Copy link", dạng `…/pull/<N>#issuecomment-<ID>`).

## C. Release (một lệnh)

- [ ] **C1.** Chạy lệnh A6, **bỏ** `--dry-run`, thay URL giả bằng link comment B2, và thêm `--skip-public-smoke`:
  ```bash
  sudo /opt/aidevteam/release.sh --release-env /etc/aidevteam/release-0.3.env --approval-ref "<link comment /approve-production>" --skip-public-smoke
  ```
  - Bỏ smoke domain công khai vì trên VPS gọi domain của chính nó luôn timeout (`curl_exit=28`, đã gặp ở 0.2). Domain được kiểm ở E1.
  - Script lần lượt:
    1. preflight;
    2. pull;
    3. kiểm tra cờ;
    4. **backup**, in `file=… sha256=…`;
    5. **migrate**: `status` → `up` (0031, 0032) → `status` còn 0 pending;
    6. **deploy** + health check;
    7. smoke;
    8. in khối tóm tắt.

  **Mong đợi:** exit 0, khối tóm tắt cuối có backup, migration `0031_release_manifests 0032_release_approval_receipts`, `result=OK`, smoke PASS.

Nếu lỗi:

| Dừng ở bước | Trạng thái | Việc cần làm |
|---|---|---|
| 1–4 | Chưa đổi gì trên production | Gửi Claude dòng lỗi |
| 5 (migrate) | Bản 0.2 vẫn chạy. Một phần migration có thể đã áp; DB mới hơn image vẫn được chấp nhận | Dừng, gửi Claude output bước 5. **Không** chạy `migrate down` |
| 6 (`HEALTH_FAILED`) | `deploy.sh` đã tự quay về 0.2 | Dừng, gửi Claude dòng cuối `/opt/aidevteam/deploy.log` |
| 7 (smoke fail) | Bản 0.3 đang chạy, script **không** tự rollback | Xem mục G rồi quyết định |

## D. Kiểm tra sau deploy

- [ ] **D1. Policy đã nạp đúng phiên bản.** Lệnh chỉ in dòng log về policy:
  ```bash
  sudo docker ps --format '{{.Names}}  {{.Image}}'
  sudo docker logs <tên container api> 2>&1 | grep -E 'policy_' | tail -3
  ```
  **Mong đợi:** `policy_loaded version=1.0.2`. Nếu thấy dòng báo lỗi policy, báo Claude. API vẫn chạy được, nhưng evaluator sẽ fail closed.

## E. Sau deploy

- [ ] **E1. Smoke domain công khai từ máy ngoài VPS** (chỉ GET, không đăng nhập):
  ```bash
  curl -sSI https://aicenter.conix.cloud/ | grep -iE '^(HTTP/|strict-transport-security|x-content-type-options|content-security-policy)'
  ```
  **Mong đợi:** dòng `HTTP/… 200` hoặc redirect về `/login` cùng domain, và đủ 3 header HSTS, `X-Content-Type-Options`, CSP. Không có `curl`: mở trang bằng trình duyệt, DevTools → Network, xem response header.
- [ ] **E2. UAT trên production** tại `https://aicenter.conix.cloud`, chỉ dùng dữ liệu giả `Test …`:
  1. Đăng nhập bằng GitHub, vào dashboard. Dữ liệu cũ còn nguyên.
  2. Mở một project → Kanban → một task, không lỗi. Duyệt contract vẫn hoạt động như 0.2.
  3. **Approval Center** mở được. Mục "release chờ duyệt" trống (chưa có manifest trong DB). **Không** có nút duyệt nào (O-07).
  4. Trang **`/inbox`** mở được, hiện trạng thái trống hoặc danh sách chỉ đọc, không lỗi.
  5. **Không** thấy khung "Tạo issue" hay nút "Claude review", vì cờ đang tắt.
  6. Đăng xuất.
- [ ] **E3. Ký UAT.** Comment `/approve-uat <cùng digest>` trên PR manifest. Theo policy 1.0.2, UAT ký **sau** deploy. Nếu mục 1, 2 hoặc 3 fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

Gửi Claude **khối tóm tắt** `release.sh` in ra ở bước 8, cùng kết quả D1, E1, E2. Khối này đã có:
- giờ deploy (UTC);
- image;
- file backup và checksum;
- migration đã chạy;
- dòng cuối `deploy.log`;
- smoke.

Khối tóm tắt không chứa secret. Claude soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md` (`pnpm release:report`). **Không** gửi secret hay nội dung `app.env`.

## G. Rollback

```bash
sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
```
- Lệnh quay về image 0.2 (`release.prev.env`). Schema giữ ở 0032 (an toàn, manifest §5).
- **Không** chạy `migrate down`.
- Nếu lỗi dữ liệu: khôi phục file backup bước C1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định.
