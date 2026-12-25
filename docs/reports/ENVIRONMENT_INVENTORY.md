# P0-02 — Environment Inventory

> Ngày: 26/11/2026 · Không ghi bất kỳ giá trị secret nào. Giá trị chưa biết ghi `CHƯA CẤU HÌNH` / `UNVERIFIED`.

## 1. Công cụ phát triển (lấy từ lệnh `--version` trong môi trường làm việc của Claude, 26/11/2026)

| Công cụ | Phiên bản | Nguồn |
|---|---|---|
| Node.js | v24.22.3 (LTS "Krypton") — khớp `.nvmrc` | `node --version`; tarball kiểm SHA-256 với `SHASUMS256.txt` của nodejs.org |
| pnpm | 10.34.9 — khớp `packageManager` | `pnpm --version` |
| TypeScript | 6.0.3 | `package.json` (pin) |
| git | 2.43.0 | `git --version` |
| Docker CLI / Compose | 29.9.3 / v5.7.1 (môi trường Claude **không có Docker daemon**) | `docker --version`, `docker compose version` |
| PostgreSQL (test cục bộ) | 16.15 | `psql --version` |
| Python | 3.13.18 (không dùng trong sản phẩm) | `python3 --version` |

## 2. CI (GitHub Actions)

| Hạng mục | Giá trị |
|---|---|
| Runner | `ubuntu-latest` |
| Workflow | `ci` (lint, typecheck, unit, integration với PostgreSQL), `build-image` (discover + build api/web; push ghcr.io khi merge `main`) |
| PostgreSQL service | `postgres:16-bookworm@sha256:cd0e9518…ef37` (digest lấy 25/11/2026) |
| Base image ứng dụng | `node:24.22.3-bookworm-slim@sha256:873f586f…b34530` |
| Action | Pin theo commit SHA (xem comment trong `.github/workflows/*.yml`) |
| Kết quả gần nhất | Xanh trên PR #3–#7 (xem `TEST_EVIDENCE.md`) |

## 3. GitHub

| Hạng mục | Giá trị | Trạng thái |
|---|---|---|
| Repo | `residoken-wq/aidevteam` (**public**, tài khoản cá nhân) | Đã xác minh qua API 30/11/2026 (`visibility: public`); Owner xác nhận public là **cố ý** (D-2026-11-30-09) |
| Gói | Free (theo CLAUDE.md §3 O-02) — Owner sẽ nâng Pro trước 05/12 | `UNVERIFIED` (không đọc được thông tin gói) |
| Branch protection `main` | Chưa bật (API 30/11/2026: "Branch not protected") | `DEFINED – NOT ENFORCED`. Repo public dùng được branch protection ở mọi gói — Owner bật theo `docs/operations/BRANCH_PROTECTION.md` |
| Protected environment có required reviewer | O-01 dựa trên giả định repo private. Với repo public, theo GitHub Docs required reviewers có ở mọi gói (https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-deployments/managing-environments-for-deployment) | `UNVERIFIED` — chưa thử; thay đổi cơ chế duyệt là quyết định của Owner, approval vẫn theo O-01 (comment `/approve-*`) cho tới khi có quyết định khác |
| GitHub Actions | Đã bật (CI chạy trên PR #2 trở đi) | Đã xác minh |
| Package ghcr.io | `aidevteam-api`, `aidevteam-web`, `aidevteam-runner` (image test D6-5, D-2026-12-12-18) — push khi merge `main` | Quyền đọc cho tài khoản máy: `CHƯA CẤU HÌNH` |
| OAuth App (ADR-005) | — | `CHƯA CẤU HÌNH` (Owner đăng ký) |
| GitHub App (P5-01) | Tên `conixaicenter`, App ID `6002521`, quyền giai đoạn 1 (chỉ đọc, D-2026-12-01-04). Installation ID `187716338` (tài khoản `residoken-wq`, chỉ repo đã chọn: 5 repo sản phẩm khác, không gồm `aidevteam`). Tên repo **không** ghi vào đây vì repo này public (R-28); Owner giữ danh sách | Owner đăng ký 01/12/2026; quyền thực tế trên GitHub chưa đối chiếu (`UNVERIFIED`, checklist GITHUB_APP.md §4) |
| 2FA tài khoản Owner | Chưa bật | Rủi ro R-11 |

## 4. Hạ tầng production / staging

| Hạng mục | Giá trị | Trạng thái |
|---|---|---|
| VPS chạy Docker | IP LAN `192.168.250.40`, NPM forward tới `:3301` | Owner đổi 02/12/2026 (D-2026-12-02-05; trước đó ghi `192.168.250.30`) |
| Cổng publish cho NPM | `3301` → container `web:3000` | Người dùng cung cấp |
| Reverse proxy / TLS | Nginx Proxy Manager riêng, IP `192.168.250.10` | Người dùng cung cấp |
| Mạng nội bộ compose | `172.30.250.0/24` (`INTERNAL_SUBNET`) | Đề xuất — kiểm tra không trùng mạng VPS |
| `TRUSTED_PROXY_IPS` | = `INTERNAL_SUBNET` | Xem `AUTH_SETUP.md` §5 |
| Firewall `DOCKER-USER` chỉ cho NPM vào `:3301` | Lệnh đã soạn (CICD.md §3.4) | `CHƯA CHẠY` |
| Domain production | `aicenter.conix.cloud` | Owner cung cấp 30/11/2026. DNS, certificate, Proxy Host: `CHƯA XÁC MINH` |
| Domain staging | `aicenter-staging.conix.cloud` | Owner cung cấp 30/11/2026. DNS, certificate, Proxy Host: `CHƯA XÁC MINH` |
| Vị trí stack staging (VPS, cổng, DB, OAuth App riêng) | — | `CHƯA CẤU HÌNH`. `deploy/deploy.sh` đang ghi cứng `--project-name aidevteam` nên **chưa** chạy được staging và production trên cùng VPS |
| VPS runner (D-6, P4-06 phương án B) | Ubuntu (phiên bản `CHƯA CẤU HÌNH`). IP public: Owner cung cấp 12/12/2026, **không ghi vào repo public** (D-2026-12-12-16) | Cài đặt theo `RUNNER_ISOLATION.md` bước 1–8 (bước 9 start service khi Owner duyệt nấc 1): `CHƯA CHẠY` |
| Pull image trên VPS runner | Classic PAT riêng, chỉ `read:packages`, có hạn (D-2026-12-12-17) | `CHƯA CẤU HÌNH` (Owner tạo, operator `docker login --password-stdin`) |
| PostgreSQL production: phiên bản, vị trí | — | `UNVERIFIED` (SQL dùng tính năng từ PG 13; test trên 16) |
| Tách role DB (migrate/owner vs ứng dụng) | — | `CHƯA CẤU HÌNH` |
| PostgreSQL production | Cài trên chính VPS `192.168.250.40` (02/12/2026), DB/user `aidevteam`, nghe `localhost,192.168.250.40`, `pg_hba` cho `192.168.250.40/32` + mạng container `172.30.250.0/24`; cổng 5432 chặn khỏi LAN | Owner cài theo runbook B5; phiên bản server: `CHƯA GHI` |
| Backup DB | `deploy/backup.sh` qua `/etc/cron.d/aidevteam-backup`, **19:30 UTC hằng ngày (02:30 giờ Việt Nam)**, VPS chạy `Etc/UTC`; lưu `/var/backups/aidevteam` (quyền 600, giữ 14 bản), log `/var/log/aidevteam-backup.log`; mật khẩu qua `/root/.pgpass` | Chạy tay OK 2026-12-04T01:56:01Z; restore thử OK 04/12 (`schema_version=0025`). Lần chạy tự động đầu tiên: **chưa xác minh**. Bản sao ngoài VPS: `CHƯA CẤU HÌNH` — thiết kế đã duyệt (D-2026-12-04-04: mã hoá `age` → máy 1 → Google Drive), chờ Owner cài theo `docs/operations/BACKUP_OFFSITE.md` (R-33). RPO ≤ 24h; RTO: `CHƯA ĐO` |
| Token pull ghcr.io | Classic PAT `residoken-wq`, chỉ `read:packages`, có hạn (D-2026-12-02-04) | `CHƯA CẤU HÌNH` |
| `/etc/aidevteam/app.env`, `/opt/aidevteam/host.env` | Mẫu: `.env.example`, `deploy/host.env.example` | `CHƯA CẤU HÌNH` |
| `PROVIDER_SECRET_KEK_DIR` | `CHƯA CẤU HÌNH` | `CHƯA CẤU HÌNH` (ADR-015, đường dẫn thư mục chứa file `aidev-kek-v<N>` mount `:ro`; xem `docs/operations/KEK_ROTATION.md`) |
| `PROVIDER_SECRET_KEK_CURRENT` | `CHƯA CẤU HÌNH` | `CHƯA CẤU HÌNH` (ADR-015, số phiên bản KEK hiện tại dùng để mã hoá key mới) |

## 5. Tham số policy (CLAUDE.md §4)

| Tham số | Giá trị |
|---|---|
| `execution_time_local` | `null` — `CHƯA CẤU HÌNH` |
| `ttl_minutes` | `null` — `CHƯA CẤU HÌNH` (chặn deploy) |
| `notification_channels` | `[]` — `CHƯA CẤU HÌNH` |
| Người duyệt thay | `null` — `CHƯA CẤU HÌNH` (fail closed) |
| `policy_version` đang hiệu lực | v1.0.1 — file `SOURCE_MISSING` |

## Owner cần kiểm tra
- [x] Domain production `aicenter.conix.cloud`, staging `aicenter-staging.conix.cloud` (30/11/2026).
- [x] Vị trí PostgreSQL production, lịch backup (04/12/2026). Staging: không dùng (D-2026-12-02-03).
- [ ] Phiên bản PostgreSQL server; nơi lưu bản sao backup ngoài VPS (R-33).
- [ ] Đăng ký **2 OAuth App** (production và staging; callback `https://<domain>/auth/github/callback`).
- [ ] Xác nhận subnet `172.30.250.0/24` không trùng mạng trên VPS.
- [ ] Đăng ký OAuth App production, tạo classic PAT `read:packages` cho VPS, chạy rule `DOCKER-USER`. Staging: không dùng (D-2026-12-02-03).
