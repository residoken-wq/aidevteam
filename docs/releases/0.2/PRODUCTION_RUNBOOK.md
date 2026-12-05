# Release 0.2: Production runbook (05/12/2026, 14:00)

> Người thao tác: Owner/người vận hành, trên VPS `192.168.250.40`. Claude **không** deploy và không thao tác trên production (CLAUDE.md §0, §2-1).
> Image và SHA lấy từ `RELEASE_MANIFEST.md` cùng thư mục. Không dán secret, token hay `DATABASE_URL` vào chat, issue hay file này.
> Khác Release 0.1:
> - không cài mới VPS, OAuth App hay firewall;
> - `deploy.sh`, `backup.sh`, `restore.sh` **không đổi** so với 0.1;
> - có 5 migration mới (0026–0030);
> - đã có bản trước, nên `--rollback` dùng được.

Đặt biến **trong đúng phiên shell sẽ chạy mọi bước bên dưới**. Mở shell mới hay chuyển sang `sudo -i` thì biến mất; khi đó lệnh `docker pull` báo "requires 1 argument" (đã gặp ngày 05/12).
```bash
API=ghcr.io/residoken-wq/aidevteam-api@sha256:95bb6fcd49f777bb29782b7f9a7149060c373f98529167f19b3448c206fa4bf8
WEB=ghcr.io/residoken-wq/aidevteam-web@sha256:df131928a033bae31ff24cbdc5af297442e990134f50c2375e03b54904771060
echo "$API"; echo "$WEB"   # phải in đủ 2 image; rỗng thì gán lại
```

## A. Chuẩn bị (làm trước 14:00, chưa cần approval)

- [ ] **A1. Lấy script smoke.** Các script deploy khác không đổi.
  ```bash
  rm -rf /tmp/aidevteam-src && git clone --depth 1 --branch main https://github.com/residoken-wq/aidevteam.git /tmp/aidevteam-src && git -C /tmp/aidevteam-src log --oneline -1
  sudo cp /tmp/aidevteam-src/deploy/smoke.sh /opt/aidevteam/smoke.sh && sudo chmod 755 /opt/aidevteam/smoke.sh
  ```
  Commit in ra phải là `0602ce1`, hoặc mới hơn nhưng chỉ thêm tài liệu release.
- [ ] **A2. Pull image trước.** Việc này không đổi trạng thái đang chạy.
  ```bash
  sudo docker pull "$API" && sudo docker pull "$WEB"
  ```
- [ ] **A3. Kiểm tra `app.env` không bật cờ mới.** Lệnh chỉ in **tên** biến, không in giá trị:
  ```bash
  sudo grep -oE '^(GITHUB_ISSUES_ENABLED|CLAUDE_PR_REVIEW_ENABLED|GITHUB_CHECKS_PUBLISH_ENABLED|GITHUB_RECONCILE_ENABLED|CLAUDE_MANAGER_ENABLED|MOCK_WORKER_ENABLED|GITHUB_WEBHOOK_ENABLED|GITHUB_SYNC_ENABLED)=' /etc/aidevteam/app.env || echo "none set"
  ```
  **Mong đợi:** `none set`. Nếu có dòng nào được in ra, dừng lại và báo Claude. Bật cờ là quyết định riêng.
- [ ] **A4. Dry-run deploy.** Dùng URL giả đúng định dạng, đặt trong ngoặc kép:
  ```bash
  sudo /opt/aidevteam/deploy.sh --dry-run --image api=$API --image web=$WEB --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<PR manifest>#issuecomment-1" --health-url http://127.0.0.1:3001/health/ready --health-url http://192.168.250.40:3301/health
  ```
  **Mong đợi:** in ra các lệnh `docker compose … pull/up` và `DRY-RUN: health check`; không có `die`.

## B. Owner duyệt

- [ ] **B1.** Comment trên PR manifest Release 0.2 (ô "Add a comment"):
  ```
  /approve-production <release_manifest_digest>
  ```
  Digest nằm trong mô tả PR. Approval có hiệu lực **120 phút** tính từ lúc comment, nên làm bước C và D liền nhau.
- [ ] **B2.** Claude đối chiếu qua GitHub API: tác giả là ID `228839459`, digest khớp, thời điểm comment. Người vận hành xác nhận rồi ghi `APPROVAL_RECORD.md`.

## C. Backup và migrate

- [ ] **C1. Backup trước migrate.** Ghi tên file và checksum.
  ```bash
  PGHOST=192.168.250.40 PGUSER=aidevteam PGDATABASE=aidevteam BACKUP_DIR=/var/backups/aidevteam /opt/aidevteam/backup.sh && ls -l /var/backups/aidevteam | tail -3
  ```
- [ ] **C2. Trạng thái migration** bằng image **mới**:
  ```bash
  sudo docker run --rm --network host --env-file /etc/aidevteam/app.env $API node node_modules/@aidevteam/db/dist/cli.js status
  ```
  **Mong đợi:** 0001–0025 đã áp; 0026–0030 pending.
- [ ] **C3. Migrate.** Chạy lệnh C2, thay `status` bằng `up`. **Mong đợi:** áp 0026…0030, không lỗi.
  Từ lúc này, bản 0.1 đang chạy vẫn phục vụ bình thường, vì DB mới hơn image được chấp nhận (manifest §5).
- [ ] **C4.** Chạy lại `status`. **Mong đợi:** cả 30 migration đã áp.

## D. Deploy

- [ ] **D1.** Chạy lệnh A4, **bỏ** `--dry-run`, và thay URL giả bằng link comment `/approve-production`.
  **Mong đợi:** `action=deploy result=OK` trong `/opt/aidevteam/deploy.log`, exit 0.
  Nếu `HEALTH_FAILED`: `deploy.sh` đã tự quay về 0.1. Dừng lại và báo Claude.

## E. Sau deploy

- [ ] **E1. Smoke** (chỉ GET, không đăng nhập):
  ```bash
  /opt/aidevteam/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 --public-url https://aicenter.conix.cloud
  ```
  **Mong đợi:** mọi dòng `PASS`, exit 0.
  **Trên VPS, phần `--public-url` luôn timeout (`curl_exit=28`)**, vì VPS không tự gọi được domain của chính nó qua NPM (đã gặp ngày 05/12). Chạy trên VPS **không** có `--public-url`, rồi kiểm tra domain từ một máy ngoài VPS. Các header bắt buộc là HSTS, `X-Content-Type-Options` và CSP. HSTS bật trên NPM từ 05/12.
- [ ] **E2. UAT rút gọn** trên `https://aicenter.conix.cloud`, chỉ dùng dữ liệu giả `Test …`:
  1. Đăng nhập bằng GitHub, vào dashboard. Dữ liệu cũ còn nguyên.
  2. Mở một project → Kanban → một task. Trang task hiện mục "Pull request" (rỗng) và trạng thái review/sửa, không lỗi.
  3. Duyệt contract của một task test: bấm duyệt, thấy trạng thái đã duyệt; sửa contract thì mất duyệt.
  4. **Không** thấy khung "Tạo issue" hay nút "Claude review". Khi cờ tắt, giao diện ẩn hai chức năng này.
  5. Approval Center mở được, vẫn chỉ đọc.
  6. Đăng xuất.
- [ ] **E3. Ký UAT.** Comment `/approve-uat <cùng digest>` trên PR manifest. Nếu mục 1, 2 hoặc 5 fail thì rollback (mục G) thay vì ký.

## F. Ghi nhận

- [ ] Gửi Claude:
  - giờ deploy;
  - dòng `result=` trong `deploy.log`;
  - tên file backup và checksum;
  - kết quả smoke;
  - kết quả UAT.

  Claude soạn `POST_RELEASE_REPORT.md` và hoàn tất `APPROVAL_RECORD.md`. **Không** gửi secret.

## G. Rollback

```bash
sudo /opt/aidevteam/deploy.sh --rollback --health-url http://127.0.0.1:3001/health/ready
```
- Lệnh quay về image 0.1. Schema giữ ở 0030 (an toàn, manifest §5).
- **Không** chạy `migrate down`.
- Nếu lỗi dữ liệu: khôi phục backup C1 vào DB rỗng bằng `restore.sh`, rồi Owner quyết định.
