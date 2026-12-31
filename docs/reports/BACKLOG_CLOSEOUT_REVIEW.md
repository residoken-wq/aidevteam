# Rà soát đóng task backlog (BKL-CLOSE)

> Ngày 31/12/2026 · Đối chiếu trên `main` tại `b1fc097`. Trạng thái: **`ĐỀ XUẤT — CHỜ OWNER QUYẾT ĐỊNH`**. Tài liệu này không đổi trạng thái nào trong `docs/backlog/issues-import.json`.
> Cách làm: đọc code, migration, test, hồ sơ release, `DECISION_LOG.md`, `KNOWN_ISSUES.md`. **Không chạy lại test**; tên test chỉ cho biết test có tồn tại. Không truy cập production.
> Cột "Bản" là release đầu tiên chứa merge commit, tính theo `target_sha` trong `docs/releases/*/manifest.json`. `0.4` nghĩa là "0.4 hoặc sớm hơn".

## Tóm tắt

| Đề xuất | Số task | Task |
|---|---|---|
| ĐỀ XUẤT ĐÓNG | 6 | P8-05, P9-02, P9-03, P9-06, P10-02, P10-05 |
| CÒN VIỆC CODE | 5 | P8-03, P8-04, P8-09, P8-10, P9-05 |
| CHỜ OWNER | 7 | P8-06, P8-11, P10-01, P10-04, P10-07, P10-08, MO-16 |
| CẦN CHẠY THẬT | 2 | P9-01, P9-07 |

Ba phát hiện cần chú ý, đều chưa có trong ghi chú backlog:

1. **Không có đường nào để đóng ticket CSKH.** Ngoài test và một câu cập nhật `closed_at` trong migration 0045, repo không có lệnh `UPDATE support_tickets`. Ticket luôn ở `open`. Job xoá chỉ xoá ticket `closed` (`packages/db/src/support-retention.ts:99`), nên thời hạn lưu 90 ngày (D-2026-12-12-04) sẽ không bao giờ áp dụng cho ticket và hội thoại gắn với ticket. Hiện chưa gây hậu quả vì gateway CSKH đang tắt; **phải sửa trước khi bật gateway**.
2. **Huỷ run `remote_coding` không dừng được lệnh test đang chạy.** Worker có phát tín hiệu huỷ (`apps/api/src/runs/worker-process.ts:139-145,171`) nhưng `CodingRunner` không dùng (`apps/api/src/runs/coding-runner.ts` không có `signal`). Container test chỉ bị kill khi hết giờ (`packages/worker-runtime/src/test-sandbox.ts:349`).
3. **Bản nháp tài liệu có thể mang version/SHA sai.** Không tìm thấy manifest thì hệ thống lấy 100 PR đã merge gần nhất và vẫn ghi version/SHA người dùng nhập; có `manifestDigest` thì cũng không so version/SHA với manifest (`apps/api/src/docs/docs-draft.service.ts:755-825`). Tính năng đang tắt.

**Cờ đang tắt trên production** (`docs/releases/0.16.1/POST_RELEASE_REPORT.md` §3: chỉ bật `CLAUDE_MANAGER_ENABLED`, `WORKER_API_ENABLED`, `WORKER_API_CODING_ENABLED`): gateway CSKH, job xoá dữ liệu CSKH, connector bằng chứng, bản nháp tài liệu, `sdk_agent`, Gemini, webhook GitHub. Mọi chức năng phía sau các cờ này **mới được kiểm bằng test/mock, chưa chạy thật**.

## 1. Bảng tổng hợp

### 1.1. Task `IN_PROGRESS`

| Task | Acceptance | Bằng chứng | Bản | Còn thiếu | Đề xuất |
|---|---|---|---|---|---|
| **P8-03** KB/RAG | Trích dẫn tài liệu đã duyệt; không truy xuất chéo tenant | Tra cứu lọc org/product/`approved`/phiên bản: `apps/api/src/support/kb/kb-retrieval.service.ts:37-108`; API `support-kb.controller.ts:374`; UI `/support/[slug]/kb`. Test `support-kb.test.ts` ("blocks cross-tenant and cross-product retrieval…", "never returns draft or archived docs, cites content_sha256…") | 0.4 | Acceptance đạt cho phần **tra cứu**. KB chưa phục vụ trả lời: widget luôn trả một câu cố định (`support-embed.service.ts:505`); P8-03B (Claude soạn gợi ý, D-2026-12-21-09) chưa có code | **CÒN VIỆC CODE** |
| **P8-04** Tiếp nhận bug | Consent/retention; mặc định không có secret/PII trong ticket | Consent + che dữ liệu: `support-tickets.service.ts:217-400`; API `support-embed.controller.ts:132`. Test `support-tickets.test.ts` ("enforces explicit evidence consent…", "redacts tokens, emails, VN phones, and CCCDs…"); ẩn danh bị chặn theo D-2026-12-20-09 | 0.4; job xoá 0.6 | **Retention không hiệu lực** (phát hiện 1). File/ảnh đính kèm chưa làm; job xoá và gateway chưa từng bật | **CÒN VIỆC CODE** |
| **P8-05** Triage | Xử lý độ tin cậy, trường hợp không chắc và escalation | `packages/contracts/src/support-triage.ts:517`, nối vào API qua `support-tickets.service.ts:639,712` và UI ticket. Test `support-triage.test.ts`, `support-tickets.test.ts` ("serves read-only suggestion bundle…"). Chính sách duyệt ở D-2026-12-20-13, ngưỡng giữ theo D-2026-12-12-08 | 0.4 (luật), 0.5 (API) | Không thiếu so với acceptance; dùng luật, LLM là tuỳ chọn. Chưa phân loại ticket thật nào. Câu hỏi Q1/Q2 trong ghi chú backlog đã cũ | **ĐỀ XUẤT ĐÓNG** |
| **P8-06** Sentry/PostHog | Replay riêng tư, masking, kiểm license | `support-evidence.controller.ts:43-94`, `sentry-client.ts`; PostHog chỉ lưu link (D-2026-12-28-06). Test `support-evidence.test.ts`, `sentry-client.test.ts`, E2E `support-evidence.e2e.cjs` | 0.15.0 (Sentry), 0.16.0 (PostHog) | **Chỉ test bằng HTTP giả**; cờ tắt theo D-2026-12-28-05; điều khoản/license chưa xác nhận | **CHỜ OWNER** |
| **P8-09** SEV, SLA | SEV1/2 theo duyệt hotfix, không tự deploy | Người chốt SEV: `support-tickets.service.ts:942`; `hotfix_eligible` dòng 104. Hotfix cần approval riêng: `packages/db/src/admin.ts:2641`. Test `support-tickets.test.ts` ("records a human severity decision…"), `hotfixes.test.ts` ca 2 | 0.6; hotfix 0.4 | Phần "không tự deploy" đạt. Ticket không gắn với hotfix (mở tay bằng CLI); SLA chỉ hiển thị con số, không tính hạn hay quá hạn. Không thấy hồ sơ sau release nào ghi hotfix thật | **CÒN VIỆC CODE** |
| **P8-10** Phản hồi & đóng | Không báo "đã sửa" khi chưa deploy và xác minh | Gửi sau khi người duyệt: `support-tickets.service.ts:833`; API `support-tickets.controller.ts:102`. Test `support-tickets.test.ts` ("publishes approved status feedback…", "…never fixed…") | 0.9.2 | An toàn theo chiều chặn: code cố ý **không bao giờ** báo "fixed" (dòng 186-206). Vì vậy chưa có luồng báo đã sửa thật, và **không có thao tác đóng ticket** dù tên task có "closure" | **CÒN VIỆC CODE** |
| **P8-11** Pilot hành trình bug | Báo lỗi→triage→task→QA→release đã duyệt→đóng | Chỉ có mô phỏng: `support-journey.ts:159`, `support-journey.test.ts`. Pilot đổi từ HULA sang tdcx (D-2026-12-21-10) | 0.5 | Chưa có pilot thật. Thiếu origin staging tdcx (D-2026-12-21-15) và luồng đóng ticket (P8-10) | **CHỜ OWNER** |
| **P9-01** Adapter tài liệu | Chế độ chạy được duyệt; không cho dữ liệu không tin cậy chạm production | Claude API thay Codex (D-2026-12-29-07). `docs-draft.service.ts:200`, UI `/projects/[slug]/docs-drafts`. Test `docs-drafts.test.ts`, `abuse-docs-drafts.test.ts`, E2E `docs-drafts.e2e.cjs` | 0.16.0 | **Chưa gọi Claude API thật lần nào**, cờ tắt. Nên sửa phát hiện 3 trước khi chạy | **CẦN CHẠY THẬT** |
| **P9-02** Mẫu tài liệu | Tham chiếu đúng version/SHA đã deploy | `scripts/release-notes.mjs` lấy version, SHA, digest từ `manifest.json`; `docs/templates/`. Test `release-notes.test.mjs`. Đã dùng cho 0.9, 0.9.1, 0.9.2, 0.10 | 0.4; mẫu FAQ 0.15.0 | Bộ mẫu đạt. Từ 0.11 không có `RELEASE_NOTES.md`, chưa có `RELEASE_FAQ.md` nào; `USER_GUIDE.md` còn `DRAFT` | **ĐỀ XUẤT ĐÓNG** |
| **P9-03** Chụp màn hình | Che dữ liệu nhạy cảm; dataset demo ổn định | `scripts/doc-capture/run-capture.mjs`, plan `seed_demo_v1.json`. Đã chạy thật trên máy điều phối 28/12: 33/33 bước (`P9-07_PILOT_DOC_VIDEO.md` §2). Test `run-capture.test.mjs`, `doc-capture-plan.test.ts` | 0.15.0 | Runner chỉ kiểm có ít nhất một vùng che, nên **người vẫn phải xem ảnh**. Video ghép từ ảnh tĩnh, không quay thao tác. Ảnh nằm ngoài repo, lần rà này không xem được | **ĐỀ XUẤT ĐÓNG** |
| **P9-05** Duyệt & xuất bản tài liệu | Bắt buộc review; bản đã duyệt bất biến, có phiên bản | Luật đủ ở `doc-artifact.ts:389` nhưng **chỉ có test gọi** (`doc-artifact.test.ts`). Phần chạy được là `DRAFT→REVIEWED→PUBLISHED` (`docs-draft.service.ts:506-531`) | 0.5, 0.9.2, 0.16.0 | Bản đã xuất bản không có digest, không gắn review với nội dung, không kiểm bản đã deploy; chưa lưu GitHub Release (D-2026-12-20-14) | **CÒN VIỆC CODE** |
| **P9-06** Phản hồi CSKH → KB | Sửa có người chọn lọc; chặn hướng dẫn bịa | `support-kb-proposals.service.ts:260` (bốn mắt, chặn đề xuất cũ), UI `/support/[slug]/kb/proposals`. Test `support-kb-proposals.test.ts` | 0.9.2 | Đạt: hệ thống không tự sinh nội dung KB, chỉ cảnh báo lệnh/URL và chặn chuỗi giống secret. Duyệt đề xuất **không** tạo bản KB mới, `org_admin` phải tự soạn. Chưa có đề xuất từ ticket thật | **ĐỀ XUẤT ĐÓNG** |
| **P9-07** Pilot tài liệu | Người dùng làm theo được; mọi ảnh khớp bản release | Video 7 cảnh, 25 giây đã dựng thật (`P9-07_PILOT_DOC_VIDEO.md`) | 0.15.0 | Chưa có người dùng thử; Owner chưa duyệt nội dung (`UNVERIFIED`); plan ghi `release_version: "0.1.0"`, nên **chưa chứng minh được ảnh khớp release** | **CẦN CHẠY THẬT** |
| **P10-01** Pentest | Sửa Critical/High trước go-live | 8 file test `abuse-*.test.ts` và `llm-proxy-abuse.test.ts`; `ABUSE_TEST_REPORT.md` không ghi Critical/High | 0.4–0.16.1 | Phần B thủ công (`PENTEST_PLAN.md`) còn `DRAFT`, **chưa chạy ca nào** | **CHỜ OWNER** |
| **P10-02** Cách ly tenant | Không rò dữ liệu; phủ hết phạm vi project | `isolation-regression.test.ts:912,943,955` buộc mọi operation và mọi bảng có `org_id` phải có ca kiểm hoặc miễn trừ; `multi-org-regression*.test.ts`, `tenant-isolation.test.ts`. CI chặn nếu thiếu | 0.4–0.16.1 | Đạt ở mức test CI với 2 org giả. `ISOLATION_REPORT.md` cũ (127 operation, `openapi.json` nay có 187). Cách ly runner trên VPS là việc khác (KI-012), vẫn `UNVERIFIED` | **ĐỀ XUẤT ĐÓNG** |
| **P10-04** UAT | Owner chấp nhận mọi use case lõi và bằng chứng policy | Owner ký `/approve-uat` nhiều bản, gồm 0.5, 0.9.2, 0.14.0–0.16.1; 0.5 ghi đủ 7/7 mục | — | Kết quả từng ca 0.15.0, 0.16.0, 0.16.1 `UNVERIFIED`; 33 ca của 0.9 chưa chạy (KI-024); gate tự động còn tắt (KI-007); phụ thuộc P10-01 | **CHỜ OWNER** |
| **P10-05** Hồ sơ release | Gắn SHA + digest + run; ghi rõ ngoại lệ | Đã dùng thật qua nhiều bản, mới nhất `docs/releases/0.16.1/`; ngoại lệ ở `0.1/EXCEPTION_RELEASE_0.1.md`; `scripts/release-dossier.mjs`. Test `release-dossier.test.mjs` | 0.5–0.16.1 | Acceptance đạt. `evaluateGoNoGo` (`release-go-no-go.ts:215`) **chưa được công cụ nào gọi**; không thấy bằng chứng rollback thật | **ĐỀ XUẤT ĐÓNG** |
| **P10-07** Đánh giá RC | Chỉ release khi đủ ngày/giờ/approval | `RC_EVALUATION_0.14.0.md` (nhiều tiêu chí `UNVERIFIED`); từng bản có `/approve-production` trên PR hồ sơ | 0.5; báo cáo 0.16.0 | Kết luận còn `CHỜ OWNER` | **CHỜ OWNER** |
| **P10-08** Sau release | Theo dõi health, sự cố, vấn đề còn mở | `POST_RELEASE_REPORT.md` tới 0.16.1, `KNOWN_ISSUES.md`, `LESSONS_LEARNED.md` | — | Báo cáo và approval record còn `DRAFT` (KI-023); không thấy bằng chứng đã làm bước kiểm T+24h, T+7 ngày | **CHỜ OWNER** |
| **MO-16** Runtime assisted | Chỉ assisted; không tự động hoá subscription | `runs.controller.ts:92,376,391`; UI `runs/[id]/assisted-panel.tsx`. Test `assisted-runs.test.ts`, `abuse-assisted-runs.test.ts`, `assisted-runs-readers.test.ts`, E2E `assisted-runs.e2e.cjs` | 0.16.0, sửa thêm 0.16.1 | Phần assisted đã đủ code. Lượt chạy thật trên production `UNVERIFIED`. Chế độ `api` (MO-16D/E) chờ GEM-0 và điều khoản | **CHỜ OWNER** |

Ngoài danh sách được giao, **P9-04** cũng đang `IN_PROGRESS`: còn chờ Owner chọn TTS.

### 1.2. Task `MERGED`/`DONE` còn trường `remaining`

| Task | `remaining` hiện ghi | Còn đúng? | Đề xuất |
|---|---|---|---|
| P1-03 | Sinh SDK client | **Còn đúng.** Chỉ có sinh/kiểm OpenAPI (`package.json:18-19`). Acceptance (kiểm schema, định dạng lỗi) đã có test `openapi-routes.test.ts`, `openapi.test.ts` | CHỜ OWNER: bỏ phần SDK hay làm |
| P1-07 | Rotation hooks | **Đã cũ.** Thay key qua UI ghi `provider.secret_rotated` (`provider-secrets.ts:259`), có thông báo email, CLI `provider secret rewrap` (0.13, test `provider-account-secrets.test.ts`). Email đang tắt; đổi KEK thật `UNVERIFIED` | ĐỀ XUẤT ĐÓNG |
| P1-08 | Chống sửa audit | **Còn đúng**, người khác đang làm thiết kế | Không đánh giá thêm |
| P1-09 | SAST; required checks chưa bật | **Đã cũ.** Không dùng CodeQL (D-2026-12-05-02); ruleset bắt buộc `ci` + `e2e` bật từ 21/12 (KI-001); SCA và gitleaks có trong `ci.yml:74,141`. Ruleset `main-owner-only` cho admin vượt qua (D-2026-12-31-03) | ĐỀ XUẤT ĐÓNG |
| P2-04 | Policy preview | **Còn đúng**, người khác đang làm | Không đánh giá thêm |
| P2-05 | Capabilities/versions tách khỏi credential | **Cũ một nửa.** `capabilities` đã có (migration 0016, `agents.controller.ts:104`) và tách khỏi provider account. **Chưa có phiên bản agent** | CÒN VIỆC CODE |
| P3-07 | Đính kèm | **Còn đúng.** Không có code đính kèm nào | CHỜ OWNER, rồi code |
| P4-01 | Interface đầy đủ | **Cũ phần lớn.** Có `ProviderAdapter` kèm license (`provider-adapter.ts:3-14`), registry từ chối provider lạ (`coding-adapter-resolver.ts`), adapter Claude và Gemini. Thiếu metadata capabilities/auth trong interface | CÒN VIỆC CODE (nhỏ) |
| P4-03 | Ánh xạ chưa xác minh | **Đã cũ.** Test `runs.test.ts` AC-1, AC-2, AC-3 phủ thành công, lỗi, timeout, huỷ. Runner mặc định chỉ trả `SUCCESS`; ca lỗi do test bơm vào | ĐỀ XUẤT ĐÓNG |
| P4-07 | Stream, artifacts, kill process | **Cũ một phần.** Stream có (`run-agent.controller.ts:143`) nhưng chỉ cho `sdk_agent` (`run-agent.service.ts:45`), cờ đang tắt. Patch xem được trên trang run. Kill container khi huỷ chỉ có ở `sdk_agent`, thiếu ở `remote_coding` (phát hiện 2) | CÒN VIỆC CODE |
| P4-11 | Chờ Google trả lời rồi test agy thật | **Cũ một phần.** Google trả lời 30/12 nhưng nói rõ không phải văn bản cấp phép (`AGY_TERMS_INQUIRY.md`). Test vẫn chỉ dùng mock | CHỜ OWNER |
| P5-01 | Checklist mục 3–5 | **Mục 3, 4 còn đúng** (webhook tắt). **Mục 5 cũ:** CI đã quét gitleaks toàn lịch sử, chưa ghi vào checklist | CẦN CHẠY THẬT |

P1-11 (tracing) cũng đang được làm ở OBS-1.

## 2. Việc code có thể làm, xếp theo giá trị

| # | Việc | Phạm vi | Migration | Vướng Owner? |
|---|---|---|---|---|
| 1 | **Đổi trạng thái và đóng ticket** (P8-04, P8-10) | API + UI `open→triaged→closed`, mở lại, bắt buộc lý do, audit, chống ghi đè đồng thời; test nối với job xoá 90 ngày; sửa `STATE_MACHINES.md` §5 cho khớp code | Không (đã có `status`, `closed_at`) | Không vướng để code; cần duyệt quyền (đề xuất `org_admin` + `maintainer`, như chốt SEV). PR chạm máy trạng thái nên Owner merge |
| 2 | **Huỷ run `remote_coding` dừng ngay** (P4-07) | Truyền tín hiệu huỷ vào `CodingRunner` và `test-sandbox`, kill container, không chạy tiếp bước sau; test huỷ giữa lúc test | Không | Không. PR chạm `worker-runtime` nên Owner merge. Nên xong trước Gate G2 vì T10 có ca huỷ giữa chừng |
| 3 | **Khoá bản nháp tài liệu vào manifest** (P9-01, P9-02) | Từ chối khi không có manifest đã đăng ký, hoặc version/SHA/digest không khớp; test âm | Không (muốn lưu digest thì thêm 1 cột) | Không |
| 4 | **Báo "đã sửa" có bằng chứng** (P8-10, P8-11) | Người xác minh ghi kết quả sau deploy, nối `support_product_releases` vào `draftStatusFeedback`; chỉ khi đủ mới cho gửi "fixed". Làm sau mục 1 | **Có** (bảng xác minh) | Cần chốt ai được xác minh |
| 5 | **Lưu và duyệt tài liệu theo digest** (P9-05) | Lưu manifest tài liệu bất biến + review, nối `evaluateDocPublishReadiness`, chặn xuất bản khi chưa deploy. Tải lên GitHub Release tách PR riêng | **Có** | **Có:** D-2026-12-20-14 cấm tự duyệt (trừ ngoại lệ), D-2026-12-29-09 không bắt buộc bốn mắt |
| 6 | **Hạn SLA và liên kết ticket ↔ hotfix** (P8-09) | (a) tính hạn, đánh dấu quá hạn; (b) gắn ticket với `incident_id`, không tự mở hotfix | (a) Không, nếu tính từ dữ liệu có sẵn; (b) **Có** | Không cho (a); (b) cần duyệt quyền |
| 7 | **Claude soạn gợi ý trả lời từ KB** (P8-03B) | Chỉ gửi câu hỏi đã che và đoạn KB đã duyệt; bắt buộc trích dẫn, không có nguồn thì không trả lời; CSKH duyệt; cờ tắt | **Có** (thêm loại chi phí trong `provider_usage`) | Code được ngay (D-2026-12-21-09); **bật** cần ngân sách |
| 8 | **Gắn version/SHA vào ảnh chụp** (P9-07) | Truyền version + SHA lúc chụp, ghi vào manifest ảnh/video, từ chối khi lệch | Không | Không |
| 9 | **Đưa `evaluateGoNoGo` vào `release:dossier`** (P10-05, P10-07) | In kết quả và lý do trong hồ sơ, vẫn do người quyết | Không | Không. PR thuộc nhóm release nên Owner merge |
| 10 | **Tiến trình cho `remote_coding`** (P4-07) | Ghi các mốc chính vào `run_events` (đã che), dùng lại stream | **Có** nếu cần loại sự kiện mới (`run_events` có CHECK theo `kind`, migration 0058) | Không |
| 11 | **Phiên bản cấu hình agent** (P2-05) và **metadata adapter** (P4-01) | Lịch sử bất biến của model, capabilities; run ghi phiên bản đã dùng; bổ sung metadata interface | **Có** (P2-05); không (P4-01) | Không |
| 12 | **Đính kèm task** (P3-07) và **SDK client** (P1-03) | Đính kèm: loại file, dung lượng, lọc nội dung, tải về an toàn. SDK: sinh từ OpenAPI | **Có** (đính kèm); không (SDK) | **Có:** nơi lưu, loại file, thời hạn; SDK cần dependency mới |

## 3. Việc chờ Owner

| Task | Hành động hoặc quyết định cần có |
|---|---|
| P8-06 | Xác nhận điều khoản/license Sentry, PostHog và chọn product pilot; **hoặc** ghi quyết định thu hẹp task về "đã có code, tắt mặc định" rồi đóng |
| P8-11 | Cung cấp origin staging của tdcx, cấu hình HMAC secret trên server, duyệt bật gateway **và** job xoá dữ liệu sau khi mục 1 (§2) lên production; xác nhận tdcx thay HULA trong acceptance |
| P10-01 | Chỉ định người pentest, môi trường cô lập dùng dữ liệu giả, khung thời gian; duyệt `PENTEST_PLAN.md` |
| P10-04 | Gửi kết quả từng ca UAT 0.15.0 (10 ca), 0.16.0 (8 ca), 0.16.1 (5 ca); quyết định với 33 ca của 0.9 (KI-024) |
| P10-07 | Ghi GO hoặc NO_GO cho `RC_EVALUATION_0.14.0.md`, hoặc thay bằng đánh giá cho 0.16.1 |
| P10-08 | Xác nhận các hồ sơ `DRAFT` (KI-023); gửi kết quả kiểm T+24h và T+7 ngày của 0.16.1 theo `POST_RELEASE_MONITORING.md` |
| MO-16 | Xác nhận một lượt assisted thật trên production (tạo, lấy brief, gắn PR); đồng ý tách MO-16D/E thành task riêng rồi đóng MO-16 |
| P9-05 | Chốt quy tắc tự duyệt tài liệu (hai quyết định ở mục 5, §2) |
| P1-03, P3-07 | Bỏ phần SDK hay làm; chọn nơi lưu, loại file và thời hạn cho đính kèm |
| P4-11 | PACE rà điều khoản, chọn gói tài khoản cho `agy`; sau đó mới duyệt test có kiểm soát |

**Cần chạy thật:**

| Task | Bước chạy |
|---|---|
| P9-01 | Sau mục 3 (§2): Owner duyệt bật `DOCS_DRAFT_ENABLED`, sinh **một** bản nháp cho release thật, người đối chiếu với manifest, ghi chi phí |
| P9-07 | Sau mục 8 (§2): chụp lại đúng version/SHA, một người chưa quen hệ thống làm theo hướng dẫn, Owner duyệt nội dung |
| P5-01 | Bật webhook theo `TDCX_ONBOARDING.md`, ghi kết quả `ping` và header target vào `GITHUB_APP.md` §4 |

## 4. Anh/chị cần kiểm tra

- [ ] Đồng ý đóng 6 task: P8-05, P9-02, P9-03, P9-06, P10-02, P10-05. Với P8-05 và P9-06, đóng nghĩa là chấp nhận chức năng **chưa chạy với ticket thật**; pilot P8-11 sẽ kiểm phần này.
- [ ] Đồng ý bỏ `remaining` đã cũ của P1-07, P1-09, P4-03, và sửa lại phần ghi chú của P2-05, P4-01, P4-07, P4-11, P5-01.
- [ ] Cho làm mục 1–3 ở §2 trước. **Không bật gateway CSKH** khi mục 1 chưa lên production.
- [ ] Trả lời ba câu: ai được đóng ticket, ai được xác minh bản sửa sau deploy, tài liệu có cho tự duyệt không.
- [ ] Cung cấp các đầu vào ở §3; P10-01, P10-04 và P8-11 đang giữ phần kết của Phase 8 và Phase 10.
