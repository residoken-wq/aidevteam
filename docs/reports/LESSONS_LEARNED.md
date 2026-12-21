# Bài học kinh nghiệm sau Release 0.1–0.9.2

> Tổng hợp thuần tuý từ các báo cáo sau release, manifest, runbook, báo cáo diễn tập và nhật ký quyết định đã có trong repo. Không bổ sung sự kiện ngoài nguồn; không có secret, mật khẩu, IP nội bộ mới hay thông tin cá nhân người thật (người duyệt chỉ ghi bằng GitHub user ID số).
>
> **Quy ước trạng thái:**
> - `ĐÃ SỬA`: chỉ dùng khi tài liệu nguồn dẫn rõ PR đã merge xử lý vấn đề đó.
> - `MỞ`: vấn đề/hành động theo nguồn vẫn còn mở hoặc chưa hoàn tất.
> - `UNVERIFIED`: nguồn ghi đã xử lý thủ công (trên VPS/NPM/runbook) nhưng không dẫn PR đã merge hoặc chưa kiểm chứng thực tế.

---

## 1. Bảng bài học theo Release (0.1 → 0.9.2)

### 1.1. Release 0.1 (`0.1.0`, `699365c`, 02/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| `git clone` trên VPS không có thư mục `deploy/` | `docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 1 | Branch mặc định của repo lúc đó là `claude/eager-hamilton-m9n8ig` | Runbook B2 thêm `--branch main` (**PR #85**, xác nhận đã merge tại `docs/releases/0.2/RELEASE_MANIFEST.md` §3); Owner (`228839459`) đổi branch mặc định repo sang `main` (`DECISION_LOG.md` D-2026-12-02-08) | **ĐÃ SỬA** (PR #85) |
| `docker login --password-stdin` bị treo và làm hiện token lên terminal | `docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 2; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §B3 | Lệnh chờ EOF (cần Ctrl+D) và hiển thị chuỗi dán trên terminal | Sửa runbook B3 dùng `read -rsp` để ẩn token khi nhập (nằm trong nhóm hồ sơ 0.1 `#83–#89`, nhưng báo cáo §4 mục 2 không dẫn số PR riêng) | `UNVERIFIED` |
| Lỗi `sudo: user postgres not found` khi chuẩn bị DB production | `docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 3 & §3; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §B5 | VPS ban đầu chỉ cài PostgreSQL client, chưa có PostgreSQL server | Owner cài PostgreSQL server trên VPS; bổ sung hướng dẫn cài server và tạo DB vào runbook B5 (không dẫn số PR riêng ở §4 mục 3) | `UNVERIFIED` |
| Placeholder `<approval-url>` / `<org-slug>` gây `syntax error` trên shell | `docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 4; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §D1, §E2 | Runbook Claude soạn để dấu `<...>` khiến bash hiểu là ký tự chuyển hướng | Sửa runbook D1 dùng URL giả đúng định dạng đặt trong ngoặc kép; E2 điền sẵn `conix` (không dẫn số PR riêng ở §4 mục 4) | `UNVERIFIED` |
| Deploy lần 1 thất bại: `/health/ready` trả 503 (`no pg_hba.conf entry for host "172.30.250.x"`) | `docs/releases/0.1/POST_RELEASE_REPORT.md` §3 (~09:30) & §4 mục 5; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §B5 | Bước migrate chạy `--network host` nên không phát hiện `pg_hba.conf` thiếu quyền cho mạng bridge container `172.30.250.0/24` | Owner thêm dòng `pg_hba.conf` cho mạng container trên VPS; sửa runbook B5 bắt buộc cả 2 dòng `pg_hba` trước mục C (không dẫn số PR riêng ở §4 mục 5) | `UNVERIFIED` |
| Deploy lần 2–3 thất bại: cổng `:3301` bị `connection refused` / `connection reset` | `docs/releases/0.1/POST_RELEASE_REPORT.md` §3 (09:36–09:39) & §4 mục 6; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §B4 | Runbook Claude soạn ghi `PORT=3001` vào `app.env`, mà `compose.yaml` nạp file này cho cả `api` và `web`, làm `web` nghe nhầm cổng `3001` thay vì `3000` | Bỏ `PORT=3001` khỏi `app.env` trên VPS (deploy lần 4 đạt `result=OK`); sửa runbook B4 bỏ `PORT` và ghi rõ lý do (không dẫn số PR riêng ở §4 mục 6) | `UNVERIFIED` |
| Restore thử (U8-1) ban đầu FAIL với lỗi `PGHOST is required` | `docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 7 & §5; `docs/releases/0.1/PRODUCTION_RUNBOOK.md` §E3 | Lệnh Claude soạn cho U8-1 thiếu biến `PGHOST` khi chạy bằng user `postgres` | Sửa runbook E3 dùng `env PGHOST=/var/run/postgresql`; restore thử PASS ngày 04/12 (`schema_version=0025`, `aidevteam_restore_test`, không dẫn số PR riêng ở §4 mục 7) | `UNVERIFIED` |
| `APPROVAL_RECORD.md` chưa được điền ngay tại thời điểm viết báo cáo; UAT chỉ dùng 1 tài khoản và một số mục N/A (`U5-2/U5-4`, `U8-3`) | `docs/releases/0.1/POST_RELEASE_REPORT.md` §2, §5, §6, §7 mục 1; `docs/releases/0.1/APPROVAL_RECORD.md` | Quy trình giai đoạn 1 người vận hành tự điền; release đầu chưa có bản trước và mock worker tắt trên production | Chủ động soạn giá trị đối chiếu từ GitHub API và xác nhận trong phiên 04/12 (`APPROVAL_RECORD.md` trạng thái `RECORDED`; không dẫn số PR riêng trong file) | `UNVERIFIED` |
| Chưa đặt lịch cron backup, chưa có bản sao ngoài VPS (`R-33`), và chưa bật branch protection `main` (`G-04`) | `docs/releases/0.1/POST_RELEASE_REPORT.md` §6, §7 mục 3–4; `docs/reports/ENVIRONMENT_INVENTORY.md` §4; `docs/governance/RISKS.md` R-19, R-33 | Cron backup và offsite chưa cài lúc deploy 0.1; repo gói Free / chưa bật ruleset | Cron backup cục bộ cài ngày 04/12 (lần chạy tự động đầu tiên chưa xác minh ở `ENVIRONMENT_INVENTORY.md` §4); script offsite thêm ở PR #97 (`0.2/RELEASE_MANIFEST.md` §3) nhưng Owner chưa cài/diễn tập trên VPS/Drive; `G-04` vẫn `NOT_ENFORCED` | **MỞ** |

### 1.2. Release 0.2 (`0.2.0`, `0602ce1`, 05/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Bước A2 `docker pull` báo thiếu đối số (`requires 1 argument`) | `docs/releases/0.2/POST_RELEASE_REPORT.md` §3 (~05:5x) & §6 mục 1; `docs/releases/0.2/PRODUCTION_RUNBOOK.md` dòng 11–16 | Biến `$API`/`$WEB` chưa được gán trong phiên shell hiện tại (mở shell mới hoặc `sudo -i`) | Gửi lại lệnh có gán biến + `echo`; sửa `0.2/PRODUCTION_RUNBOOK.md` thêm `echo`, ghi rõ phải dùng cùng phiên shell và thêm lệnh dán sẵn link approval cho D1 (không dẫn số PR riêng cho lần sửa runbook ở §6 mục 1) | `UNVERIFIED` |
| Smoke trên VPS: `public-root`, `public-headers` FAIL `curl_exit=28` | `docs/releases/0.2/POST_RELEASE_REPORT.md` §3, §4, §6 mục 2; `docs/operations/RELEASE_AUTOMATION.md` §5 | VPS không tự gọi được domain công khai của chính nó qua NPM (hairpin timeout) | Ghi vào runbook 0.2 chạy `--public-url` từ máy ngoài VPS; từ 0.3 `deploy/release.sh` bổ sung cờ `--skip-public-smoke` (**PR #116**, xác nhận đã merge tại `docs/releases/0.3/RELEASE_MANIFEST.md` §3) | **ĐÃ SỬA** (cờ `--skip-public-smoke` ở PR #116; vẫn kiểm domain từ ngoài VPS) |
| Thiếu header `Strict-Transport-Security` (HSTS) từ Release 0.1 | `docs/releases/0.2/POST_RELEASE_REPORT.md` §3 (~06:1x), §4, §6 mục 3 | Repo chưa từng đặt HSTS (TLS kết thúc tại reverse proxy NPM); chưa bật trên NPM | Phát hiện qua smoke (`P5-09`); Owner (`228839459`) bật HSTS trên NPM (`max-age=63072000; preload`); kiểm tra domain ngoài VPS ở các runbook sau (thao tác cấu hình trên NPM ngoài repo, không có PR code) | `UNVERIFIED` |
| UAT mục 2–4 trên production phải ghi N/A | `docs/releases/0.2/POST_RELEASE_REPORT.md` §4 & §6 mục 4 | Production lúc deploy 0.2 chưa có dự án nào (`/tasks`: "Chưa có dự án nào") | Owner (`228839459`) tạo project test cố định (`test01`) trên production để dùng cho UAT các release sau (xác nhận còn dữ liệu ở `0.3/POST_RELEASE_REPORT.md` §5; thao tác dữ liệu trên production, không qua PR) | `UNVERIFIED` |
| Thiếu output `migrate status` và giá trị checksum backup trong báo cáo sau release | `docs/releases/0.2/POST_RELEASE_REPORT.md` §5 & §7; `docs/releases/0.3/POST_RELEASE_REPORT.md` §7 mục 1 | Quy trình chạy tay rời rạc, operator không gửi đủ output `status` và checksum | Từ 0.3 dùng `deploy/release.sh` (**PR #116**, xác nhận đã merge tại `docs/releases/0.3/RELEASE_MANIFEST.md` §3) tự chạy backup + SHA-256, `migrate status/up` và in khối tóm tắt cuối | **ĐÃ SỬA** (PR #116) |

### 1.3. Release 0.3 (`0.3.0`, `0c31870`, 05/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Deploy lô thứ hai trong cùng ngày 05/12 (0.2 lúc 13:00 +07, 0.3 lúc 17:36 +07), trái Policy 1.0.2 | `docs/releases/0.3/POST_RELEASE_REPORT.md` §3 & §7 mục 2; `docs/governance/DECISION_LOG.md` D-2026-12-05-08 | Ngoại lệ do Owner (`228839459`) quyết định để "test `release.sh` lần đầu"; chưa có cơ chế chặn tự động khi deploy tay | P6-03/P6-08 bổ sung bảng `release_trains` (`UNIQUE (project_id, train_date)`) và `admin release gate` (merged trong cụm Phase 6 `#123..#138` tại `0.4/RELEASE_MANIFEST.md` §3), nhưng deploy tay bằng `--manual-approval` vẫn không bị gate chặn | **MỞ** |
| Script `scripts/release-dossier.mjs` ghi cứng policy `1.0.1` | `docs/releases/0.3/POST_RELEASE_REPORT.md` §7 mục 3; `docs/releases/0.4/RELEASE_MANIFEST.md` §3 | Policy chuyển sang `1.0.2` từ 05/12 nhưng script lập hồ sơ vẫn giữ `1.0.1` | Sửa trong **PR #122** (dẫn trực tiếp tại `0.3/POST_RELEASE_REPORT.md` §7 mục 3 và xác nhận đã merge tại `0.4/RELEASE_MANIFEST.md` §3) | **ĐÃ SỬA** (PR #122) |
| Xuất hiện dòng `curl: (7) Failed to connect to 192.168.250.40 port 3301` trong lúc health check | `docs/releases/0.3/POST_RELEASE_REPORT.md` §4 dòng 51 | Container `web` đang trong quá trình khởi động lại khi `deploy.sh` thử kết nối | Cơ chế retry của `deploy.sh` thử lại và đạt `result=OK` (không cần PR sửa lỗi) | `UNVERIFIED` |
| `APPROVAL_RECORD.md` soạn sau deploy thay vì trước bước C1 | `docs/releases/0.3/POST_RELEASE_REPORT.md` §2; `docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-3 | Khi backend xác minh tự động tắt, Policy 1.0.2 §4 yêu cầu ghi `APPROVAL_RECORD.md` trước deploy nhưng thực tế mới đối chiếu API trước C1 | Lặp lại ở 0.4; đề xuất ở release sau soạn bản ghi production trước bước C1 | **MỞ** |

### 1.4. Release 0.4 (`0.4.0`, `2c96348`, 08/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Comment `/approve-production` đầu tiên (`#issuecomment-7505933358`) hết hạn trước giờ train | `docs/releases/0.4/POST_RELEASE_REPORT.md` §2, §3 & §6 S-4; `docs/releases/0.4/PRODUCTION_RUNBOOK.md` §B1 | Approval chỉ có `ttl_minutes: 120` (Policy 1.0.2 §5); comment lúc 04:28:29Z hết hạn 06:28:29Z trước khi deploy | Owner (`228839459`) comment lại lần 2 lúc 06:42:22Z; runbook B1 nhấn mạnh comment trong vòng 120 phút trước C1 | **MỞ** (phụ thuộc thao tác đúng cửa sổ TTL) |
| Deploy lúc 13:56 (+07), sớm 4 phút so với mốc train 14:00 | `docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-1; `docs/governance/DECISION_LOG.md` D-2026-12-08-09 | Policy 1.0.2 chỉ nêu mốc 14:00, chưa quy định dung sai deploy sớm | Owner (`228839459`) chấp nhận dung sai tối đa khoảng 15 phút (`D-2026-12-08-09`), đưa vào Policy 1.0.3 (`early_deploy_tolerance_minutes: 15`); gate có nhánh `deploy_before_train_window` (**PR #183** đã merge) | **MỞ** (PR kích hoạt Policy 1.0.3 #187 chờ Owner merge) |
| `manifest.json` chưa đăng ký vào bảng `release_manifests` trước khi duyệt; production chưa có project `aidevteam` | `docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-2; `docs/governance/DECISION_LOG.md` D-2026-12-08-10 | Thiếu bước đăng ký trước duyệt theo `D-2026-12-06-02`; Approval Center không hiện release 0.4 và không dùng được gate tự động | Sau deploy 08/12, Owner tạo project `conix/aidevteam` và chạy `admin release manifest create conix aidevteam manifest.json 228839459`; quy định từ 0.5 phải đăng ký trước khi Owner comment | **MỞ** (chờ áp dụng ở release 0.5) |
| Dán nhiều dòng từ runbook vào terminal ở A2–A4 làm mất dòng cuối (`install`, `sed`, `docker pull` web không chạy) | `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 1 | Thao tác dán nhiều dòng vào terminal không báo lỗi ngay; dry-run A7 bắt được (`unknown argument: --manual-approval`) | Mẫu `docs/operations/templates/PRODUCTION_RUNBOOK.template.md` quy định mỗi khối một lệnh + đối chiếu checksum (OPS-07, **PR #182** đã merge `4f56108`); hiệu quả thực tế cần kiểm ở release sau | `UNVERIFIED` (mẫu đã có, chưa dùng ở release thật) |
| Lệnh `docker compose` trong runbook thiếu `--env-file` (`host.env`, `release.env`) | `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 2 & §8 | `compose.yaml` yêu cầu `IMAGE_API`/`IMAGE_WEB`, thiếu `--env-file` khiến `docker compose ps/stop` lỗi | Đã sửa trong hồ sơ 0.4 (commit `8445492`); 5 tài liệu vận hành còn lại được sửa (OPS-07, **PR #182** đã merge `4f56108`) | **ĐÃ SỬA** (PR #182) |
| `scripts/post-release-report.mjs` còn tính digest kiểu cũ (SHA-256 của file) | `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 3 & §8 | Chưa cập nhật script theo `D-2026-12-06-02` (digest JSON chuẩn hoá `computeReleaseManifestDigest`), làm script báo mọi comment 0.4 là "digest mismatch" | Phải soạn báo cáo 0.4 bằng tay từ GitHub API; script chuyển sang digest JSON mặc định, giữ `--digest-mode file-sha256` cho release cũ (OPS-07, **PR #182** đã merge `4f56108`) | **ĐÃ SỬA** (PR #182) |
| `deploy/release.sh` chưa tự kiểm 3 cờ mới (`SUPPORT_GATEWAY_ENABLED`, `NOTIFICATION_EMAIL_ENABLED`, `NOTIFICATION_RULES_ENABLED`) | `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 4 & §8; `docs/releases/0.4/RELEASE_MANIFEST.md` §10 | Danh sách `FEATURE_FLAGS` trong `release.sh` chỉ có 9 cờ cũ | Bước A5 trong `0.4/PRODUCTION_RUNBOOK.md` kiểm tay; 3 cờ được thêm vào `FEATURE_FLAGS` của `deploy/release.sh` (OPS-07, **PR #182** đã merge `4f56108`) | **ĐÃ SỬA** (PR #182) |

### 1.5. Release 0.5 (`0.5.0`, `f51c5de`, 12/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Khung train thực tế (`09:00`) khác khung ghi trong `RELEASE_MANIFEST.md` §1 (`14:00`) | `docs/releases/0.5/POST_RELEASE_REPORT.md` §1 & §6 S-2; `docs/releases/0.5/APPROVAL_RECORD.md` §2b | Owner (`228839459`) đổi sang khung `09:00` trong phiên 12/12 để test sớm; `manifest.json` không chứa giờ deploy nên digest không đổi nhưng `RELEASE_MANIFEST.md` §1 ghi cứng giờ dự kiến | Ghi khung thật vào `0.5/APPROVAL_RECORD.md` §2b; ở `docs/releases/0.8/RELEASE_MANIFEST.md` §1 đổi nhãn thành "Thời điểm production dự kiến" (không dẫn PR sửa script/mẫu dossier chung) | `UNVERIFIED` |
| Output dán vào phiên bị cắt mất đầu khối tóm tắt `release.sh` | `docs/releases/0.5/POST_RELEASE_REPORT.md` §6 S-3 | Dán trực tiếp output terminal dài vào phiên; phải lấy lại từ `summary.txt` trong thư mục bằng chứng | Đề xuất bước C1 trong runbook in sẵn lệnh `cat` file `summary.txt` (chưa bổ sung trong `0.6`/`0.8 PRODUCTION_RUNBOOK.md` §C1) | **MỞ** |
| `collect-evidence.sh` chưa gom log `worker` | `docs/releases/0.5/POST_RELEASE_REPORT.md` §6 S-4; `docs/releases/0.5/RELEASE_MANIFEST.md` §10; `docs/releases/0.6/RELEASE_MANIFEST.md` §2 & §3; `docs/releases/0.6/POST_RELEASE_REPORT.md` §3 (A2) | 0.5 mới thêm service `worker` vào `compose.yaml`, script gom bằng chứng cũ chưa cập nhật | Sửa `deploy/collect-evidence.sh` gom thêm log `worker` ở OPS-10 (**PR #212**, xác nhận đã merge trong phạm vi 0.6 tại `0.6/RELEASE_MANIFEST.md` §2–§3) và cài lên VPS ở bước A2 khi deploy 0.6 | **ĐÃ SỬA** (PR #212) |
| Owner chạy lệnh kiểm tra trên PowerShell không có `grep` | `docs/releases/0.5/POST_RELEASE_REPORT.md` §4 (E1) & §6 S-5 | Máy Windows của Owner dùng PowerShell, runbook chỉ ghi lệnh bash dùng `grep` | Claude chạy `curl -sSI` kiểm tra E1 từ máy điều phối; đề xuất bổ sung biến thể PowerShell vào runbook (chưa bổ sung trong `0.6`/`0.8 PRODUCTION_RUNBOOK.md` §E1) | **MỞ** |
| Thiếu output log D1 (`policy_loaded`, `notifier idle`), D2 (header bảo mật `api`) và trường người vận hành ghi (`UNVERIFIED`) | `docs/releases/0.5/POST_RELEASE_REPORT.md` §4 & §7; `docs/releases/0.5/APPROVAL_RECORD.md` §2 | Owner chưa gửi output 2 lệnh log D1, kết quả D2 và xác nhận cuối cho bản ghi `DRAFT` | `policy_loaded version=1.0.3` và D2 header `api` đã kiểm tra `PASS` ở 0.6 và 0.8 (`0.6/POST_RELEASE_REPORT.md` §3–§4, `0.8/POST_RELEASE_REPORT.md` §4); `notifier idle` và xác nhận bản ghi 0.5 vẫn chưa bổ sung | **MỞ** |

### 1.6. Release 0.6 (`0.6.0`, `83df9e4`, 14/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| `release.sh` 0.6 chưa tự kiểm 3 cờ `CODING_RUNNER_*` | `docs/releases/0.6/POST_RELEASE_REPORT.md` §6; `docs/releases/0.6/RELEASE_MANIFEST.md` §2; `docs/releases/0.7/RELEASE_MANIFEST.md` §2 & §3; `docs/releases/0.8/RELEASE_MANIFEST.md` §2 & §3; `docs/releases/0.8/POST_RELEASE_REPORT.md` §3 | `release.sh` 0.6 mới kiểm 16 cờ, chưa thêm 3 cờ `CODING_RUNNER_*` | Bước A5 kiểm tay 19 cờ đều tắt; bổ sung 3 cờ `CODING_RUNNER_*` vào `deploy/release.sh` ở OPS-11 (**PR #233**, xác nhận đã merge trong phạm vi 0.7/0.8 tại `0.7/RELEASE_MANIFEST.md` §3, `0.8/RELEASE_MANIFEST.md` §3) và cài lên VPS ở bước A2 khi deploy 0.8 | **ĐÃ SỬA** (PR #233) |
| Thiếu chi tiết UAT từng mục (1–5) và ca âm `remote_coding`; hồ sơ còn `DRAFT` | `docs/releases/0.6/POST_RELEASE_REPORT.md` §4 (E2) & §7; `docs/releases/0.6/APPROVAL_RECORD.md` §2 | Owner báo "UAT đạt" tổng quát trong phiên, chưa gửi chi tiết từng mục và xác nhận lưu trữ worker thử nghiệm `Test remote` | Ghi mục chờ Owner bổ sung chi tiết UAT và xác nhận `APPROVAL_RECORD.md` / `POST_RELEASE_REPORT.md` ở §7 | **MỞ** |

### 1.7. Release 0.7 (`0.7.0`, `ac63f5f`, 18/12/2026 — đánh dấu `SUPERSEDED`, không deploy)

> Kiểm tra thư mục `docs/releases/0.7/` bằng `ls`: chỉ có `manifest.json`, `PRODUCTION_RUNBOOK.md`, `RELEASE_MANIFEST.md`; **thiếu `POST_RELEASE_REPORT.md` và `APPROVAL_RECORD.md`** (không tự kết luận lý do). `RELEASE_MANIFEST.md` và `PRODUCTION_RUNBOOK.md` ghi `SUPERSEDED (18/12/2026): Release 0.7 không deploy. Thay bằng Release 0.8`, và `docs/releases/0.8/RELEASE_MANIFEST.md` ghi 0.7 chưa deploy.

| Sự cố / Ghi nhận trong hồ sơ | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Bản ghi quyết định D-6 nấc 2 (`D-2026-12-14-03`) chưa có trong `DECISION_LOG.md`; test PostgreSQL cục bộ không chạy trên máy điều phối | `docs/releases/0.7/RELEASE_MANIFEST.md` §2 & §10; `docs/releases/0.8/RELEASE_MANIFEST.md` §2 & §10; `docs/governance/DECISION_LOG.md` | Quyết định nấc 2 chốt trong phiên 14/12 còn chờ PR governance; cổng PostgreSQL test cục bộ bị Windows giữ nên test DB chỉ chạy trong CI | Ghi nhận trong danh sách rủi ro còn mở của manifest 0.7 và 0.8 | **MỞ** |

### 1.8. Release 0.8 (`0.8.0`, `7b7bdec`, 19/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| C1 lần 0 giữ placeholder `--approval-ref` và C1 lần 1 chạy nhầm `release-0.6.env` với approval của 0.8 | `docs/releases/0.8/POST_RELEASE_REPORT.md` §3 & §6; `docs/releases/0.8/APPROVAL_RECORD.md` §3 | Gõ nhầm tên file ở `--release-env`; `release.sh --manual-approval` chưa đối chiếu `API_IMAGE`/`WEB_IMAGE` với `manifest.json` và runbook C1 chưa in sẵn lệnh đầy đủ. Lần 1 deploy lại image 0.6 nhưng `deploy.log` ghi `result=OK` dưới approval 0.8 | Claude phát hiện qua đối chiếu image trong summary; Owner chạy lại C1 lần 2 với `release-0.8.env` đạt `result=OK` (`05:49:12Z`) trong TTL; ghi sự cố vào `0.8/APPROVAL_RECORD.md` §3; đề xuất sửa `release.sh --manual-approval` và mẫu runbook C1 | **MỞ** |
| Hướng dẫn runbook D4 kiểm `journalctl` trống và lệnh kiểm `release.env` dùng sai tên khoá (`API_IMAGE`) | `docs/releases/0.8/POST_RELEASE_REPORT.md` §4 (D4) & §6; `docs/releases/0.8/PRODUCTION_RUNBOOK.md` §D4 | Worker từ xa không ghi log mỗi heartbeat nên `journalctl` trống vẫn có thể bình thường; `deploy.sh` ghi `IMAGE_API`/`IMAGE_WEB` thay vì `API_IMAGE` | Kiểm tra heartbeat qua `worker_instances.last_heartbeat_at` (26 giây) và trạng thái `Online` trên giao diện; đề xuất sửa runbook D4 ở bản sau | **MỞ** |
| Deploy 0.8 trễ hơn mốc khung `09:00` trong ngày | `docs/releases/0.8/POST_RELEASE_REPORT.md` §1 & §7; `docs/releases/0.8/APPROVAL_RECORD.md` §1; `docs/governance/DECISION_LOG.md` D-2026-12-19-01 | Trước 19/12 policy chưa quy định rõ trường hợp deploy trễ trong khung đã định | Owner (`228839459`) chốt không giới hạn thời gian deploy trễ trong khung (giữ trần 1 lô/khung, 2 lô/ngày/project và TTL 120 phút), đã ghi `D-2026-12-19-01` vào `DECISION_LOG.md` (PR #256 nêu tại `0.8/POST_RELEASE_REPORT.md` §1, §7) | **ĐÃ SỬA** (`D-2026-12-19-01`) |
| Thiếu tên file + SHA-256 backup lần 2 (`CHƯA CÓ`) và chi tiết UAT từng mục (1–7); hồ sơ còn `DRAFT` | `docs/releases/0.8/POST_RELEASE_REPORT.md` §4 (E2), §5 & §7; `docs/releases/0.8/APPROVAL_RECORD.md` §2 | Summary lần 2 và chi tiết từng mục UAT chưa được dán vào phiên; mới có backup lần 1 (ngay trước deploy 0.8, không có migration ở giữa) | Đánh dấu `CHƯA CÓ` cho backup lần 2 và chờ Owner xác nhận `POST_RELEASE_REPORT.md`, `APPROVAL_RECORD.md` | **MỞ** |

### 1.9. Release 0.9 (`0.9.0`, `03e2df3`, 20/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Quá nhiều bước tay khi deploy; script gom bước tạm gặp clone cũ thuộc `root` (A1) và user vận hành thiếu `~/.pgpass` (A6) | `docs/releases/0.9/POST_RELEASE_REPORT.md` §3 & §6; `docs/operations/RELEASE_AUTOMATION.md` §5.0; `docs/releases/README.md` | Runbook cũ nhiều khối dài; lần đầu gom bước gặp thư mục `/tmp/aidevteam-src` của `root` và user vận hành chưa có `.pgpass` | Xử lý tại chỗ ở 0.9.0 (`sudo rm -rf`, `psql -w` bằng `root` với `release-env`); hợp nhất thành quy trình 3 bước OPS-15 (**PR #286** đã merge: `deploy/release-prepare.sh`, `deploy/release-run.sh`), bỏ mẫu runbook dài | `UNVERIFIED` (chưa chạy thật trên VPS tới 0.9.1) |
| Kiểm tra `policy_loaded` chỉ đọc 200 dòng log cuối nên D1 báo FAIL nhầm | `docs/releases/0.9/POST_RELEASE_REPORT.md` §4 (D1) & §6 | Container `api` in nhiều log sau khi nạp policy nên dòng `policy_loaded version=1.0.3` trôi khỏi 200 dòng cuối | Grep toàn bộ log xác nhận `policy_loaded version=1.0.3` (`06:49:28Z`); sửa sang kiểm toàn bộ log trong OPS-15 (**PR #286**) | `UNVERIFIED` (chưa chạy thật trên VPS tới 0.9.1) |
| Thứ tự B2: bước release chạy trước khi đối chiếu comment `/approve-production` qua GitHub API | `docs/releases/0.9/POST_RELEASE_REPORT.md` §3 & §6; `docs/releases/0.9/APPROVAL_RECORD.md` §1 | Owner chạy bước 3 ngay sau khi comment (`06:48:08Z`) trước khi gửi link để Claude đối chiếu (`~06:50Z`) | Đối chiếu sau vẫn đạt trong TTL; `RELEASE_AUTOMATION.md` §5.0 quy định chỉ chạy bước 3 sau khi đã báo khớp | **MỞ** |
| UAT chỉ chạy mục chặn 1–6; 33 ca `UAT-09-01…33` không chạy theo quyết định Owner 20/12 | `docs/releases/0.9/POST_RELEASE_REPORT.md` §4, §6 & §7; `docs/releases/0.9/APPROVAL_RECORD.md` §3; `docs/releases/0.9/UAT_CHECKLIST.md` | Owner (`228839459`) chốt kiểm 6 mục chặn và ký `/approve-uat`, chưa chạy 33 ca chi tiết; E1 `<domain>` từ Windows ngoài VPS đạt `PASS` (`HTTP/1.1 307`, `nosniff`, CSP, HSTS) nhưng bổ sung sau khi lập báo cáo | Ghi nhận rủi ro tính năng mới chưa kiểm trên production và tình trạng hồ sơ `DRAFT` vào `KNOWN_ISSUES.md` (`KI-023`, `KI-024`) | **MỞ** |
| Mô tả trong `RELEASE_MANIFEST.md` §2 (PR #268) lệch với code 0.9.0 về điểm chặn `contract_not_approved` | `docs/releases/0.9/POST_RELEASE_REPORT.md` §6; `docs/releases/0.9/RELEASE_MANIFEST.md` §2 (#268) | Từ 0.8 đến 0.9.0, chặn nằm ở Worker API lúc agent nhận việc, chưa nằm ở API giao việc (dispatch + retry do PR #280 làm, vào 0.9.1) | Đính chính tại `0.9/POST_RELEASE_REPORT.md` §6; giữ nguyên `RELEASE_MANIFEST.md` đã duyệt để không đổi digest | **MỞ** (chờ 0.9.1) |

### 1.10. Release 0.9.1 (`0.9.1`, `dea8eb8`, 21/12/2026) & Release 0.9.2 (`0.9.2`, `9e70064`, 21/12/2026)

| Sự cố / Vướng mắc | Nguồn (file + mục) | Nguyên nhân | Hành động đã làm (PR nếu có) | Trạng thái |
|---|---|---|---|---|
| Bước 1 OPS-15 ở 0.9.1 dừng với lỗi `invalid argument: --manifest-path must look like docs/releases/X.Y/manifest.json` | `docs/releases/0.9.1/POST_RELEASE_REPORT.md` §3 & §6 mục 1; `docs/releases/0.9.2/RELEASE_MANIFEST.md` §2 (#312) | Công cụ 3 bước OPS-15 chỉ mới được viết và test cho thư mục `X.Y`, chưa có ca test cho bản vá `X.Y.Z` trước lần chạy thật đầu tiên | Sửa `deploy/release-prepare.sh` nhận thêm thư mục `X.Y.Z` kèm test ở FIX-06 (**PR #312** đã merge); công cụ mới cần ca test cho bản vá `X.Y.Z` trước lần chạy thật | **ĐÃ SỬA** (PR #312) |
| Comment `/approve-production` ở 0.9.1 được gửi trước `STEP 1 DONE`; khi deploy TTL chỉ còn khoảng 3 phút (116 phút 57 giây / 120 phút) | `docs/releases/0.9.1/POST_RELEASE_REPORT.md` §2, §3 & §6 mục 2; `docs/releases/0.9.1/APPROVAL_RECORD.md` §4; `docs/releases/0.9.2/POST_RELEASE_REPORT.md` §6 mục 1 | Ở 0.9.1, Owner comment `/approve-production` (02:56:29Z) trước khi bước 1 lần 2 hoàn tất sau PR #312 (~04:50Z), làm ngược thứ tự `RELEASE_AUTOMATION.md` §5.0 | Digest không đổi nên approval vẫn hợp lệ; giữ quy tắc chỉ comment `/approve-production` sau dòng `STEP 1 DONE` (0.9.2 đi đúng thứ tự: deploy sau comment 3 phút 32 giây) | **MỞ** (phụ thuộc thao tác đúng thứ tự sau `STEP 1 DONE`; 0.9.2 đã thực hiện đúng) |
| Dòng `curl: (7) Failed to connect … port 3301` xuất hiện ở `[6/8]` khi deploy 0.9.1 (0.9.2 không xuất hiện) | `docs/releases/0.9.1/POST_RELEASE_REPORT.md` §6 mục 3; `docs/releases/0.9.2/POST_RELEASE_REPORT.md` §6 mục 2 | `health_ok` trong `deploy/deploy.sh` vốn đã retry (`HEALTH_RETRIES`); dòng `curl: (7)` chỉ là stderr của lần thử đầu khi container `web` đang khởi động, không phải lỗi | Không phải lỗi; 0.9.1 vẫn đạt `result=OK` và smoke `web-root` PASS, 0.9.2 không xuất hiện | Không phải lỗi (`health_ok` có `HEALTH_RETRIES`) |

---

## 2. Mẫu lặp lại được ghi nhận từ các nguồn

1. **Dán nhiều dòng và lỗi shell thủ công trên VPS:**
   - Lỗi `docker login --password-stdin` và placeholder `<...>` (`docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 2, 4).
   - Mất biến môi trường `$API`/`$WEB` khi đổi shell (`docs/releases/0.2/POST_RELEASE_REPORT.md` §6 mục 1).
   - Dán nhiều dòng ở bước A2–A4 bị rơi dòng cuối mà không báo lỗi; nhờ bước `--dry-run` mới phát hiện (`docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 1).
   - Từ 0.5 dùng mẫu mỗi khối một lệnh nhưng vẫn gặp cắt đầu khối tóm tắt khi dán vào phiên (`docs/releases/0.5/POST_RELEASE_REPORT.md` §6 S-3), lệch công cụ Windows PowerShell không có `grep` (`0.5/POST_RELEASE_REPORT.md` §6 S-5), và gõ nhầm `--release-env` ở bước C1 (`docs/releases/0.8/POST_RELEASE_REPORT.md` §6).
2. **Lệch giữa chuẩn digest file Markdown và digest JSON chuẩn hoá / script chưa theo kịp thay đổi policy & cờ:**
   - `scripts/release-dossier.mjs` từng ghi cứng policy `1.0.1` khi chuyển sang `1.0.2` (`docs/releases/0.3/POST_RELEASE_REPORT.md` §7 mục 3).
   - `scripts/post-release-report.mjs` vẫn tính SHA-256 file Markdown khi 0.4 chuyển sang digest JSON (`docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 3; `docs/governance/DECISION_LOG.md` D-2026-12-06-02).
   - `deploy/release.sh` chưa tự kiểm 3 cờ mới của 0.4 (`docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 4), `collect-evidence.sh` thiếu log `worker` ở 0.5 (sửa ở PR #212), `release.sh` 0.6 chưa kiểm 3 cờ `CODING_RUNNER_*` (sửa ở PR #233), và `release.sh --manual-approval` chưa đối chiếu image với `manifest.json` (`docs/releases/0.8/POST_RELEASE_REPORT.md` §6).
3. **Approval hết hạn trước giờ train và lệch thứ tự quy trình thủ công:**
   - Comment `/approve-production` đầu tiên ở 0.4 hết hạn sau `ttl_minutes: 120` trước giờ train (`docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-4).
   - `APPROVAL_RECORD.md` nhiều lần hoàn tất sau deploy (0.1 chưa điền ban đầu; 0.3 và 0.4 soạn sau deploy dù Policy 1.0.2 §4 yêu cầu trước C1: `docs/releases/0.1/POST_RELEASE_REPORT.md` §6, `docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-3; các bản 0.5, 0.6, 0.8 vẫn đang ở trạng thái `DRAFT — CHỜ OWNER XÁC NHẬN` và thiếu một số bằng chứng UAT/log/backup summary).
   - Đăng ký manifest vào `release_manifests` bị bỏ sót tới sau deploy 0.4 (`docs/releases/0.4/POST_RELEASE_REPORT.md` §6 S-2), nhưng **đã được áp dụng đúng trước duyệt** từ 0.5 (`docs/releases/0.5/POST_RELEASE_REPORT.md` §6 S-1, `0.6/POST_RELEASE_REPORT.md` §3, `0.8/POST_RELEASE_REPORT.md` §3). Chế độ `--manual-approval` vẫn không chặn ngoại lệ 2 lô/ngày (`docs/releases/0.3/POST_RELEASE_REPORT.md` §3).
4. **Lệnh `docker compose` thiếu `--env-file` (`host.env` + `release.env`):**
   - Ghi nhận ở hồ sơ 0.4 và 5 tài liệu vận hành (`docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 2), cũng như ghi chú từ đợt 0.1/0.2 trong `docs/operations/AUTH_SETUP.md` §3.
5. **Khác biệt mạng/môi trường giữa kiểm thử cục bộ và VPS production:**
   - Migrate chạy `--network host` bỏ sót quyền `pg_hba` cho subnet container (`docs/releases/0.1/POST_RELEASE_REPORT.md` §4 mục 5); `PORT=3001` dùng chung ảnh hưởng container `web` (`§4 mục 6`).
   - VPS gọi domain công khai qua NPM luôn timeout (`curl_exit=28`), lặp lại từ 0.2 sang 0.3 và 0.4 (`docs/releases/0.2/POST_RELEASE_REPORT.md` §4, §6 mục 2; `docs/releases/0.4/PRODUCTION_RUNBOOK.md` §C1).
   - Diễn tập DR trên host Windows gặp lệch phiên bản `pg_dump` 18.6 vs server 16.16 (`docs/reports/DR_DRILL_REPORT.md` §2.1) và kiểm thử chịu lỗi `run-resilience.mjs` mới chạy trên Windows (`docs/reports/RESILIENCE_REPORT.md` §4.2); các bước dựng VPS mới và giải mã backup offsite vẫn `UNVERIFIED` (`docs/reports/DR_DRILL_REPORT.md` §4).

---

## 3. Bài học về test chập chờn (TEST-07, TEST-08, TEST-10, TEST-11)

1. **Không so thời gian DB (`now()`) với `Date.now()` của máy chạy test:**
   - Đồng hồ giữa PostgreSQL local và tiến trình chạy test trên Windows có thể lệch vài giây (`github-sync` từng lệch ~7,4 giây), làm phép so sánh chéo đồng hồ bị sai dù logic đúng.
   - Luôn đối chiếu các mốc thời gian trong cùng một đồng hồ (ví dụ so `next_attempt_at` với `processed_at` đều lấy từ `now()` của DB).
2. **Seed nhiều dòng trong một transaction để tránh `fsync` từng lệnh:**
   - Chạy hàng nghìn câu `INSERT`/`UPDATE` ở chế độ auto-commit tạo ra số lần `fsync` tương ứng, dễ vượt timeout trên PostgreSQL Windows (`run-metrics-sql-equivalence` từng mất hơn 60 giây với ~2.040 lệnh auto-commit).
   - Gom toàn bộ bước seed vào một transaction (`BEGIN` ... `COMMIT` trên một `PoolClient`) để giảm xuống còn một `fsync` mà vẫn giữ nguyên dữ liệu test.
3. **Test migration up/down toàn bộ cần timeout theo số migration và dùng `beforeAll` khi `it` độc lập:**
   - Khi số lượng migration tăng lên, một lượt `resetSchema` + `migrateUp`/`migrateDown` dễ vượt ngưỡng 30 giây mặc định; cần đặt timeout phù hợp theo số migration (hiện `120_000 ms`).
   - Khi các `it` trong cùng file dùng dữ liệu tách biệt và không làm bẩn schema của nhau, chuyển `resetSchema` sang `beforeAll` thay vì `beforeEach` để tránh chạy lại toàn bộ migration nhiều lần.

---

## Owner cần kiểm tra

- [ ] Xác nhận các mục đánh dấu `UNVERIFIED` ở 0.1 và 0.2 (các lần sửa runbook/cấu hình VPS/NPM không gắn số PR riêng trong báo cáo sau release) đã phản ánh đúng thực tế vận hành.
- [ ] 5 tài liệu vận hành nêu tại `docs/releases/0.4/POST_RELEASE_REPORT.md` §7 mục 2 đã được sửa `--env-file` ở PR #182; xác nhận khi dùng thực tế.
- [ ] Ba việc sửa từ Release 0.4 (digest JSON cho `scripts/post-release-report.mjs`, 3 cờ mới trong `deploy/release.sh`, mẫu runbook mỗi khối một lệnh) đã merge ở PR #182; mẫu runbook đã dùng ở 0.5, 0.6, 0.8 (`collect-evidence.sh` sửa ở PR #212, 3 cờ `CODING_RUNNER_*` sửa ở PR #233).
- [ ] Xem xét kích hoạt các chốt tự động đang tắt (approval verify + email notification + `admin release gate`) để giảm lệ thuộc thao tác tay.
- [ ] Xác nhận các bản ghi `DRAFT` của 0.5, 0.6, 0.8, 0.9 (`POST_RELEASE_REPORT.md`, `APPROVAL_RECORD.md`), kết quả kiểm chứng OPS-15 (`deploy/release-prepare.sh`, `deploy/release-run.sh`, PR #286) khi chạy thật ở 0.9.1, và bổ sung `D-2026-12-14-03` vào `DECISION_LOG.md`.
