# Tự động hoá hồ sơ release, deploy và báo cáo sau release (OPS-03, OPS-04)

> Trạng thái: **Đang áp dụng** · Chỉ chạy tay trên máy điều phối bởi Claude (D-2026-11-27-03). Không chạy trong CI, không chạy nền, không cấp cho `agy`.

## 1. Mục đích và phạm vi

Hai script hỗ trợ giảm thao tác thủ công khi lập hồ sơ release (mẫu `docs/releases/0.2/*.md`):

1. `scripts/release-dossier.mjs` (`pnpm release:dossier`): tạo bản nháp `manifest.json` (hợp lệ với `parseReleaseManifest` trong `@aidevteam/contracts`, `policy_version: "1.0.4"`, `kind: "release_train"`) và `RELEASE_MANIFEST.md` (§1–§9, trạng thái `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`), in digest JSON chuẩn hoá (`computeReleaseManifestDigest`) làm `release_manifest_digest` (D-2026-12-06-02).
2. `scripts/post-release-report.mjs` (`pnpm release:report`): đối chiếu comment `/approve-(uat|production)` trên PR manifest bằng GitHub API, tính lại SHA-256 của manifest tại `head.sha` của PR bằng `git show`, lọc/escape log triển khai và smoke, rồi xuất bản nháp `APPROVAL_RECORD.md` và `POST_RELEASE_REPORT.md` (trạng thái `DRAFT — CHỜ OWNER XÁC NHẬN`).

Cả hai script đều **chỉ đọc** GitHub qua `execFileSync('gh', ['api', '--method', 'GET', ...])` (`shell: false`), không tạo PR, không comment, không push, không đọc `.env` hay biến môi trường chứa secret.

## 2. Cách lấy digest image từ `build-image` (kèm tài liệu GitHub đã đối chiếu)

- Workflow `.github/workflows/build-image.yml` đẩy hai image `api` và `web` lên GHCR và ghi bảng tóm tắt vào `$GITHUB_STEP_SUMMARY`.
- **Lý do chọn đọc job log qua REST API thay vì job summary:** GitHub REST API **không có endpoint chính thức** để đọc nội dung `$GITHUB_STEP_SUMMARY` (route `summary_raw` trên web là endpoint nội bộ chưa được tài liệu hoá). Do đó, script dùng chuỗi endpoint REST API chính thức sau:
  1. Lấy check run của `--sha` (phân trang) và chỉ chấp nhận check run có `app.slug == "github-actions"`:
     `GET /repos/{owner}/{repo}/commits/{ref}/check-runs` — [GitHub Docs: List check runs for a git reference](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference).
  2. Kiểm tra `ci` và các job `build (api)`, `build (web)` của `build-image` đều `completed / success`. Nếu thiếu hoặc khác `success` → thoát mã `1` (`BLOCKED: ...`) và không ghi file.
  3. Lấy log từng job `build (api)` và `build (web)` (theo `job_id` của check run):
     `GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs` — [GitHub Docs: Download job logs for a workflow job](https://docs.github.com/en/rest/actions/workflow-jobs#download-job-logs-for-a-workflow-job).
     Log thô có mã màu ANSI nên `gh api` chỉ in khi có `--allow-escape-sequences` (có trong gh 2.102.0, kiểm bằng `gh api --help`). Script bỏ mã ANSI trước khi tìm digest. Chạy thật ngày 05/12/2026 với target 0.2 (`0602ce1`): image api/web và run `ci`/`build-image` khớp `docs/releases/0.2/RELEASE_MANIFEST.md`.
  4. Trích và xác thực ref theo đúng regex `^ghcr\.io/[a-z0-9-]+/aidevteam-(api|web)@sha256:[0-9a-f]{64}$`. Nếu chỉ có tag hoặc thiếu digest → `BLOCKED`.
- Các endpoint REST API chỉ đọc khác được sử dụng:
  - So sánh commit lấy danh sách PR merge: `GET /repos/{owner}/{repo}/compare/{basehead}` — [GitHub Docs: Compare two commits](https://docs.github.com/en/rest/commits/commits#compare-two-commits).
  - Lấy thông tin PR manifest (`head.sha`): `GET /repos/{owner}/{repo}/pulls/{pull_number}` — [GitHub Docs: Get a pull request](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request).
  - Lấy danh sách comment trên PR manifest: `GET /repos/{owner}/{repo}/issues/{issue_number}/comments` — [GitHub Docs: List issue comments](https://docs.github.com/en/rest/issues/comments#list-issue-comments).

## 3. Lệnh sử dụng

```bash
# Tạo hồ sơ release nháp
pnpm release:dossier \
  --repo residoken-wq/aidevteam \
  --version 0.3.0 \
  --sha <40hex> \
  --prev-sha <40hex> \
  --out docs/releases/0.3 \
  [--window "YYYY-MM-DD HH:MM" --expected-flags <A,B|none> --prev-version X.Y.Z --github-user-id <digits>] \
  [--json]

# Tạo bản nháp approval record + post-release report
pnpm release:report \
  --repo residoken-wq/aidevteam \
  --manifest-pr 105 \
  --manifest docs/releases/0.2/RELEASE_MANIFEST.md \
  --deploy-log /path/to/deploy.log \
  --smoke-log /path/to/smoke.log \
  --approver-ids 228839459 \
  --out docs/releases/0.2 \
  [--audit-anchor anchor.jsonl] \
  [--json]

# Kiểm tra migration có tương thích lùi (additive) cho hồ sơ release
pnpm migration:compat --from 0047 [--to 0049] [--json]
pnpm migration:compat --migrations 0048,0049 [--json]
```

Khi truyền đủ 4 tham số tuỳ chọn cho `pnpm release:dossier` (`--window`, `--expected-flags`, `--prev-version`, `--github-user-id`; thiếu một phần sẽ báo lỗi exit `2`), §6 của `RELEASE_MANIFEST.md` được sinh sẵn lệnh 3 bước cho operator (`--not-before` giữ đúng `--window`, bước 3 ghi giờ sớm nhất trừ `early_deploy_tolerance_minutes`, `--release-sh-sha256` lấy từ git blob `origin/main:deploy/release.sh`, `--install-changed-scripts` chỉ thêm khi có script trong danh sách so sánh của `release-prepare.sh` đổi giữa `--prev-sha` và `origin/main`, vì bước 1 cài script từ `main`); giờ `--window` phải thuộc `release_train.execution_windows_local` trong `policies/approval-policy.yaml`, ngày phải hợp lệ theo lịch, và cờ `--expected-flags` phải khớp allowlist trong `deploy/release.sh`. Bỏ cả 4 tham số thì §6 không có lệnh 3 bước.

**Go/No-Go trong hồ sơ (`P10-05B`).** Script gọi `evaluateGoNoGo` ([`GO_NO_GO.md`](GO_NO_GO.md) §5) rồi ghi kết quả cùng mọi lý do vào §9 của `RELEASE_MANIFEST.md`, vào stdout (`go_no_go=…`, `go_no_go_reason=…`) và vào trường `go_no_go` khi dùng `--json`. Đây chỉ là gợi ý, người quyết định. Bản nháp luôn `NO_GO` vì script không đọc được DB và VPS production. Kết quả không đổi `manifest.json`, digest, lệnh 3 bước hay exit code.

Ý nghĩa exit code của `pnpm migration:compat`:
- `0`: mọi migration trong phạm vi là `additive`.
- `1`: có ít nhất một migration `needs_review` hoặc `destructive` (cần kiểm tra thủ công câu lệnh và số dòng được liệt kê).
- `2`: tham số không hợp lệ hoặc không tìm thấy file migration.

> Lưu ý: đây là công cụ hỗ trợ rà soát tĩnh trên file SQL, không nối DB và **không** thay thế quyết định rollback của Owner.

## 4. Chốt an toàn bắt buộc

- `--out` phải nằm trong repo và chưa tồn tại hoặc đang rỗng (tránh ghi đè hồ sơ cũ).
- `--approver-ids` bắt buộc truyền rõ (danh sách GitHub user ID số, không có mặc định).
- Comment `/approve-*` chỉ hợp lệ khi `user.type == "User"`, `user.id` nằm trong `--approver-ids`, `created_at == updated_at` (chưa sửa), và digest khớp SHA-256 của manifest tại `head.sha` (`git show <head>:<path>`).
- `--deploy-log` và `--smoke-log` được coi là dữ liệu không tin cậy: giới hạn tối đa 1 MiB, chỉ trích dòng khớp regex (`action=deploy result=…`, `PASS`/`FAIL`), và escape `|`, `<`, `` ` `` trước khi đưa vào Markdown.
- Người duyệt chỉ được ghi bằng GitHub user ID số, không ghi tên hiển thị hay username.

## 5. Deploy production 3 bước (OPS-15) và `release.sh` (OPS-04)

> Tài liệu vận hành cho Owner/operator trên VPS. Claude và agent **không** chạy lệnh deploy trên production (`CLAUDE.md` §0, §2-1).
> Từ release 0.9.1, mọi release production đi theo **3 bước** dưới đây. Runbook dài theo mẫu (`PRODUCTION_RUNBOOK.template.md`, `pnpm release:runbook`) đã bỏ. Các file `docs/releases/0.x/PRODUCTION_RUNBOOK.md` cũ là hồ sơ lịch sử, không dùng làm hướng dẫn (`docs/releases/README.md`).

### 5.0 Ba bước

Đầu vào lấy từ hồ sơ release (`RELEASE_MANIFEST.md` của PR manifest đã merge): đường dẫn `manifest.json`, SHA-256 của `manifest.json` và `deploy/release.sh` trên `main`, digest manifest, danh sách cờ đang bật, file release-env của bản trước, khung train.

**Lần đầu** trên VPS (chưa có `/opt/aidevteam/release-prepare.sh`): clone repo rồi cài 2 script. Từ lần sau, bước 1 tự cài bản mới nhất từ `main`.

```bash
d=$(mktemp -d) && git clone --depth 1 https://github.com/residoken-wq/aidevteam.git "$d" && sudo install -o root -g root -m 755 "$d/deploy/release-prepare.sh" "$d/deploy/release-run.sh" /opt/aidevteam/
```

**Chế độ duyệt.** Mặc định là **gate**: bước 3 chỉ deploy khi app đang chạy đã tự xác minh comment của Owner và ghi biên nhận. Cấu hình một lần theo `GATE_ENABLEMENT.md`. Bước 1 phải chạy trong **ngày release** vì train chỉ mở được đúng ngày. `--manual-approval` (không gate, không có bản ghi deploy) và `--skip-public-smoke` chỉ dùng khi Owner quyết định rõ cho lần đó.

**Khi nâng từ bản script trước REL-GATE-1:** cài lại 2 script bằng lệnh "Lần đầu" ở trên trước khi chạy bước 1. Bản cũ vẫn chạy chế độ duyệt tay.

**Bước 1: chuẩn bị** (user vận hành, **không** chạy bằng `sudo`, script tự gọi `sudo`; không đổi gì đang chạy):

```bash
/opt/aidevteam/release-prepare.sh --manifest-path docs/releases/<X.Y hoặc X.Y.Z>/manifest.json --manifest-sha256 <hex> --release-sh-sha256 <hex> --manifest-digest sha256:<hex> --expected-flags <FLAG1,FLAG2|none> --prev-env /etc/aidevteam/release-<bản trước>.env --not-before "<YYYY-MM-DD HH:MM>" --github-user-id <id Owner>
```

> **Lưu ý `--not-before`:** truyền **đúng mốc giờ khung** trong `release_train.execution_windows_local` của `policies/approval-policy.yaml` (ví dụ `--not-before "2026-12-30 09:00"`, **không** trừ sẵn 15 phút thành `08:45`). `release-run.sh` đã tự cho phép chạy sớm hơn `--not-before` tối đa `early_deploy_tolerance_minutes` (15 phút, tức từ `08:45`); truyền giờ ngoài khung sẽ bị `release-prepare.sh` dừng ngay trước bước A2. Manifest `kind: "emergency_hotfix"` có `incident_id` không bị giới hạn khung (policy `emergency_hotfix.release_train_exempt`): truyền giờ hiện tại.

Script dừng ở mục sai đầu tiên với dòng `STOP …`. Các mục kiểm tra:

| Mục | Nội dung |
|---|---|
| A1 | Clone `main`, so SHA-256 `manifest.json` và `release.sh`; đọc version, `target_sha`, image, migrations từ `manifest.json` (cần `python3` hoặc `node`); kiểm tra `--not-before` khớp một khung trong `release_train.execution_windows_local` và `early_deploy_tolerance_minutes * 60` khớp `EARLY_SECONDS` trong `deploy/release-run.sh` trước mọi thay đổi trên VPS |
| A2 | Cài `release.sh` (giữ bản cũ `release.sh.before-<version>`), cài `release-prepare.sh`/`release-run.sh`; script deploy khác (`deploy.sh`, `compose.yaml`, `smoke.sh`, `backup.sh`, `restore.sh`, `collect-evidence.sh`) khác repo thì dừng, trừ khi truyền `--install-changed-scripts` (giữ bản cũ `<file>.before-<version>`) |
| A3 | Tạo `/etc/aidevteam/release-<version>.env` từ file bản trước, thay `API_IMAGE`/`WEB_IMAGE`; quyền `root:root 600` |
| A3 (gate) | Xoá 5 khoá gate chép từ bản trước. Cần `PUBLIC_URL=https://…`, trừ khi có `--skip-public-smoke` |
| A4 | `docker pull` 2 image |
| A5 | Tên cờ đang bật trong `app.env` (chỉ in tên) phải đúng `--expected-flags` |
| A5 (gate) | Bốn cờ `GITHUB_WEBHOOK_ENABLED`, `GITHUB_SYNC_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `RELEASE_APPROVAL_VERIFY_ENABLED` phải bật; thiếu thì comment duyệt không thành biên nhận |
| A6 | Migration hiện tại phải nhỏ hơn migration đầu tiên của manifest; ghi migration mong đợi sau release; PostgreSQL phải từ 14 trở lên (`server_version_num` ≥ 140000, migration 0065 cần) |
| A6b (gate) | Project đã liên kết với repo GitHub |
| A6c | Chạy `smoke.sh` với `PUBLIC_URL` trên bản **đang chạy** (chỉ GET). Trượt ở đây thì sau deploy cũng trượt, nên dừng trước |
| A7 | `release.sh --dry-run --manifest`: có `Manifest OK`, `MANUAL APPROVAL MODE`, tới `[8/8]`, không có `ERROR`. Luôn chạy thử ở chế độ duyệt tay vì lúc này chưa có biên nhận |
| A8 | Đăng ký manifest bằng image api **đang chạy**; digest phải bằng `--manifest-digest` |
| A8b (gate) | Mở train của khung và gắn manifest (chạy lại không mở thêm), ghi 5 khoá gate vào release-env, rồi chạy thử `release gate` bằng image **mới**. Chỉ chấp nhận hai lý do từ chối: `approval:no_approval` và `deploy_before_train_window`; lý do khác thì dừng |
| A9 | Không còn lượt chạy `remote_coding` `QUEUED`/`RUNNING`; đếm worker hoạt động (heartbeat < 15 phút) |

Truy vấn DB (A6, A9, C0, D4, D5) chạy bằng `root` với `PGHOST`, `PGUSER`, `PGDATABASE`, `PGPASSFILE` lấy từ file release-env (cùng thiết lập `backup.sh` dùng) và `psql -w` nên không bao giờ hỏi mật khẩu; script chỉ truyền đường dẫn file mật khẩu, không mở file. Release-env thiếu 3 khoá đầu thì dừng ở A3. Mã nguồn clone vào `/tmp/aidevteam-src-<X.Y>` (thư mục riêng theo release, thuộc user vận hành); nếu thư mục mặc định này do `root` để lại từ lần trước thì script xoá bằng `sudo` (chỉ đúng đường dẫn đó).

Xong, script ghi state `/var/lib/aidevteam/release-state/<version>.state` (root, mode 600, không chứa secret) và in đúng dòng cần comment ở bước 2.

**Bước 2: Owner duyệt.** Owner comment một dòng trên PR manifest, không sửa sau khi gửi:

```text
/approve-production sha256:<digest>
```

Claude đối chiếu qua GitHub API (tác giả ID `228839459`, digest, comment chưa sửa, còn trong TTL) và báo **khớp**. Chỉ sang bước 3 sau khi đã khớp.

**Bước 3: release và kiểm tra sau deploy** (terminal thật, user vận hành, không sớm hơn 15 phút trước khung):

```bash
/opt/aidevteam/release-run.sh --version <X.Y.Z> --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<N>#issuecomment-<ID>"
```

- Kiểm tra lại SHA-256 `manifest.json` và `release.sh` so với bước 1; khác thì dừng.
- C0: dừng khi có giao dịch DB mở quá 5 giây (ví dụ một `pg_dump`), vì migration sẽ chờ nó và chặn mọi thao tác ghi phía sau. Chưa có gì thay đổi; chờ xong rồi chạy lại bước 3. Nếu user DB không phải superuser, kiểm tra này chỉ thấy phiên của chính user đó.
- C0b (gate): chờ tối đa 2 phút cho tới khi app đã ghi biên nhận đúng comment trong `--approval-ref` và đúng digest. App từ chối comment hoặc không nhận được thì dừng, chưa có gì thay đổi.
- Gọi `release.sh --manifest …`, ở chế độ gate và có smoke công khai. `--manual-approval`, `--skip-public-smoke` chỉ được truyền khi đã chọn ở bước 1. Ở bước 3/8, `release.sh` in tên cờ đang bật và hỏi `yes`: gõ `yes` chỉ khi đúng danh sách cờ của bước 1.
- `release.sh` lỗi: tự chạy `collect-evidence.sh` (chỉ đọc) rồi dừng. **Không** tự rollback.
- Thành công: in `summary.txt` của thư mục bằng chứng, rồi kiểm tra D1 (4 service `running`, image đúng, `policy_loaded` đọc từ toàn bộ log container `api` hiện tại kể từ `.State.StartedAt` bằng `docker compose logs --since`, không giới hạn số dòng cuối, `worker started`), D2 (health `200` + 5 header bảo mật), D3 (gateway `404` khi tắt; Worker API `401` khi bật `WORKER_API_ENABLED`, `404` khi tắt), D5 (migration đúng mong đợi), D4 (worker từ xa gửi heartbeat trong 3 phút, chỉ khi có worker từ xa).
- Exit `0` khi mọi mục OK; `1` khi dừng hoặc có mục `FAIL` (Owner quyết định rollback theo `ROLLBACK_WITH_DB_RESTORE.md`).
- C2 (gate): `summary.txt` phải có biên nhận gate và `deployment_record: recorded`. Không ghi được bản ghi thì chỉ chạy lại lệnh ghi mà `release.sh` in ra; không deploy lại, không rollback vì lỗi này.

Sau bước 3: UAT trên trình duyệt theo `UAT_CHECKLIST.md` của release, rồi Owner comment `/approve-uat sha256:<digest>`. Gửi Claude toàn bộ output bước 1 và bước 3 để soạn `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md` (`pnpm release:report`). Khi niêm phong audit đã bật, gửi kèm dòng neo từ `admin audit seal head` để truyền qua `--audit-anchor` (`AUDIT_SEAL.md` §3).

Kiểm thử tự động (không cần Docker, DB hay mạng):

```bash
bash tests/deploy/test_release_prepare.sh
bash tests/deploy/test_release_prepare_gate.sh
bash tests/deploy/test_release_run.sh
```

Chưa chạy trên VPS thật trước release 0.9.1 (`UNVERIFIED`); lần chạy đầu cần Claude theo dõi output.

### 5.1 `release.sh` (được gọi bên trong bước 1 và 3)

Script `deploy/release.sh` gộp `pull`, kiểm tra cờ tính năng, `backup.sh`, `migrate status`/`up`, `deploy.sh`, `smoke.sh` và in khối tóm tắt thành một lệnh, gọi lại các script hiện có mà không thay đổi hành vi của `deploy.sh`, `backup.sh` hay `smoke.sh`. Bình thường operator không gọi trực tiếp.

#### Cú pháp

```bash
sudo /opt/aidevteam/release.sh \
  --release-env /etc/aidevteam/release.env \
  --approval-ref "https://github.com/residoken-wq/aidevteam/pull/<N>#issuecomment-<ID>" \
  [--manual-approval] [--dry-run] [--skip-public-smoke]
```

- `--manual-approval`: chỉ dùng trong giai đoạn 1 khi bảng `release_approvals` chưa có biên nhận và file `--release-env` không cấu hình 5 khoá gate. Không thể dùng chung với các khoá gate.
- `--dry-run`: chạy bước 1 (Preflight), bước 2b (chạy thật `release gate` vì chỉ đọc và ghi audit; nếu gate fail vẫn thoát khác 0), bước 3 (chỉ in lệnh `docker run`), và gọi `deploy.sh --dry-run`. Không `docker pull`, không backup, không migrate và không deploy thật.
- `--skip-public-smoke`: bỏ `--public-url` khi gọi `smoke.sh` (hữu ích trên VPS khi gặp hairpin timeout tới domain công khai qua NPM; khi đó kiểm tra `--public-url` từ máy ngoài VPS).

#### Định dạng `--release-env`

File `--release-env` phải là file thường (không phải symlink), thuộc sở hữu `root` (`uid=0`), không cho `group`/`other` ghi (ví dụ `chmod 600`). Script dùng parser riêng, **không** dùng `source`/`.`/`eval`. Mọi dòng phải khớp `^[A-Z_]+=.*$`, key phải nằm trong allowlist:

- `API_IMAGE`: `ghcr.io/<owner>/aidevteam-api@sha256:<64 hex>` (cấm dùng tag).
- `WEB_IMAGE`: `ghcr.io/<owner>/aidevteam-web@sha256:<64 hex>` (cấm dùng tag).
- `HEALTH_URLS`: danh sách URL health check cách nhau bởi khoảng trắng, ví dụ `"http://127.0.0.1:3001/health/ready http://192.168.250.40:3301/health"`.
- `SMOKE_API_URL`, `SMOKE_WEB_URL`, `PUBLIC_URL` (tuỳ chọn; `PUBLIC_URL` phải là `https://`).
- `BACKUP_DIR`, `PGHOST`, `PGUSER`, `PGDATABASE` (không chứa mật khẩu; mật khẩu DB chỉ đi qua `.pgpass`/`PGPASSFILE` như `backup.sh`).
- `PGPASSFILE` (tuỳ chọn): đường dẫn tuyệt đối tới file mật khẩu PostgreSQL (mode 600). `release.sh` chạy bằng `sudo` nên HOME là `/root` và `~/.pgpass` của operator không được tìm thấy; đặt key này để `backup.sh` dùng đúng file. Script **không mở** file, chỉ truyền đường dẫn cho `backup.sh`.
- `APP_ENV_FILE`: đường dẫn tới file env ứng dụng (ví dụ `/etc/aidevteam/app.env`). Script **không đọc nội dung** file này, chỉ truyền qua `--env-file` cho `docker run`.
- Nhóm 5 khoá gate lúc deploy (bắt buộc đủ cả 5 khi chạy chế độ gate; thiếu một phần sẽ dừng ngay ở preflight; thiếu cả 5 thì bắt buộc truyền `--manual-approval`):
  - `GATE_ORG`, `GATE_PROJECT`: slug (`^[a-z0-9][a-z0-9-]{1,62}$`).
  - `MANIFEST_DIGEST`: `sha256:<64 hex>` (digest JSON chuẩn hoá của manifest trong `release_manifests`).
  - `TARGET_SHA`: 40 hex lowercase.
  - `PIPELINE_RUN_ID`: chuỗi số (`^[0-9]{1,20}$`).

#### Thứ tự các bước

1. **Preflight**: kiểm tra digest image theo `IMAGE_RE`, `--approval-ref`, chế độ gate (`gate` đủ 5 khoá hoặc `manual` với `--manual-approval`), danh tính stack (`DEPLOY_DIR`, `COMPOSE_PROJECT`, `.compose-project`) và giữ lock file `.release.lock`.
2. **Pull**: `docker pull` cho cả `API_IMAGE` và `WEB_IMAGE`.
   **2b. Deploy gate**: chạy `docker run --rm --network host --env-file "$APP_ENV_FILE" "$API_IMAGE" node node_modules/@aidevteam/db/dist/admin-cli.js release gate …` (kể cả khi `--dry-run`). Nếu exit khác 0 → dừng ngay trước kiểm tra cờ, backup, migrate và deploy; không có cờ nào bỏ qua được khi đã cấu hình đủ khoá gate. Khi chạy `--manual-approval` (và thiếu khoá gate), in `MANUAL APPROVAL MODE: gate not run (policy phase 1)` và ghi `gate: manual`.
3. **Kiểm tra cờ tính năng**: chỉ in *tên* các cờ đang đặt `true` trong `APP_ENV_FILE` (`GITHUB_ISSUES_ENABLED`, `CLAUDE_PR_REVIEW_ENABLED`, `GITHUB_CHECKS_PUBLISH_ENABLED`, `GITHUB_RECONCILE_ENABLED`, `CLAUDE_MANAGER_ENABLED`, `MOCK_WORKER_ENABLED`, `GITHUB_WEBHOOK_ENABLED`, `GITHUB_SYNC_ENABLED`, `RELEASE_APPROVAL_VERIFY_ENABLED`, `SUPPORT_GATEWAY_ENABLED`, `SUPPORT_RETENTION_ENABLED` (bật job xoá dữ liệu D-3), `WORKER_API_ENABLED` (mở Worker API cho VPS runner, D6-4a), `WORKER_API_CODING_ENABLED` và `WORKER_API_PUBLISH_ENABLED` (token repo, gọi Claude, PR draft cho runner, D6-4b), `CODING_RUNNER_ENABLED`, `CODING_RUNNER_REPO_SYNC_ENABLED`, `CODING_RUNNER_PUBLISH_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED`, `SDK_AGENT_ENABLED` (bật SDK agent và endpoint `/llm-proxy/v1/messages`, SDK-1), `GEMINI_CODING_ENABLED`, `SUPPORT_EVIDENCE_CONNECTORS_ENABLED`, `WORKER_INSTANCE_RETENTION_ENABLED` (bật job dọn `worker_instances` quá hạn heartbeat 30 ngày, `D-2026-12-29-04`), `AUDIT_SEAL_ENABLED` (bật job niêm phong audit, P1-08D; cần migration `0065_audit_seals`), `DOCS_DRAFT_ENABLED` (bật tạo bản nháp tài liệu, mặc định tắt trừ khi đặt đúng `"true"`; giới hạn token qua `DOCS_DRAFT_MAX_TOKENS`, mặc định `4096`, hợp lệ `256..8192`; trước khi bật cần có tài khoản Anthropic của org với `usage_mode=api` kèm key và ngân sách tháng của org)). Nếu có cờ bật, yêu cầu xác nhận `yes` trên TTY tương tác; không phải TTY sẽ dừng.
4. **Backup**: gọi `backup.sh` và in tên file backup cùng SHA-256.
5. **Migrate**: chạy `cli.js status` bằng `API_IMAGE`; nếu có pending thì chạy `cli.js up` rồi `cli.js status` lại và xác nhận còn `0` pending.
6. **Deploy**: gọi `deploy.sh` với từng `--health-url`. Nếu `deploy.sh` fail, `deploy.sh` tự rollback container; `release.sh` dừng và in hướng dẫn khôi phục dữ liệu bằng `restore.sh` (**không** chạy `migrate down`).
   - Lưu ý service `notifier` (OPS-06): `notifier` dùng chung `IMAGE_API`, không mở port và không nằm trong `HEALTH_URLS`. Khi rollback về một image API cũ chưa có `dist/notifier-main.js`, container `notifier` sẽ lỗi khởi động nhưng **không** làm health check của `api`/`web` fail; nếu cần dừng vòng restart của `notifier`, operator chạy:
     ```bash
     sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml stop notifier
     ```
7. **Smoke**: gọi `smoke.sh` (`--public-url` mặc định được truyền nếu có `PUBLIC_URL` và không bật `--skip-public-smoke`). Nếu smoke fail, script thoát khác 0, không tự rollback và in lệnh rollback cho operator quyết định.
   **7b. Ghi bản ghi deploy** (chỉ ở chế độ gate, chỉ sau khi health check và smoke đều đạt): xem §5.2. Bước này không bao giờ đổi exit code và không rollback.
8. **Tóm tắt**: in khối text gồm thời điểm UTC, image digest, trạng thái gate (`gate: pass receipt=…` hoặc `gate: manual`), file backup + SHA-256, migration đã chạy, dòng cuối `deploy.log`, kết quả smoke và `deployment_record` để dán vào báo cáo release (không chứa secret hay nội dung `app.env`).

#### Kiểm thử tự động

```bash
bash tests/deploy/test_release.sh
```

### 5.2 Bản ghi deploy (DEPLOY-REC-1)

Bảng `deployment_records` (migration `0067_deployment_records`) chỉ ghi thêm: trigger chặn UPDATE, DELETE và TRUNCATE. Hai chức năng dùng bảng này: xuất bản tài liệu (`DOC_ARTIFACTS.md` §0) và thông báo "đã sửa" cho ticket CSKH (`SUPPORT_STATUS_FEEDBACK.md` §6). Quên `withdraw` sau khi rollback tay thì cả hai vẫn coi bản đã gỡ là đang chạy.

> Từ REL-GATE-1 (Owner quyết định 01/01/2027), quy trình 3 bước mặc định chạy chế độ gate nên có ghi bản ghi. Release chạy với `--manual-approval` không ghi; khi đó phải `withdraw` bản ghi cũ nếu có.

#### Lệnh

Chạy trên VPS bằng image API, giống bước gate: `sudo docker run --rm --network host --env-file /etc/aidevteam/app.env <API_IMAGE> node node_modules/@aidevteam/db/dist/admin-cli.js …`

| Lệnh | Tác dụng |
|---|---|
| `release deployment record <org> <project> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image> <receipt_id> --health passed --smoke passed --public-smoke passed\|skipped\|not_configured` | `release.sh` tự gọi. Ghi một dòng và audit `release.deployment_recorded` trong cùng transaction |
| `release deployment withdraw <org> <project> rollback\|manual_release\|other <github_user_id>` | Người vận hành gọi sau khi rollback hoặc release ngoài gate. Thêm một dòng `withdrawn`; người gọi phải có trong allowlist |
| `release deployment list <org> <project>` | Chỉ đọc, dòng mới nhất trước; `current=true` là bản đang được coi là chạy |

Exit code: `0` đã ghi hoặc đã có sẵn; `1` bị từ chối (in lý do, ghi audit `release.deployment_record_refused`); `2` tham số sai, không thấy project hoặc manifest; `3` không ghi được DB.

`record` từ chối khi:

- SHA, hai image hoặc run ID khác manifest đã đăng ký (`target_sha_mismatch`, `image_mismatch`, `pipeline_run_not_in_manifest`);
- `receipt_id` không phải biên nhận duyệt production của đúng manifest, SHA và run đó (`receipt_mismatch`);
- không có audit `release.deploy_gate_checked` với `ok=true` cho đúng các giá trị này (`gate_pass_not_found`);
- đã có bản ghi mới hơn, đã `withdraw`, hoặc manifest khác đã qua gate sau đó (`superseded`).

Mỗi lần gate đạt chỉ sinh tối đa một bản ghi, nên chạy lại lệnh là an toàn (`already_recorded`). Deploy lại cùng bản sau khi gate đạt lần nữa thì có bản ghi mới.

#### Khi ghi thất bại

Release vẫn thành công: `release.sh` thoát `0`, in cảnh báo cùng lệnh chạy lại, và ghi `deployment_record: FAILED …` vào `summary.txt`. Lý do giữ exit `0`: `release-run.sh` coi mọi mã khác `0` là release lỗi. Không rollback và không chạy lại release vì việc này; chỉ chạy lại đúng lệnh đã in, trước mọi release hoặc rollback khác. Nếu image cũ chưa có lệnh `release deployment` thì chạy lại cũng không được; để trống bản ghi.

#### "Đã từng deploy" và "đang chạy"

Một bản ghi chỉ nói bản đó **đã từng** deploy. Bản được coi là **đang chạy** phải thoả cả hai điều kiện:

1. là dòng mới nhất của project và không phải `withdrawn`;
2. sau nó, chưa có manifest **khác** nào của project qua gate.

Điều kiện 2 xử lý trường hợp bản mới đã deploy nhưng ghi thất bại. Hệ quả: nếu bản mới qua gate rồi deploy lỗi và tự rollback, hoặc chỉ chạy `--dry-run`, thì bản cũ cũng không còn được coi là đang chạy cho tới lần deploy qua gate tiếp theo.

`deploy.sh --rollback` và `release.sh --manual-approval` không ghi gì vào DB. Sau khi dùng một trong hai, **phải** chạy ngay:

```bash
sudo docker run --rm --network host --env-file /etc/aidevteam/app.env <API_IMAGE> \
  node node_modules/@aidevteam/db/dist/admin-cli.js release deployment withdraw <org> <project> rollback <github_user_id>
```

(`manual_release` thay cho `rollback` khi release ngoài gate.) Dùng image có lệnh này; image của bản vừa bị rollback vẫn dùng được. Quên chạy thì bản ghi cũ vẫn được coi là đang chạy: hệ thống không tự phát hiện được. `withdraw` không khôi phục bản ghi của phiên bản trước.

#### Bản ghi chứng minh được gì

- **Có:** manifest đã đăng ký, Owner đã duyệt production, gate đã đạt cho đúng SHA, image và run; sau đó có người giữ quyền truy cập DB chạy lệnh ghi. Thời điểm lấy từ đồng hồ DB (là lúc ghi, muộn hơn lúc deploy nếu phải chạy lại).
- **Không:** container thật sự đang chạy image đó. Kết quả health và smoke là lời khai của lệnh gọi. Người có `DATABASE_URL` có thể gõ lệnh tay sau khi gate đạt, và chủ DB có thể tắt trigger. Bảng này chưa nằm trong chuỗi niêm phong audit; sự kiện audit đi kèm thì có, khi `AUDIT_SEAL_ENABLED` bật.

---

## 6. Lưu bằng chứng, gom log sự cố và soạn postmortem (P6-11)

Chi tiết bảng quyết định cho từng tình huống sự cố sau deploy xem tại [POST_DEPLOY_RUNBOOK.md](./POST_DEPLOY_RUNBOOK.md).

1. **Lưu bằng chứng tự động trong `deploy/release.sh`:**
   - Mọi lần chạy thật (không áp dụng cho `--dry-run`) tạo thư mục `$DEPLOY_DIR/evidence/<UTC yyyymmddThhmmssZ>/` (thư mục mode `700`, file mode `600`, chủ sở hữu `root`), gồm:
     - `summary.txt`: khối tóm tắt release khi hoàn tất.
     - `steps.log`: output các bước sau khi lọc bỏ mọi dòng dạng `KEY=VALUE` mà `KEY` chứa `PASSWORD|SECRET|TOKEN|KEY`.
     - `result.txt`: `result=OK|GATE_FAILED|BACKUP_FAILED|MIGRATE_FAILED|DEPLOY_FAILED|SMOKE_FAILED` cùng bước dừng (luôn ghi qua `trap EXIT` kể cả khi lỗi giữa chừng).
   - Không đọc hoặc ghi nội dung `app.env`, `.pgpass`, `release-env`, hay output `docker inspect`/`env`.
2. **Gom bằng chứng sự cố trên VPS (`deploy/collect-evidence.sh`):**
   ```bash
   sudo /opt/aidevteam/collect-evidence.sh [--out <dir>]
   ```
   - Chỉ đọc: gom 200 dòng cuối `deploy.log`, `docker compose ps`, 200 dòng log cuối mỗi container `api`/`web`/`notifier` (đã lọc như trên), status code `curl` các `HEALTH_URLS`, và chỉ các dòng `IMAGE_*` của `release.env` / `release.prev.env`.
   - Cấm `docker inspect`, `env`, đọc `app.env` hoặc `.pgpass`.
   - Kiểm thử tự động: `bash tests/deploy/test_collect_evidence.sh`.
3. **Sinh bản nháp postmortem (`pnpm release:postmortem`):**
   ```bash
   pnpm release:postmortem \
     --evidence <dir> \
     --incident <INC-YYYYMMDD-NNN|none> \
     --version <x.y.z> \
     --out docs/incidents/<INC-YYYYMMDD-NNN>.md
   ```
   - Sinh bản nháp theo mẫu [POSTMORTEM_TEMPLATE.md](./POSTMORTEM_TEMPLATE.md) gồm tóm tắt, mốc thời gian UTC, ảnh hưởng, nguyên nhân (`CHƯA XÁC ĐỊNH`), rollback đã làm, bảng đường dẫn + SHA-256 từng file bằng chứng, và việc tiếp theo.
   - Chỉ đọc file, không gọi mạng, từ chối ghi đè nếu `--out` đã tồn tại. Đường dẫn dưới `docs/` dùng được làm `incident_report_ref` cho bước `INCIDENT_POSTMORTEM` (`P6-04`).

---

## 7. Dọn bản ghi `worker_instances` cũ (`OPS-21`, `KI-031`, `D-2026-12-29-04`)

Job nền trong `worker` giữ mặc định **tắt**; bật qua `app.env` với `WORKER_INSTANCE_RETENTION_ENABLED=true` (chỉ bật khi khớp đúng `"true"`). Mỗi giờ một lần (sau 60 giây khởi động), job xoá theo lô các dòng `worker_instances` có `last_heartbeat_at < now() - interval '30 days'` (theo đồng hồ DB) và **không** còn bị `agent_runs.lease_owner` hoặc `run_llm_tokens.worker_instance_id` tham chiếu (dòng còn tham chiếu được giữ lại và đếm vào `skipped`), rồi ghi một audit `worker_instance.retention_run` chỉ chứa số lượng (`deleted`, `skipped`, `retentionDays`, `cutoff`, `source`), không chứa label.

**Chạy tay trên VPS** (operator; nên chạy `--dry-run` trước):

```bash
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js worker-instances retention run --dry-run [--days N]
sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js worker-instances retention run --yes-delete-data [--days N]
```

Phải truyền đúng một trong `--dry-run` hoặc `--yes-delete-data`; `--days N` (`7..3650`, mặc định `30`) tuỳ chọn. Exit `0` thành công, `2` tham số sai, `1` lỗi khác.
