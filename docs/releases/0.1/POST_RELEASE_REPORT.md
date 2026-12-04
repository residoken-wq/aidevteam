# Release 0.1 — Post-release report

> **Trạng thái: `RELEASED` (production, 02/12/2026)** · Soạn 02/12/2026 · Người soạn: Claude (AI), từ output Owner gửi và dữ liệu GitHub. Claude **không** đăng nhập VPS hay production.
> **Không có secret nào trong file này.** `RELEASE_MANIFEST.md` giữ nguyên để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `0.1.0` |
| `target_sha` | `699365c76c31a07d6237cec5715e0774b7406ec3` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:98645c3a01b30136914d97947da428b2a623083712b89419a21bbc3e961c822d` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:bcefbe31966c884ae4ba25a8d5f55cd421a45504a80a26c1b66f872ae2d2c153` |
| `pipeline_run_id` | ci `46627477499` · build-image `46627477498` |
| `release_manifest_digest` | `sha256:fba904a73ad888786f12bbd31e399c3f24f3a35553b89ad59bf504cf16c61b3e` (manifest tại PR #84) |
| Môi trường | VPS `192.168.250.40`, web `:3301` qua NPM `192.168.250.10`, `https://aicenter.conix.cloud`; PostgreSQL trên cùng VPS; không staging (D-2026-12-02-03) |
| Ngày production | **02/12/2026**, sớm 3 ngày so với mục tiêu 05/12 |

## 2. Approval (nguồn: comment trên PR #84, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| Production | [#issuecomment-7340930134](https://github.com/residoken-wq/aidevteam/pull/84#issuecomment-7340930134) | `228839459` | 2026-12-02T09:27:36Z | Digest khớp manifest. Deploy thành công 09:39:29Z, trong TTL 120 phút (hết hạn 11:27:36Z) |
| UAT (E-2: sau deploy) | [#issuecomment-7341916473](https://github.com/residoken-wq/aidevteam/pull/84#issuecomment-7341916473) | `228839459` | 2026-12-02T10:04:21Z | Digest khớp manifest |

- Ngoại lệ gate: `EXCEPTION_RELEASE_0.1.md`, Owner ký E-1…E-5 (D-2026-12-02-06).
- `APPROVAL_RECORD.md`: **người vận hành điền** (Claude không điền). Hiện vẫn là mẫu.

## 3. Diễn biến (UTC; giờ Việt Nam = UTC+7)

| Thời điểm | Sự kiện | Kết quả |
|---|---|---|
| trước 09:20 | Chuẩn bị A1–B7: OAuth App production, token `read:packages`, file deploy từ `main`, `app.env`, cài PostgreSQL, firewall, NPM | Xong (Owner báo) |
| — | C1–C3: migrate `--network host` | 25/25 migration, `pending` rỗng |
| 09:20:58 | C4: backup `aidevteam-20261202T092058Z.dump` (122 558 byte, sha256 `b5de827b…7a0af`) | OK |
| 09:21:12 | D1: dry-run | OK |
| 09:27:36 | `/approve-production` | Hợp lệ |
| ~09:30 | Deploy lần 1 | `/health/ready` 503: `pg_hba.conf` thiếu dòng cho mạng container `172.30.250.0/24` |
| 09:36:40 | Deploy lần 2, sau khi thêm dòng `pg_hba` | api OK; `:3301` connection refused. Owner dừng bằng Ctrl+C |
| 09:37:09 | Deploy lần 3 | `:3301` connection reset |
| 09:39:10 → 09:39:29 | Deploy lần 4, sau khi bỏ `PORT=3001` khỏi `app.env` | **`result=OK`** |
| sau 09:39 | E1–E2: health api/web 200, `release.env` đúng 2 digest, Owner được thêm vào allowlist, org `conix`, `org_admin`, platform admin, đăng nhập được | OK |
| 10:04:21 | `/approve-uat` | Ký |

Không có lần nào chạy image hay digest khác manifest. Lần 1–3 không ghi `result=OK`. Release đầu không có bản trước, nên `deploy.sh` không tự rollback.

## 4. Lỗi gặp khi chạy và cách xử lý (đã sửa runbook)

| # | Lỗi | Nguyên nhân | Đã sửa |
|---|---|---|---|
| 1 | `git clone` không có thư mục `deploy/` | Branch mặc định của repo là `claude/eager-hamilton-m9n8ig` | Runbook B2 thêm `--branch main` (#85). Owner đổi branch mặc định sang `main` |
| 2 | `docker login --password-stdin` "bị treo"; token hiện lên terminal | Lệnh chờ EOF, cần Ctrl+D | B3 dùng `read -rsp` (token không hiện) |
| 3 | `sudo: user postgres not found` | VPS chỉ có client PostgreSQL | B5 hướng dẫn cài server và tạo DB |
| 4 | `<approval-url>` / `<org-slug>` gây `syntax error` | Placeholder có dấu `<` | D1 dùng URL giả đúng định dạng; E2 điền sẵn `conix` |
| 5 | 503 `no pg_hba.conf entry for host "172.30.250.x"` | Migrate chạy `--network host` nên không phát hiện thiếu quyền cho mạng container | B5 bắt buộc cả 2 dòng `pg_hba` **trước** mục C |
| 6 | `:3301` refused/reset | `PORT=3001` trong `app.env` áp cho cả `web` | B4 bỏ `PORT`, ghi rõ lý do |
| 7 | Restore thử: `PGHOST is required` | Lệnh Claude soạn cho U8-1 thiếu `PGHOST` | E3 dùng `env PGHOST=/var/run/postgresql` |

Lỗi 4, 6 và 7 do runbook Claude soạn có sai sót; các bước "chưa chạy với Docker thật" đã ghi `UNVERIFIED` từ trước.

## 5. UAT (E-2, trên production, chỉ một tài khoản)

Kết quả Owner gửi lần cuối (công cụ checklist): **PASS 23 / FAIL 1** (U8-1, do lỗi 7 ở §4). Sau đó Owner báo "done" và ký `/approve-uat`.

| Nhóm | Kết quả | Ghi chú của Claude |
|---|---|---|
| Đã xác minh từ output (U0-1, U0-2, U0-3, U0-6/U1-3, U0-7, U8-2) | PASS | Có bằng chứng output |
| Owner kiểm tra (U0-4, U1-1, U1-2, U1-4, U1-5, U2-3, U3-5, U6-3/U6-4, U8-4, U8-5) | PASS | Theo Owner. Claude không nhận output U8-4 / U8-5 |
| U8-1 restore thử | **PASS** | Bằng chứng 2026-12-04T01:06:08Z: `restore ok target=aidevteam_restore_test schema_version=0025`, sha256 `b5de827b…7a0af` khớp backup C4; DB thử đã xoá |
| Nhóm mặc định N/A Owner đổi thành PASS | PASS (theo Owner) | **U5-2/U5-4** (mock worker tắt trên production) và **U8-3** (release đầu, chưa có bản trước) không thể chạy trên production → Claude ghi **N/A**. **E1 firewall LAN**: **PASS**, bằng chứng 04/12/2026: `curl -m 5 -I http://192.168.250.40:3301/` từ một máy LAN khác → `Connection timed out after 5001 milliseconds`. Các mục khác (nhiều role, project/task/Kanban, run center, quản trị org): có E2E trên CI; phần thao tác thật trên production theo Owner |

## 6. Trạng thái gate sau release

| Gate | Trạng thái |
|---|---|
| CI trên `target_sha` | ✅ |
| Manifest + digest | ✅ |
| Owner duyệt production đúng SHA + digest, trong TTL | ✅ |
| UAT (sau deploy, E-2) | ✅ đã ký; U8-1 và firewall LAN có bằng chứng (04/12) |
| Rollback plan | ✅ (dừng stack, runbook G); chưa diễn tập |
| `APPROVAL_RECORD.md` | ❌ người vận hành chưa điền |
| G-04: GitHub Pro + branch protection `main` | ❌ còn mở |
| Tính năng post-0.1 tắt trên production | ✅ `app.env` không có biến bật |

## 7. Việc tiếp theo

1. Owner điền `APPROVAL_RECORD.md` (production + UAT). Claude đã chuẩn bị giá trị trong phiên.
2. ~~Bằng chứng U8-1 và firewall LAN~~ — đã có (04/12).
3. Lên lịch backup định kỳ (cron `backup.sh`) và nhắc thay token `read:packages` trước khi hết hạn (R-32).
4. G-04: nâng GitHub Pro + bật branch protection cho `main`, hoặc ghi quyết định khác.
5. Dữ liệu tạo trong UAT trên production: archive, không xoá.

## Owner cần kiểm tra

- Diễn biến §3 có khớp với những gì anh/chị đã làm không.
- Kết luận UAT ở §5: đặc biệt các mục Claude ghi N/A / `UNVERIFIED` thay cho PASS.
- Các việc ở §7.
