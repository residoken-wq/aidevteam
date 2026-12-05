# Tự động hoá chuẩn bị và vận hành release

> Tài liệu vận hành cho Owner/operator trên VPS. Claude và agent **không** chạy lệnh deploy trên production (`CLAUDE.md` §0, §2-1).

## Deploy một lệnh

Script `deploy/release.sh` gộp các bước trong runbook (`pull`, kiểm tra cờ tính năng, `backup.sh`, `migrate status`/`up`, `deploy.sh`, `smoke.sh` và in khối tóm tắt) thành một lệnh duy nhất, gọi lại các script hiện có mà không thay đổi hành vi của `deploy.sh`, `backup.sh` hay `smoke.sh`.

### Cú pháp

```bash
sudo /opt/aidevteam/release.sh \
  --release-env /etc/aidevteam/release.env \
  --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<N>#issuecomment-<ID>" \
  [--dry-run] [--skip-public-smoke]
```

- `--dry-run`: chạy bước 1 (Preflight), bước 3 (chỉ in lệnh `docker run`), và gọi `deploy.sh --dry-run`. Không `docker pull`, không backup, không migrate và không deploy thật.
- `--skip-public-smoke`: bỏ `--public-url` khi gọi `smoke.sh` (hữu ích trên VPS khi gặp hairpin timeout tới domain công khai qua NPM; khi đó kiểm tra `--public-url` từ máy ngoài VPS).

### Định dạng `--release-env`

File `--release-env` phải là file thường (không phải symlink), thuộc sở hữu `root` (`uid=0`), không cho `group`/`other` ghi (ví dụ `chmod 600`). Script dùng parser riêng, **không** dùng `source`/`.`/`eval`. Mọi dòng phải khớp `^[A-Z_]+=.*$`, key phải nằm trong allowlist:

- `API_IMAGE`: `ghcr.io/<owner>/aidevteam-api@sha256:<64 hex>` (cấm dùng tag).
- `WEB_IMAGE`: `ghcr.io/<owner>/aidevteam-web@sha256:<64 hex>` (cấm dùng tag).
- `HEALTH_URLS`: danh sách URL health check cách nhau bởi khoảng trắng, ví dụ `"http://127.0.0.1:3001/health/ready http://192.168.250.40:3301/health"`.
- `SMOKE_API_URL`, `SMOKE_WEB_URL`, `PUBLIC_URL` (tuỳ chọn; `PUBLIC_URL` phải là `https://`).
- `BACKUP_DIR`, `PGHOST`, `PGUSER`, `PGDATABASE` (không chứa mật khẩu; mật khẩu DB chỉ đi qua `.pgpass`/`PGPASSFILE` như `backup.sh`).
- `PGPASSFILE` (tuỳ chọn): đường dẫn tuyệt đối tới file mật khẩu PostgreSQL (mode 600). `release.sh` chạy bằng `sudo` nên HOME là `/root` và `~/.pgpass` của operator không được tìm thấy; đặt key này để `backup.sh` dùng đúng file. Script **không mở** file, chỉ truyền đường dẫn cho `backup.sh`.
- `APP_ENV_FILE`: đường dẫn tới file env ứng dụng (ví dụ `/etc/aidevteam/app.env`). Script **không đọc nội dung** file này, chỉ truyền qua `--env-file` cho `docker run`.

### Thứ tự các bước

1. **Preflight**: kiểm tra digest image theo `IMAGE_RE`, `--approval-ref`, danh tính stack (`DEPLOY_DIR`, `COMPOSE_PROJECT`, `.compose-project`) và giữ lock file `.release.lock`.
2. **Pull**: `docker pull` cho cả `API_IMAGE` và `WEB_IMAGE`.
3. **Kiểm tra cờ tính năng**: chỉ in *tên* các cờ đang đặt `true` trong `APP_ENV_FILE` (`GITHUB_ISSUES_ENABLED`, `CLAUDE_PR_REVIEW_ENABLED`, `GITHUB_CHECKS_PUBLISH_ENABLED`, `GITHUB_RECONCILE_ENABLED`, `CLAUDE_MANAGER_ENABLED`, `MOCK_WORKER_ENABLED`, `GITHUB_WEBHOOK_ENABLED`, `GITHUB_SYNC_ENABLED`, `RELEASE_APPROVAL_VERIFY_ENABLED`). Nếu có cờ bật, yêu cầu xác nhận `yes` trên TTY tương tác; không phải TTY sẽ dừng.
4. **Backup**: gọi `backup.sh` và in tên file backup cùng SHA-256.
5. **Migrate**: chạy `cli.js status` bằng `API_IMAGE`; nếu có pending thì chạy `cli.js up` rồi `cli.js status` lại và xác nhận còn `0` pending.
6. **Deploy**: gọi `deploy.sh` với từng `--health-url`. Nếu `deploy.sh` fail, `deploy.sh` tự rollback container; `release.sh` dừng và in hướng dẫn khôi phục dữ liệu bằng `restore.sh` (**không** chạy `migrate down`).
7. **Smoke**: gọi `smoke.sh` (`--public-url` mặc định được truyền nếu có `PUBLIC_URL` và không bật `--skip-public-smoke`). Nếu smoke fail, script thoát khác 0, không tự rollback và in lệnh rollback cho operator quyết định.
8. **Tóm tắt**: in khối text gồm thời điểm UTC, image digest, file backup + SHA-256, migration đã chạy, dòng cuối `deploy.log` và kết quả smoke để dán vào báo cáo release (không chứa secret hay nội dung `app.env`).

### Kiểm thử tự động

```bash
bash tests/deploy/test_release.sh
```
