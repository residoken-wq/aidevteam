# Vận hành runner instance theo org trên VPS runner (MO-10)

> Tài liệu vận hành cho MO-10 (hiện thực hoá tách runner theo org của ADR-009 §2.3 trên mô hình systemd D6-4d).
> Không chứa secret, token hay IP VPS thật.

## 1. Bố cục thư mục và unit systemd

Trên VPS runner dùng chung một bản cài đặt ứng dụng chỉ đọc ở `/opt/aidevteam-runner/current/`, chạy dưới user hệ thống `aidevrunner` (thuộc nhóm `docker`). Mỗi org có một systemd instance riêng từ template `deploy/runner/aidevteam-remote-worker@.service`:

| Thành phần | Đường dẫn | Quyền / Chủ sở hữu | Ghi chú |
|---|---|---|---|
| Unit template theo org | `/etc/systemd/system/aidevteam-remote-worker@.service` | `0644 root:root` | `%i` = `<org_slug>` (`^[a-z0-9][a-z0-9-]{1,62}$`), `ReadWritePaths=/srv/aidevteam-runner/orgs/%i` |
| Unit mặc định cũ (D6-4d) | `/etc/systemd/system/aidevteam-remote-worker.service` | `0644 root:root` | Giữ nguyên không xoá cho org mặc định (nếu đang chạy) |
| Env của org | `/etc/aidevteam-runner/orgs/<org_slug>.env` | `0640 root:aidevrunner` | Không ghi đè nếu đã tồn tại; chứa `WORKER_API_TOKEN_FILE`, `WORKER_LABEL`, `WORKER_CONCURRENCY`, root repo/worktree của org |
| Token của org | `/etc/aidevteam-runner/orgs/<org_slug>.token` | `0400 aidevrunner:aidevrunner` | Operator nạp tay sau khi tạo credential; script không đọc hay in nội dung |
| Mirror git của org | `/srv/aidevteam-runner/orgs/<org_slug>/repos` | `0750 aidevrunner:aidevrunner` | Tách rời hoàn toàn với các org khác |
| Worktree per-run của org | `/srv/aidevteam-runner/orgs/<org_slug>/worktrees` | `0750 aidevrunner:aidevrunner` | Xoá sau mỗi run, ghi bằng chứng vào `log` của run |

## 2. Thêm runner instance cho một org

Chạy các bước sau bằng quyền `root` trên VPS runner và máy operator có quyền `admin-cli`:

1. **Kiểm tra thử (`--dry-run`) trước khi ghi xuống đĩa:**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> --concurrency 1 --dry-run
   ```

2. **Tạo thư mục và env per-org (chưa start service):**

   ```bash
   sudo deploy/runner/add-org-runner.sh --org <org_slug> [--label runner-<org_slug>] [--concurrency 1|2] [--global-cap 3]
   ```

   - Script từ chối nếu tổng `WORKER_CONCURRENCY` của unit cũ (`/etc/aidevteam-runner/remote-worker.env` nếu có) cộng mọi file `/etc/aidevteam-runner/orgs/*.env` vượt `--global-cap` (mặc định `3`).
   - Nếu `/etc/aidevteam-runner/orgs/<org_slug>.env` đã tồn tại, script giữ nguyên, không đọc và không ghi đè.

3. **Tạo credential runner gắn org trên Control Center (MO-04):**

   Token chỉ hiển thị **một lần** ở stdout (DB chỉ lưu SHA-256):

   ```bash
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential create <org_slug> <label> <expires_days 1..90> <github_user_id> --max-concurrency <1|2>
   ```

4. **Ghi token vào `/etc/aidevteam-runner/orgs/<org_slug>.token` (`0400`, owner `aidevrunner`):**

   Không dán token trực tiếp trên dòng lệnh để tránh lưu lịch sử shell:

   ```bash
   sudo install -m 0400 -o aidevrunner -g aidevrunner /dev/null /etc/aidevteam-runner/orgs/<org_slug>.token
   read -rs tok; printf '%s' "$tok" | sudo tee /etc/aidevteam-runner/orgs/<org_slug>.token >/dev/null; unset tok
   ```

5. **Cập nhật `/etc/aidevteam-runner/orgs/<org_slug>.env`:**

   Điền `CONTROL_CENTER_URL` (HTTPS), `CODING_TEST_IMAGE` (ghim digest `@sha256:...`), `CODING_TEST_USERNS_UID_BASE` nếu bật sandbox theo đúng runbook `docs/operations/D6_ENABLEMENT.md`.

6. **Chạy preflight chỉ đọc theo org:**

   ```bash
   sudo deploy/runner/preflight.sh --control-center-url https://<domain>/api --org <org_slug> [--test-image ghcr.io/<owner>/aidevteam-runner@sha256:<digest>]
   ```

   Preflight xác minh:
   - thư mục org tồn tại với quyền `0750` (`aidevrunner:aidevrunner`);
   - file token có quyền `0400`, owner `aidevrunner`, không phải symlink (chỉ `stat`, không đọc nội dung);
   - file env có đủ khoá và trỏ đúng `/srv/aidevteam-runner/orgs/<org_slug>/{repos,worktrees}` và `/etc/aidevteam-runner/orgs/<org_slug>.token`;
   - không có hai org nào (hoặc org và unit cũ) dùng chung thư mục `repos`/`worktrees`, file token, hay `WORKER_LABEL`;
   - tổng `WORKER_CONCURRENCY` ≤ `--global-cap` (mặc định `3`).

7. **Bật service khi preflight PASS:**

   ```bash
   sudo systemctl enable --now aidevteam-remote-worker@<org_slug>
   ```

## 3. Gỡ / tắt runner instance của một org

1. **Dừng và vô hiệu hoá unit systemd (không xoá dữ liệu):**

   ```bash
   sudo deploy/runner/add-org-runner.sh --remove --org <org_slug>
   ```

   Lệnh này chỉ chạy `systemctl disable --now aidevteam-remote-worker@<org_slug>`; thư mục `/srv/aidevteam-runner/orgs/<org_slug>`, file `.env` và file `.token` được giữ nguyên để phục vụ đối soát/khôi phục.

2. **Thu hồi credential trên Control Center ngay lập tức:**

   ```bash
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential list <org_slug>
   DATABASE_URL=… node packages/db/dist/admin-cli.js runner credential revoke <credential_id> <github_user_id>
   ```

   Mọi request tiếp theo dùng token đã thu hồi sẽ nhận `401`.

3. **Dọn dữ liệu khi offboard vĩnh viễn (tuỳ chọn, làm tay sau khi sao lưu/đối soát):**

   Xoá thủ công `/srv/aidevteam-runner/orgs/<org_slug>`, `/etc/aidevteam-runner/orgs/<org_slug>.env`, `/etc/aidevteam-runner/orgs/<org_slug>.token`.

## 4. Giới hạn đồng thời (Cap) và đo R-36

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

  **Trạng thái đo trên VPS thật:** `NOT RUN` (chưa chạy trên VPS runner thật trong task MO-10).

## 5. Lệch so với ADR-009

ADR-009 §2.3 mô tả bố trí runner theo Compose project (`aidevteam-runner-<org_slug>`), nhưng triển khai D6-4d thực tế chạy worker trực tiếp trên host bằng systemd (`aidevteam-remote-worker.service`), còn code dự án chạy trong container gVisor do worker khởi tạo. Thực hiện MO-10 giữ nguyên mô hình systemd đang chạy, dẫn tới các điểm lệch sau so với ADR-009 §2.3 (ADR không bị sửa, ghi nhận để Owner quyết):

1. **Systemd template (`aidevteam-remote-worker@.service`) thay cho Docker Compose project (`aidevteam-runner-<org_slug>`):**
   Mỗi org là một systemd instance chạy `/opt/aidevteam-runner/current/node .../remote-worker-main.js` với `EnvironmentFile=/etc/aidevteam-runner/orgs/%i.env` và `ReadWritePaths=/srv/aidevteam-runner/orgs/%i`.
2. **Đường dẫn dữ liệu và token theo quy ước D6-4d:**
   - ADR-009 §2.3 ghi `/srv/runner/<org_slug>/` và `/etc/aidevteam/runner-<org_slug>.token` (`0600`).
   - Thực tế D6-4d đang dùng gốc `/srv/aidevteam-runner/` và `/etc/aidevteam-runner/` với file token quyền `0400` (`aidevrunner`), file env quyền `0640` (`root:aidevrunner`). MO-10 đặt theo cấu trúc D6-4d: `/srv/aidevteam-runner/orgs/<slug>/{repos,worktrees}`, `/etc/aidevteam-runner/orgs/<slug>.env` (`0640`), `/etc/aidevteam-runner/orgs/<slug>.token` (`0400`).
3. **Network host dùng chung user `aidevrunner`:**
   ADR-009 §2.3 nêu "Docker network riêng" cho mỗi runner container. Trên mô hình systemd host, các instance của mọi org chạy chung user `aidevrunner` và dùng chung host egress firewall (`AIDEV-RUNNER-HOST-OUT`); các container chạy test của repo sản phẩm vẫn chạy tách biệt bằng `--runtime runsc --network none --read-only` (D6-5).

## 6. Owner cần kiểm tra

- Xác nhận chấp nhận 3 điểm lệch so với ADR-009 §2.3 ở mục 5 (giữ mô hình systemd `@.service`, đường dẫn `/srv/aidevteam-runner/orgs/<slug>` và `/etc/aidevteam-runner/orgs/<slug>.token` mode `0400`).
- Chạy `deploy/runner/measure-concurrency.sh` trên VPS runner thật khi kích hoạt nhiều org để chốt kết quả đo R-36 (`NOT RUN` ở MO-10) và xác nhận cap `3` run trên 4 vCPU.
- Bổ sung `bash tests/deploy/test_runner_per_org.sh` vào `.github/workflows/ci.yml` (mục `Deploy script tests`) vì task MO-10 bị giới hạn không sửa `.github/`.
