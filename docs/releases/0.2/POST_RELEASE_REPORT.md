# Release 0.2: Post-release report

> **Trạng thái: `RELEASED`** (production, 05/12/2026 13:00 +07) · Soạn 05/12/2026 · Người soạn: Claude (AI), từ output Owner gửi trong phiên và dữ liệu GitHub API. Claude **không** đăng nhập VPS hay production.
> File này không chứa secret nào. `RELEASE_MANIFEST.md` giữ nguyên, để digest đã duyệt không đổi.

## 1. Định danh

| Trường | Giá trị |
|---|---|
| Phiên bản | `0.2.0` |
| `target_sha` | `0602ce1afe40ea2c9e6f71f8b48c15df566a94a2` |
| Image api | `ghcr.io/residoken-wq/aidevteam-api@sha256:95bb6fcd49f777bb29782b7f9a7149060c373f98529167f19b3448c206fa4bf8` |
| Image web | `ghcr.io/residoken-wq/aidevteam-web@sha256:df131928a033bae31ff24cbdc5af297442e990134f50c2375e03b54904771060` |
| `pipeline_run_id` | ci `47461651176` · build-image `47461651268` · main-guard `47461651260` |
| `release_manifest_digest` | `sha256:355b58c711bc877a7018bae62eeccb296d15a9e6e8f8ca2cfae8ac3aaf5a39c3`, tính từ manifest tại commit `d1b2265` (PR #105) |
| Môi trường | VPS `192.168.250.40`, web `:3301` qua NPM, `https://aicenter.conix.cloud`; không staging (D-2026-12-02-03) |
| Bản trước (để rollback) | 0.1.0, `699365c` |

## 2. Approval (nguồn: comment trên PR #105, đối chiếu bằng GitHub API)

| Loại | Comment | Người (GitHub ID) | Thời điểm | Đối chiếu |
|---|---|---|---|---|
| Production | [#issuecomment-7432904156](https://github.com/residoken-wq/aidevteam/pull/105#issuecomment-7432904156) | `228839459` (OWNER) | 2026-12-05T05:49:16Z | Digest khớp; chưa sửa sau khi đăng. Deploy lúc 06:00:17Z, tức 11 phút sau comment, trong TTL 120 phút (hết hạn 07:49:16Z) |
| UAT (sau deploy, manifest §6) | [#issuecomment-7433253427](https://github.com/residoken-wq/aidevteam/pull/105#issuecomment-7433253427) | `228839459` (OWNER) | 2026-12-05T06:18:27Z | Digest khớp; chưa sửa sau khi đăng |

- Biện pháp bù cho các gate không áp dụng (manifest §6): Owner chấp nhận bằng chính comment `/approve-production`, theo D-2026-12-02-03.
- `APPROVAL_RECORD.md`: Claude soạn giá trị từ GitHub API và `deploy.log`. **Người vận hành xác nhận** thì mới có hiệu lực.

## 3. Diễn biến (UTC; giờ Việt Nam = UTC+7)

| Thời điểm (UTC) | Sự kiện | Nguồn |
|---|---|---|
| 05/12 05:49:16 | Owner comment `/approve-production` | GitHub API |
| 05/12 ~05:5x | Bước A2 lỗi: `docker pull` báo thiếu đối số, vì `$API`/`$WEB` chưa được gán trong phiên shell đó. Claude gửi lại lệnh có gán biến và `echo` kiểm tra; Owner chạy lại thành công | Output Owner |
| 05/12 05:58:35 | Backup trước migrate: `aidevteam-20261205T055835Z.dump` (124 983 byte) + file `.sha256` | `ls -l` của Owner |
| 05/12 05:58–06:00 | Migrate 0026–0030 bằng image api mới (bước C2–C4) | Owner (chi tiết §5) |
| 05/12 06:00:17 | `operator=amin action=deploy result=OK` | `deploy.log` |
| 05/12 sau deploy | Smoke trên VPS: `api-live`, `api-ready`, `web-root` PASS; `public-root`, `public-headers` FAIL `curl_exit=28` | Output Owner |
| 05/12 sau deploy | Claude kiểm tra domain từ máy điều phối, chỉ GET: `/` → 307 `/login`, `/login` → 200, có `X-Content-Type-Options` và CSP, **thiếu HSTS** | Claude |
| 05/12 ~06:1x | Owner bật HSTS trên NPM. Kiểm tra lại: `Strict-Transport-Security: max-age=63072000; preload` | Claude |
| 05/12 06:18:27 | Owner comment `/approve-uat` | GitHub API |

## 4. Smoke và UAT

| Mục | Kết quả | Ghi chú |
|---|---|---|
| Smoke `api-live`, `api-ready`, `web-root` (trên VPS) | **PASS** | `api-ready` PASS nghĩa là DB và schema đạt mức image yêu cầu, tức đã migrate đủ |
| Smoke `public-root`, `public-headers` (trên VPS) | FAIL `curl_exit=28` | VPS không tự gọi được domain của chính nó qua NPM; runbook đã lường trước. Từ máy ngoài VPS, cả hai mục đạt sau khi bật HSTS |
| HSTS | **Đã khắc phục** | Thiếu từ Release 0.1 (repo chưa từng đặt header này). Owner bật trên NPM ngày 05/12 |
| UAT 1: đăng nhập, dashboard | **PASS** (Owner) | |
| UAT 2–4: PR trên trang task, duyệt contract, ẩn nút GitHub/Claude | **N/A** (Owner quyết định) | Production chưa có dự án nào (ảnh `/tasks`: "Chưa có dự án nào"). Phần này đã có E2E trên CI (PR #103, run 47459591694) |
| UAT 5: Approval Center chỉ đọc | **PASS** (Owner) | Theo comment "đạt" của Owner |
| UAT 6: đăng xuất | **PASS** (Owner) | |
| Ký UAT | **Đã ký** | `/approve-uat` 06:18:27Z |

Mục 1, 5, 6 được ghi PASS dựa trên xác nhận của Owner ("đã comment đạt vào #105"). Claude không tự thao tác trên production.

## 5. Migration và backup

| Mục | Giá trị | Trạng thái |
|---|---|---|
| Migration áp | 0026–0030 (chỉ thêm) | `api-ready` PASS chứng minh schema ≥ mức image yêu cầu. Output `status` sau migrate chưa được gửi: `UNVERIFIED` (chi tiết) |
| Backup trước migrate | `aidevteam-20261205T055835Z.dump`, 124 983 byte | Có file `.sha256`. Giá trị checksum chưa được gửi: `CHƯA GHI` |
| Rollback | Không cần | Bản 0.2 chạy ổn. Nếu cần: `deploy.sh --rollback` quay về 0.1, giữ schema 0030 (manifest §5) |

## 6. Bài học và việc đã sửa
1. **Biến shell trong runbook.** Lệnh dùng `$API`/`$WEB` lỗi khi biến chưa được gán trong phiên shell hiện tại. Đã sửa `PRODUCTION_RUNBOOK.md`: thêm bước `echo` kiểm tra, ghi rõ phải dùng cùng một phiên shell, và thêm lệnh dán sẵn link approval cho D1.
2. **Smoke công khai trên VPS luôn timeout.** Đã ghi rõ trong runbook: chạy `--public-url` từ máy ngoài VPS.
3. **HSTS thiếu từ 0.1.** Phát hiện nhờ smoke (P5-09). Đã bật trên NPM. Đề xuất thêm mục kiểm tra header vào checklist release.
4. **Production chưa có dữ liệu dự án.** UAT các tính năng theo task chưa thử được trên production. Có thể tạo project `Test …` cố định cho UAT các release sau. Đây là quyết định của Owner.

## Owner cần kiểm tra
- [ ] Xác nhận các giá trị trong `APPROVAL_RECORD.md`, thì bản ghi mới có hiệu lực.
- [ ] Gửi giá trị checksum (`cat …055835Z.dump.sha256`) và output `cli.js status` sau migrate, để chuyển §5 từ `UNVERIFIED`/`CHƯA GHI` sang đã kiểm chứng. Có thể bỏ qua nếu Owner chấp nhận `api-ready` PASS là đủ.
- [ ] Có tạo project `Test …` cố định trên production cho UAT sau này không?
- [ ] Code do AI viết, cần người review trước khi merge.
