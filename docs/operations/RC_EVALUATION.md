# Mẫu đánh giá Release Candidate (RC) cho Pilot

> **Trạng thái mẫu:** Biểu mẫu đánh giá trước khi trình Owner xem xét duyệt pilot RC. Mọi ô kết quả mặc định là `UNVERIFIED` cho tới khi có bằng chứng chạy thật trên đúng SHA của RC.

---

## 1. Mục đích và phạm vi

- **Mục đích:** Chuẩn hoá bảng tổng hợp bằng chứng kỹ thuật và vận hành cho một **Release Candidate (RC) pilot** của AI Dev Team Control Center trước khi Owner thực hiện bước duyệt release.
- **Phạm vi:** Chỉ áp dụng cho **pilot RC của Control Center**. **Không** áp dụng cho các sản phẩm khác (HULA, TDCX hoặc repo sản phẩm bên ngoài).
- **Nguyên tắc đối chiếu:**
  - Mọi lệnh kiểm tra dưới đây trích theo `CLAUDE.md` §11; không tự đặt lệnh hoặc flag ngoài tài liệu.
  - Không điền sẵn kết quả đạt; hạng mục chưa chạy hoặc chưa có bằng chứng giữ nguyên `UNVERIFIED`.
  - Tài liệu `docs/operations/KNOWN_ISSUES.md` và `docs/operations/LESSONS_LEARNED.md` hiện chưa có trong nhánh làm việc này (`SOURCE_MISSING`); khi hai tài liệu đó được hợp nhất vào nhánh chính, cần đối chiếu bổ sung trước khi chốt đánh giá.

---

## 2. Bảng tiêu chí đánh giá RC

| # | Tiêu chí | Nguồn bằng chứng (lệnh / tài liệu) | Kết quả |
|---|---|---|---|
| 1 | **CI xanh trên đúng SHA** | - Hồ sơ release từ trạng thái CI/PR trên đúng SHA (`CLAUDE.md` §11): `pnpm release:dossier --repo residoken-wq/aidevteam --version X.Y.Z --sha <40hex> --prev-sha <40hex> --out <dir> [--json]`<br>- Bằng chứng ruleset/branch protection (`CLAUDE.md` §11): `pnpm ruleset:evidence --repo residoken-wq/aidevteam --branch main [--json]`<br>- Kiểm tra tĩnh/unit/bảo mật cục bộ (`CLAUDE.md` §11): `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm audit --audit-level high`, `gitleaks git --no-banner --redact --log-opts="HEAD" .` | `UNVERIFIED` |
| 2 | **E2E** | - Job `e2e` trên CI hoặc chạy cục bộ trên môi trường PostgreSQL + Playwright (`CLAUDE.md` §11): `PGHOST=… PGPORT=… PGUSER=… NODE_PATH="$(npm root -g)" bash tests/e2e/run-local.sh` | `UNVERIFIED` |
| 3 | **Smoke staging** | - Chạy smoke check đối với staging của Control Center (`CLAUDE.md` §11): `bash deploy/smoke.sh --api-url http://127.0.0.1:3001 --web-url http://192.168.250.40:3301 [--public-url https://...]`<br>- Kiểm tra script smoke (`CLAUDE.md` §11): `bash tests/deploy/test_smoke.sh` | `UNVERIFIED` |
| 4 | **Known issues mức Cao còn mở** | - `docs/operations/KNOWN_ISSUES.md` (`SOURCE_MISSING` tại thời điểm lập mẫu)<br>- Đối chiếu kinh nghiệm release trước: `docs/operations/LESSONS_LEARNED.md` (`SOURCE_MISSING` tại thời điểm lập mẫu)<br>- Tổng hợp báo cáo sau release gần nhất (`CLAUDE.md` §11): `pnpm release:report --repo residoken-wq/aidevteam --manifest-pr <N> --manifest <path> --deploy-log <file> --smoke-log <file> --approver-ids <ids> --out <dir> [--json]` | `UNVERIFIED` |
| 5 | **Kết quả go/no-go evaluator** | - Quy tắc đánh giá đọc-only `evaluateGoNoGo` (`requiresHuman: true`): [`docs/operations/GO_NO_GO.md`](GO_NO_GO.md)<br>- Kiểm tra manifest đã đăng ký và tính hợp lệ approval (`CLAUDE.md` §11):<br>  - `DATABASE_URL=… pnpm --filter @aidevteam/db admin release manifest show <org_slug> <project_slug> <digest>`<br>  - `DATABASE_URL=… pnpm --filter @aidevteam/db admin release eligibility <org_slug> <project_slug> <uat\|production> <manifest_digest> <target_sha> <pipeline_run_id>`<br>  - Gate lúc deploy (`CLAUDE.md` §11): `DATABASE_URL=… pnpm --filter @aidevteam/db admin release gate <org_slug> <project_slug> <manifest_digest> <target_sha> <pipeline_run_id> <api_image> <web_image>` | `UNVERIFIED` |
| 6 | **Rollback plan đã thử** | - Trường `rollback_plan` trong `manifest.json` từ `pnpm release:dossier` (`docs/operations/GO_NO_GO.md` §3)<br>- Test script deploy & release (`CLAUDE.md` §11): `bash tests/deploy/test_deploy.sh` và `bash tests/deploy/test_release.sh`<br>- Diễn tập backup/restore trên DB rỗng (`CLAUDE.md` §11):<br>  - `PGHOST=… PGUSER=… PGDATABASE=… BACKUP_DIR=… deploy/backup.sh`<br>  - `PGHOST=… PGUSER=… deploy/restore.sh --file <…dump> --target-db <db_rỗng> --yes`<br>  - `PGHOST=… PGPORT=… PGUSER=… bash tests/backup/test_backup_restore.sh` | `UNVERIFIED` |
| 7 | **Monitoring sẵn sàng** | - Checklist giám sát sau release (`T+0`, `T+1h`, `T+24h`, `T+7 ngày`, gồm các mục `CHƯA CÓ CÔNG CỤ`): [`docs/operations/POST_RELEASE_MONITORING.md`](POST_RELEASE_MONITORING.md)<br>- Công cụ thu thập bằng chứng & lập nháp postmortem khi có sự cố (`CLAUDE.md` §11):<br>  - `sudo /opt/aidevteam/collect-evidence.sh [--out <dir>] [--health-url <url>]` (`bash tests/deploy/test_collect_evidence.sh`)<br>  - `pnpm release:postmortem --evidence <dir> --incident <INC-YYYYMMDD-NNN\|none> --version X.Y.Z --out <file>` | `UNVERIFIED` |

---

## 3. Ai quyết định

- **Người có thẩm quyền quyết định:** Chỉ **Owner** quyết định đi tiếp (`GO`) hoặc dừng (`NO_GO`) và thực hiện duyệt release theo chính sách hiện hành.
- **Ranh giới trách nhiệm:** Tài liệu này chỉ tổng hợp bằng chứng để Owner đối chiếu và **không phải là approval**. **Claude và các agent (`agy`) không ký, không tự duyệt và không thay thế quyết định của Owner.**

---

## 4. Owner cần kiểm tra

- [ ] Xác nhận đúng `target_sha` và digest của manifest pilot RC khớp giữa hồ sơ release (`pnpm release:dossier`), CI và bản ghi đã đăng ký.
- [ ] Rà soát các mục còn ở trạng thái `UNVERIFIED` hoặc `SOURCE_MISSING` (đặc biệt là `KNOWN_ISSUES.md`, `LESSONS_LEARNED.md` và các mục `CHƯA CÓ CÔNG CỤ` trong `POST_RELEASE_MONITORING.md`) trước khi đưa ra quyết định.
- [ ] Xác nhận bằng chứng `e2e`, smoke staging, diễn tập rollback/restore và kết quả từ `evaluateGoNoGo` (`GO` / `NO_GO`) đủ điều kiện để tiếp tục bước duyệt `/approve-uat <digest>` hoặc `/approve-production <digest>`.
