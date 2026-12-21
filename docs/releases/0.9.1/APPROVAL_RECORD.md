# Release 0.9.1: Approval record

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Soạn tự động từ GitHub API và log do Owner cung cấp.
> Bản ghi chỉ có hiệu lực khi Owner (con người) kiểm tra và xác nhận nội dung.
> Nguồn duy nhất là comment trên PR manifest #311. Teams/chat không phải nguồn approval (CLAUDE.md §2-7).
> Người duyệt chỉ ghi bằng GitHub user ID số, không ghi tên.

## 1. Đối chiếu trước khi ghi

| Kiểm tra | Kết quả |
|---|---|
| Comment do tài khoản trong `--approver-ids` viết (ID số) | `RECORDED` (production: 228839459; uat: 228839459) |
| `user.type == "User"` và chưa bị sửa (`created_at == updated_at`) | Đạt trên mọi comment RECORDED |
| Digest trong comment = digest manifest tại head `1b1cfb4` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` (`git show 1b1cfb4:docs/releases/0.9.1/manifest.json`) |
| `target_sha` + image trên VPS khớp manifest | Đạt theo output Owner dán: `release.sh` `Manifest OK (release_version=0.9.1, target_sha=dea8eb8…)`, D1 `images are 0.9.1`, A8 đăng ký đúng digest |
| `pipeline_run_id` là run xanh của đúng `target_sha` | Đạt: Claude đối chiếu GitHub API ngày 21/12/2026, `ci` `50698090734` và `build-image` `50698090693` trên `dea8eb8`: completed / success |
| Deploy trong TTL | Đạt (trong TTL 120 phút trước deploy `2026-12-21T04:53:58Z`) |

## 2. Bản ghi

| Trường | UAT | Production |
|---|---|---|
| Trạng thái bản ghi | `RECORDED` | `RECORDED` |
| `approval_id` | `pr-311-uat-7902082245` | `pr-311-prod-7900071232` |
| `approver_id` (GitHub user ID số) | `228839459` | `228839459` |
| `decision` | `APPROVE` | `APPROVE` |
| `timestamp` | `2026-12-21T04:58:58Z` | `2026-12-21T02:56:29Z` |
| `project_id` | `aidevteam` | `aidevteam` |
| `environment` | `uat` | `production` |
| `release_manifest_digest` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` | `sha256:54835eb361ab3b386475b4c34c2203789687b5834416ad8961852081bb7026ea` |
| `target_sha` | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` | `dea8eb81727d7679a37231ccb0c11e28fa0a2bde` |
| `pipeline_run_id` | `50698090734` | `50698090734` |
| `source_comment_url` | https://github.com/residoken-wq/aidevteam/pull/311#issuecomment-7902082245 | https://github.com/residoken-wq/aidevteam/pull/311#issuecomment-7900071232 |
| `recorded_at` | `2026-12-21T04:59:13Z` (Claude đối chiếu API) | `2026-12-21T04:49:21Z` (Claude đối chiếu API, trước bước 3) |
| Người vận hành ghi (GitHub user ID số) | Claude soạn; Owner `228839459` xác nhận khi merge PR này | Như cột UAT |

## 3. Comment `/approve-*` bị từ chối

Không có comment `/approve-*` nào bị từ chối.

## 4. Ghi chú

- **Thứ tự bước:** approval production (02:56:29Z) được comment **trước** khi bước 1 chạy thành công (bước 1 lần đầu dừng ở `invalid argument --manifest-path`, sửa bằng #312, chạy lại thành công khoảng 04:50Z). Digest không đổi nên approval vẫn đúng đối tượng, nhưng lệch thứ tự `RELEASE_AUTOMATION.md` §5.0 (bước 2 sau bước 1).
- **TTL:** deploy `[6/8]` lúc 04:53:26Z, cách comment 116 phút 57 giây, trong `ttl_minutes: 120`.
- Giờ deploy 10:00 → thực tế 11:53 (giờ VN) theo ngoại lệ D-2026-12-21-01 (tính là lô của khung 09:00).
