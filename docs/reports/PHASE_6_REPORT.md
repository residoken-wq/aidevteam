# PHASE 6 REPORT: Release train, hotfix và human approval (chốt 06/12/2026)

> Người soạn: Claude (AI). Số liệu lấy từ `pnpm progress`, `docs/backlog/issues-import.json` và lịch sử merge trên `main`.
> Báo cáo này **không** thay cho chữ ký của Owner. Mọi trạng thái `ENFORCEMENT_VERIFIED` chỉ có hiệu lực khi Owner ký `POLICY_TEST_EVIDENCE.md`.

## 1. Tóm tắt điều hành

| Mục | Giá trị |
|---|---|
| Phase 6 | **11/11 task tính điểm đã MERGED.** P6-07 `NOT AVAILABLE ON PLAN` (O-01), không tính |
| Acceptance chưa đủ | **P6-12 chờ Owner ký** §5 của `docs/reports/POLICY_TEST_EVIDENCE.md` |
| Toàn backlog | Phase xong **7/11**, task xong **78/111** (70%) |
| Release 0.1 | 31/31. Production đang chạy **Release 0.3** (05/12), schema 0032 |
| Policy có hiệu lực | **1.0.2** (D-2026-12-05-07). Bản nháp 1.0.3 đã merge vào `proposals/` (#129), chưa kích hoạt |
| Xác minh comment tự động | Có code (P6-05), **đang tắt** trên production (`RELEASE_APPROVAL_VERIFY_ENABLED=false`) |
| Còn lại | **4 phase (7–10), 33 task** |

Phase 6 thay quy trình duyệt "đối chiếu bằng mắt" của Release 0.1–0.3 bằng chuỗi kiểm tra có test:
- manifest JSON bất biến có digest chuẩn hoá;
- biên nhận approval xác minh từ comment PR;
- kiểm tra hiệu lực approval (TTL, SHA, digest, run);
- release train 1 lô/ngày;
- luồng hotfix SEV1/SEV2 riêng;
- gate lúc deploy trong `release.sh`.

Các phần này **mới chạy trên môi trường test**. Production vẫn dùng `--manual-approval` cho tới khi policy 1.0.3 có hiệu lực và email thông báo chạy được.

## 2. Task và PR

| Task | Nội dung | PR | Ghi chú |
|---|---|---|---|
| P6-01 | Nạp policy theo phiên bản, fail closed | #107, #120 (1.0.2) | Evaluator chỉ nhận phiên bản đang hiệu lực |
| P6-02 | Manifest JSON v1, digest chuẩn hoá | #110, #111 | Image bắt buộc `@sha256`; bảng `release_manifests` bất biến |
| P6-03 | Release train hằng ngày | #117 (giờ train), #126 | Migration 0033; tối đa 1 train/ngày/project; giờ 14:00 |
| P6-04 | Luồng hotfix SEV1/SEV2 | #130 | Migration 0034; `hotfix_events` append-only; chỉ đi tiến |
| P6-05 | Xác minh comment `/approve-*` → biên nhận | #113 | Migration 0032; dedupe theo `source_comment_id`; tắt trên production |
| P6-06 | Approval Center chỉ đọc | #23, #119 (OPS-05), #138 | #138 thêm hàng đợi train, hotfix, hạn hiệu lực (O-07) |
| P6-07 | Protected environment | — | `NOT AVAILABLE ON PLAN` (O-01) |
| P6-08 | Gate lúc deploy gắn SHA + digest + run | #131 | Bước `[2b]` trong `release.sh`; thiếu khoá thì phải `--manual-approval` |
| P6-09 | Hiệu lực và hết hạn approval | #123 | TTL 120 phút theo policy, không hard-code |
| P6-10 | Thông báo email (chỉ báo tin) | #132 | Migration 0035 outbox; verify không chạy nếu tắt email (O-08) |
| P6-11 | Bằng chứng sau deploy, postmortem | #135 | `collect-evidence.sh`, `release:postmortem`, `POST_DEPLOY_RUNBOOK.md` |
| P6-12 | Test 8 gate policy (§6.3) | #136 | `POLICY_TEST_EVIDENCE.md`; **chờ Owner ký** |

**Việc vận hành đi kèm (không có Task ID trong Master Plan):**
- OPS-03: hồ sơ release, #115, #122;
- OPS-04: `release.sh`, #116;
- OPS-06: service `notifier`, #134;
- Release 0.2: #105, #109;
- Release 0.3: #121, #124, #125.

## 3. Evidence

| Hạng mục | Kết quả | Nguồn |
|---|---|---|
| 8 gate §6.3 | G4, G5, G6: test âm pass trên `local-integration`. G1, G2, G3, G7, G8: `IMPLEMENTATION_PENDING` | `docs/reports/POLICY_TEST_EVIDENCE.md` |
| Mutation P6-12 | 3/3 bị test bắt | như trên, §2 |
| Mutation khi QA (Claude chạy lại) | P6-08, P6-11, P6-06b: mọi mutation được kiểm đều bị test bắt | mô tả PR #131, #135, #138 |
| Release 0.3 | Deploy OK 05/12 10:36Z; approval production và UAT ghi trên PR #121 | `docs/releases/0.3/APPROVAL_RECORD.md` |
| CI `main` | Mọi PR Phase 6 merge khi đủ check `pass` | lịch sử PR |

**Chưa có bằng chứng (`UNVERIFIED`):**
- `release.sh` gate mode và evidence (P6-11) chưa chạy trên VPS thật;
- `docker compose config` với service `notifier` (OPS-06);
- gửi email thật (SMTP chưa cấu hình).

## 4. Còn mở, mang sang phase sau

| Mục | Trạng thái | Ai làm |
|---|---|---|
| Ký §5 `POLICY_TEST_EVIDENCE.md` (P6-12) | Chưa ký | Owner |
| Khoảng trống G2: policy bắt buộc `claude-review` nhưng `ruleset-evidence.mjs` không kiểm | Cần Owner quyết định: bắt buộc thật hay sửa policy | Owner |
| Khoảng trống G7: gate chạy lại cùng biên nhận vẫn pass | Đề xuất task đánh dấu biên nhận đã dùng (cần migration) | Owner quyết định thiết kế |
| Khoảng trống G8: `allowlist remove` không làm gate từ chối biên nhận cũ | Đề xuất task nhỏ, không migration | Owner duyệt mở task |
| Kích hoạt policy 1.0.3 + evaluator hỗ trợ 1.0.3 | Bản nháp đã merge (#129) | Owner duyệt, Claude làm PR kích hoạt |
| Cấu hình SMTP, gửi thử email | Chưa làm | Owner |
| Bật `RELEASE_APPROVAL_VERIFY_ENABLED` | Chỉ sau 1.0.3 + email chạy được + Owner quyết định | Owner |
| G-04: ruleset `main` | `DEFINED – NOT ENFORCED` (mang từ Phase 5) | Owner |
| R-33: backup ngoài VPS | Code có, chưa cài (mang từ Phase 5) | Owner |
| Thêm `test_collect_evidence.sh` vào CI | Chờ Owner đồng ý (sửa `.github/**`) | Owner |

**Release kế tiếp (lần đầu sau Phase 6), operator cần làm:**
- dùng `release.sh --manual-approval`, vì chưa có biên nhận trên production;
- chạy migration 0033–0035;
- copy `deploy/compose.yaml` và `deploy/collect-evidence.sh` lên `/opt/aidevteam/`;
- nếu rollback về image cũ: `docker compose stop notifier`;
- hồ sơ dùng digest JSON (D-2026-12-06-02).

## 5. Phần còn lại của backlog

| Phase | Nội dung | Task còn | Ghi chú |
|---|---|---|---|
| 7 | Dashboard vận hành, độ tin cậy | 8 | P7-01 (agent monitor) đang làm |
| 8 | Hỗ trợ người dùng cuối, CSKH | 11 | Có pilot HULA ERP (P8-11) |
| 9 | Tài liệu, đào tạo tự động | 7 | Cần xác minh điều khoản Codex, FFmpeg, TTS |
| 10 | Hardening, UAT, release | 7 | P10-06 `NOT AVAILABLE ON PLAN` (không tính) |

## 6. PR rủi ro thấp trong Phase 6 (SELF_MERGE_POLICY)

PR chỉ sửa backlog (`docs/backlog/**`), có mục "Tự merge: đủ điều kiện": #108, #112, #114, #128, #133, #137, #139. PR chứa báo cáo này cũng thuộc nhóm đó (`docs/reports/**`).

## Owner cần kiểm tra

- [ ] Ký §5 `POLICY_TEST_EVIDENCE.md`, hoặc ghi rõ gate nào chưa chấp nhận.
- [ ] Quyết định G2 (`claude-review` bắt buộc hay không), G7 (thiết kế đánh dấu biên nhận đã dùng), G8 (mở task vá).
- [ ] Duyệt lộ trình kích hoạt policy 1.0.3 → cấu hình SMTP → quyết định bật xác minh tự động.
- [ ] Việc vận hành mang từ Phase 5: G-04, R-33.
- [ ] Đọc mục "Release kế tiếp" ở §4 trước khi lên lịch release 0.4.
