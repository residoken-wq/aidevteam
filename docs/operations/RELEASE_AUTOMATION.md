# Tự động hoá hồ sơ release và báo cáo sau release (OPS-03)

> Trạng thái: **Đang áp dụng** · Chỉ chạy tay trên máy điều phối bởi Claude (D-2026-11-27-03). Không chạy trong CI, không chạy nền, không cấp cho `agy`.

## 1. Mục đích và phạm vi

Hai script hỗ trợ giảm thao tác thủ công khi lập hồ sơ release (mẫu `docs/releases/0.2/*.md`):

1. `scripts/release-dossier.mjs` (`pnpm release:dossier`): tạo bản nháp `manifest.json` (hợp lệ với `parseReleaseManifest` trong `@aidevteam/contracts`, `policy_version: "1.0.1"`, `kind: "release_train"`) và `RELEASE_MANIFEST.md` (§1–§8, trạng thái `DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT`).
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
  [--json]
```

## 4. Chốt an toàn bắt buộc

- `--out` phải nằm trong repo và chưa tồn tại hoặc đang rỗng (tránh ghi đè hồ sơ cũ).
- `--approver-ids` bắt buộc truyền rõ (danh sách GitHub user ID số, không có mặc định).
- Comment `/approve-*` chỉ hợp lệ khi `user.type == "User"`, `user.id` nằm trong `--approver-ids`, `created_at == updated_at` (chưa sửa), và digest khớp SHA-256 của manifest tại `head.sha` (`git show <head>:<path>`).
- `--deploy-log` và `--smoke-log` được coi là dữ liệu không tin cậy: giới hạn tối đa 1 MiB, chỉ trích dòng khớp regex (`action=deploy result=…`, `PASS`/`FAIL`), và escape `|`, `<`, `` ` `` trước khi đưa vào Markdown.
- Người duyệt chỉ được ghi bằng GitHub user ID số, không ghi tên hiển thị hay username.
