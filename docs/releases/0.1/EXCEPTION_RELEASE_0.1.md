# Release 0.1 — Phiếu ngoại lệ gate release (cần Owner ký)

> **Trạng thái: `OWNER SIGNED — E-1, E-2, E-3, E-4, E-5`** (02/12/2026, trả lời trong phiên; D-2026-12-02-06) · Soạn 02/12/2026 · Người soạn: Claude (AI).
>
> **Cơ sở:**
> - CLAUDE.md §5.5: thiếu xác nhận v1.0.2 thì cần ngoại lệ bằng văn bản, thiếu cả hai là `NO_GO`.
> - D-2026-12-02-02: Owner quyết định không dùng staging cho 0.1, vì Owner là người dùng duy nhất.
> - CLAUDE.md §1: quyết định của Owner trong `DECISION_LOG.md` đứng trên `RELEASE_POLICY.md`.
>
> **Phạm vi:** **chỉ** Release 0.1 (`target_sha` `699365c76c31a07d6237cec5715e0774b7406ec3`). Release sau quay về policy đang hiệu lực, trừ khi có quyết định khác.

## 1. Vì sao cần phiếu này

`policies/approval-policy.yaml` (v1.0.1) bắt buộc 7 gate trước production:
- `pull_request_checks_passed`;
- `claude_review_status_passed`;
- `staging_verified`;
- `uat_signed_off`;
- `release_manifest_generated`;
- `rollback_plan_ready`;
- `owner_approval_valid`.

Ngoài ra, v1.0.1 đòi **protected environment có required reviewer**. Gói GitHub hiện tại không có tính năng này (O-01).

Claude **không** được tự bỏ gate (CLAUDE.md §2 quy tắc 12). Các gate dưới đây chỉ được thay thế khi Owner ký phiếu này.

## 2. Gate được thay thế và biện pháp bù

| # | Gate theo policy | Lý do không đáp ứng | Biện pháp thay thế | Rủi ro còn lại |
|---|---|---|---|---|
| **E-1** | `staging_verified` | Owner quyết định không dùng staging (D-2026-12-02-02) | (a) CI trên đúng `target_sha` xanh: unit, integration, 25 file E2E, SCA, secret scan (run 46627477499). (b) Chạy `deploy.sh --dry-run` trên VPS trước lần deploy thật. (c) Backup DB trước deploy. (d) Health check `/health/ready`; `deploy.sh` tự rollback khi health lỗi | Lần chạy `deploy.sh` với Docker thật **đầu tiên** là trên production. Lỗi cấu hình (env, mạng, NPM, OAuth callback) chỉ lộ ra trên production. Hiện chỉ Owner dùng, nên ảnh hưởng chỉ tới Owner |
| **E-2** | `uat_signed_off` **trước** production | Không có staging để làm UAT | UAT làm **ngay sau deploy, trên production**, trước khi dùng thật hay mời thêm người. Theo `UAT_CHECKLIST.md`, dùng dữ liệu giả. UAT fail thì rollback theo manifest §7 | Có một khoảng thời gian production chạy khi chưa có UAT |
| **E-3** | `claude_review_status_passed` | Chưa có check `claude-review` đáng tin (P5-07 chưa làm) | Mọi PR trong phạm vi đã được người review và đồng ý merge từng PR (D-2026-11-25-03), cộng với required CI. Review của Claude không tính là approval | Một người vừa review vừa merge (R-21) |
| **E-4** | Protected environment có required reviewer (O-01) và xác nhận v1.0.2 | Gói GitHub không hỗ trợ; v1.0.2 chưa xác nhận | Theo phương án B (v1.0.2, giai đoạn 1): Owner comment `/approve-production <release_manifest_digest>` trên PR manifest. Người vận hành đối chiếu SHA và digest, rồi ghi `APPROVAL_RECORD.md` (9 trường) **trước khi** chạy deploy | Approval không được backend xác minh tự động (P6-05/P6-08 chưa làm). Owner chưa bật 2FA (R-11) |
| **E-5** | `rollback_plan_ready` cho release đầu tiên | Chưa có bản trước để `--rollback` | Rollback = dừng stack (lệnh ở manifest §7); dữ liệu DB giữ nguyên; backup từ bước E-1c | Lệnh dừng stack chưa chạy với Docker thật (UNVERIFIED) |

## 3. Không thay thế (vẫn bắt buộc)

| Gate / điều kiện | Trạng thái 02/12 |
|---|---|
| `pull_request_checks_passed` | ✅ CI run 46627477499 |
| `release_manifest_generated` | 🟡 Manifest freeze 02/12; digest tính trên PR manifest |
| `owner_approval_valid`: `/approve-production` khớp đúng SHA + digest | ❌ Chưa tới bước |
| OAuth App **production** (callback `https://aicenter.conix.cloud/auth/github/callback`), client secret chỉ nằm trong `/etc/aidevteam/app.env` | ❌ `CHƯA CẤU HÌNH` (G-07) |
| `ttl_minutes` có giá trị | ✅ 120 phút (D-2026-12-02-07) |
| Token pull image: classic PAT `residoken-wq` **chỉ** `read:packages`, có hạn (D-2026-12-02-04) | ❌ `CHƯA CẤU HÌNH` |
| `/etc/aidevteam/app.env` (quyền `600`), DB production, NPM Proxy Host `aicenter.conix.cloud → 192.168.250.40:3301`, rule `DOCKER-USER` | ❌ `CHƯA CẤU HÌNH` |
| Seed dữ liệu giả **không** chạy trên production (bị chặn khi `NODE_ENV=production`) | ✅ Code chặn; người vận hành không chạy `seed` |
| Thêm Owner vào allowlist và gán role bằng CLI admin sau khi deploy | Làm trong UAT |
| Không bật biến tính năng post-0.1 (manifest §2) | Người vận hành kiểm tra `app.env` |

**Ngoài phiếu này:** G-04 (GitHub Pro + branch protection, hạn 04/12) do Owner đã cam kết trong CLAUDE.md §4. Nếu không làm kịp thì cần một quyết định riêng.

## 4. Ký

Owner ký bằng một trong hai cách:
- comment trên PR chứa phiếu này: `/sign-exception release-0.1 E-1 E-2 E-3 E-4 E-5`, có thể bỏ bớt mục không đồng ý;
- hoặc trả lời trong phiên, rồi Claude ghi lại nguyên văn.

Người vận hành chép vào bảng dưới.

| Trường | Giá trị |
|---|---|
| Owner (GitHub user ID số) | `228839459` (`residoken-wq`) |
| Các mục được ký | E-1, E-2, E-3, E-4, E-5 (toàn bộ) |
| Thời điểm (Asia/Ho_Chi_Minh) | 02/12/2026 |
| Link comment / bằng chứng | Trả lời trong phiên Claude Code, nguyên văn: "Ký ngoại lệ … → trả lời trong phiên" cho câu hỏi ký `/sign-exception release-0.1 E-1 E-2 E-3 E-4 E-5`; ghi tại D-2026-12-02-06 |
