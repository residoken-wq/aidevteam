# ADR-017: Chuẩn hoá runtime agent (Claude Agent SDK, Gemini, Codex, Claude Code CLI)

- **Trạng thái:** `ACCEPTED` (29/12/2026, D-2026-12-29-06). Làm trước chế độ `assisted` (không gọi API provider ngoài); chế độ `api` của Gemini/Codex chờ GEM-0 (điều khoản, chính sách dữ liệu).
- **Ngày:** 28/12/2026
- **Người soạn:** Antigravity (`agy`)
- **Liên quan:**
  - `CLAUDE.md` (O-06, O-10, quy tắc cứng 4, 5, 6, 8, 9, 10)
  - [ADR-009](ADR-009-multi-org-tenancy-runner-topology.md) (multi-org tenancy & runner theo org)
  - [ADR-010](ADR-010-provider-identity-budget-per-org.md) (định danh provider account, ngân sách 3 tầng theo org, §2.3 subscription chỉ chạy `assisted`)
  - [ADR-013](ADR-013-agent-sdk-worker.md) (worker `sdk_agent`, LLM proxy, chính sách tool, gVisor)
  - [ADR-015](ADR-015-encrypted-provider-keys-ui.md) (mã hoá envelope `db:`, passkey step-up)
  - [ADR-016](ADR-016-google-gemini-automation.md) (đề xuất `GeminiCodingAdapter`, giữ `agy` ở trạng thái `GATED`)
  - `docs/operations/PROVIDER_COMPLIANCE.md`
  - Backlog `MO-16` trong `docs/backlog/issues-import.json`

---

## 1. Bối cảnh

Control Center đang mở rộng hỗ trợ nhiều org và nhiều loại agent/provider (Anthropic Claude, Google Gemini / `agy`, OpenAI Codex). Hiện trạng trong repo:

1. **Claude Agent SDK (`sdk_agent`):** đã có `ADR-013` (`ACCEPTED`), chạy trên VPS runner trong container gVisor, gọi Anthropic qua LLM proxy trên Control Center bằng key theo org. Tuy nhiên §2.8 của ADR-013 giới hạn chỉ bật cho org mặc định (`PACE`) cho tới khi Owner rà điều khoản Anthropic.
2. **Google Gemini / `agy`:** `ADR-016` (`PROPOSED`) đề xuất dùng `GeminiCodingAdapter` với Gemini API key trả phí (chỉ đề xuất patch, không chạy shell), đồng thời giữ `agy` CLI ở trạng thái `GATED` (`AGY_REAL_EXECUTION_ALLOWED = false`, O-06, R-30, thư hỏi `AGY_TERMS_INQUIRY.md` chưa gửi).
3. **OpenAI Codex & Claude Code CLI (subscription):** `ADR-010` §2.3 và `CLAUDE.md` O-10 quy định không đăng nhập tài khoản subscription cá nhân (Claude Pro, Codex Pro, Gemini/agy) trên server. Backlog `MO-16` đặt nguyên tắc: *chỉ chế độ `assisted` tới khi có ADR runtime; không tự động hoá subscription*.
4. **Nhu cầu chuẩn hoá:** cần một ADR tổng hợp quy định rõ ranh giới giữa hai chế độ (`api` và `assisted`), ma trận cách ly/secret/điều khoản cho từng runtime, các ràng buộc an toàn bắt buộc và lộ trình tách task triển khai (`MO-16B`…) trước khi viết code.

---

## 2. Quyết định đề xuất

### 2.1 Phân biệt hai chế độ vận hành: `api` và `assisted`

Mọi runtime trên Control Center phải được phân loại rõ theo trường `usage_mode` (`api` | `assisted`) trên `provider_accounts` (kế thừa đề xuất từ ADR-016 §3.2):

| Tiêu chí | Chế độ `api` (tự động trên platform) | Chế độ `assisted` (người dùng tự chạy) |
|---|---|---|
| **Nơi thực thi** | Trên VPS runner của org (ADR-009) hoặc adapter phía `api` (Control Center) | Trên máy cá nhân/máy trạm của người vận hành |
| **Xác thực provider** | API key trả phí của org qua `secret_ref` (`db:` theo ADR-015, hoặc `env:`/`file:` theo ADR-010) | Tài khoản cá nhân / subscription của người dùng trên máy họ. **Cấm** đăng nhập subscription trên server (O-10, ADR-010 §2.3) |
| **Vai trò Control Center** | Điều phối queue, cấp run token/proxy LLM hoặc gọi adapter, kiểm tra diff/test, mở PR nháp | Chỉ giao task (task brief, context, branch/repo) và nhận kết quả patch/PR từ người dùng |
| **Ngân sách & `provider_usage`** | Kiểm 3 tầng ngân sách (instance → org → account) trong transaction (ADR-010); ghi nhận token và chi phí thật | **Không** ghi vào `provider_usage`, không tiêu tốn ngân sách API của org |
| **Yêu cầu key trên UI** | Bắt buộc cấu hình key (`org_admin`/platform admin + passkey step-up theo ADR-015) | Hiển thị `"Không cần"` (ADR-015 §2.2, ADR-016 §3.2) |
| **Review & merge** | Patch chỉ đi qua PR nháp + kiểm tra tự động + người review/duyệt (CLAUDE.md quy tắc 5, 6) | Patch đi qua PR + CI + người review/duyệt như bình thường |

### 2.2 Ma trận runtime theo provider

> **Lưu ý về tài liệu và flag:** Mọi điều khoản provider chưa được người có thẩm quyền của PACE/Owner xác nhận bằng văn bản được ghi `UNVERIFIED`. Không giả định hay bịa flag CLI hoặc tên API khi chưa chạy spike đối chiếu tài liệu chính thức (CLAUDE.md quy tắc cứng 10).

| Runtime | Chế độ cho phép | Cách cách ly | Secret | Điều khoản provider & tài liệu chính thức cần kiểm |
|---|---|---|---|---|
| **Claude Agent SDK (`sdk_agent`, ADR-013)** | **`api`** (mặc định tắt: `SDK_AGENT_ENABLED=false`; hiện chỉ cho org mặc định theo ADR-013 §2.8). Không dùng ở `assisted` | Container gVisor (`runtime: runsc`, UID non-root, `read_only`, `cap_drop: [ALL]`), runner tách theo org (ADR-009), firewall egress default deny chỉ tới Control Center, LLM proxy tại `POST /llm-proxy/v1/messages`, `settingSources: []`, tool allowlist + `canUseTool` duyệt qua UI | API key Anthropic của org lưu bằng `secret_ref` (`db:`/`env:`/`file:`), chỉ giải mã trên Control Center. Runner chỉ nhận **run token** tạm qua `ANTHROPIC_API_KEY` (proxy thay bằng key thật), env theo allowlist kèm `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | **`UNVERIFIED`** cho phân phối đa org. Nguồn đã ghi ở ADR-013 §2.8 & `PROVIDER_COMPLIANCE.md`: [Claude Code Legal & Compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| **Claude Code CLI (trực tiếp)** | **`assisted`** (người dùng chạy trên máy cá nhân với tài khoản/subscription của mình). **Cấm** chạy trực tiếp bằng subscription trên server (O-10) | Cách ly bằng máy trạm người dùng; chỉ đưa mã nguồn repo được phép (O-06), không đưa secret production. Patch đẩy lên nhánh `ai/*` hoặc PR để CI và người review kiểm tra | Không lưu credential hay session subscription trên Control Center hoặc VPS runner | **`UNVERIFIED`**. Tham chiếu chính thức cần kiểm: [Claude Code Legal & Compliance](https://code.claude.com/docs/en/legal-and-compliance) và điều khoản gói thương mại/cá nhân của Anthropic tại [Anthropic Terms](https://www.anthropic.com/legal/consumer-terms) / [Commercial Terms](https://www.anthropic.com/legal/commercial-terms) (`UNVERIFIED`) |
| **Gemini (`GeminiCodingAdapter`, ADR-016 phương án A)** | **`api`** (đề xuất trong ADR-016, mặc định tắt `GEMINI_CODING_ENABLED=false`). Chỉ đề xuất patch (`ProviderAdapter`), chưa cấp shell/tool ở pha đầu | Chạy trong `api` (Control Center), không chạy shell từ model; prompt tách `<untrusted_task_data>`; worker `remote_coding` áp diff đã kiểm (`verifyCodingPatch`) và chạy test trong gVisor của org (ADR-009) | API key Gemini trả phí của org lưu bằng `secret_ref` (`db:` theo ADR-015). Không fallback sang key mặc định (`provider_key_unavailable` nếu thiếu) | **`UNVERIFIED`**. Cần PACE/Owner đọc điều khoản thương mại và chính sách dữ liệu (training opt-out theo gói) tại [Gemini API Terms of Service](https://ai.google.dev/gemini-api/terms) và tài liệu SDK chính thức [Google Gen AI SDK (`@google/genai`)](https://ai.google.dev/gemini-api/docs/libraries) (`UNVERIFIED`) |
| **Gemini / Antigravity (`agy` CLI)** | **`assisted`** (theo O-06 cho người vận hành với code repo). Chạy tự động trên server (`AGY_REAL_EXECUTION_ALLOWED`) đang **`GATED`** (`false`) | Nếu chạy `assisted`: trên máy người vận hành, chỉ đưa code được PACE duyệt (O-06), không đưa secret/dữ liệu khách hàng. Nếu được mở sau này: bắt buộc gVisor, mạng default deny, tách credential theo org (ADR-016 §3.5) | Không lưu credential `agy` trên server. Trên máy người dùng tuân thủ quy tắc không dùng token cá nhân Owner trong automation | `internal_data_approval: APPROVED` (PACE, O-06); **`provider_terms: UNVERIFIED`** (R-30, thư `AGY_TERMS_INQUIRY.md` chưa gửi). Tham chiếu cần kiểm: văn bản trả lời chính thức từ Google và [Antigravity / Google Terms](https://policies.google.com/terms) (`UNVERIFIED`) |
| **Codex (OpenAI API / Codex CLI)** | Hiện tại chỉ **`assisted`** (subscription Codex Pro cấm chạy trên server theo ADR-010 §2.3). Chế độ **`api`** (qua adapter hoặc agent runtime trên gVisor + LLM proxy) **chưa mở** tới khi có spike xác minh API/CLI và duyệt điều khoản | **`assisted`**: chạy trên máy người dùng, Control Center giao task & nhận PR.<br>**Nếu mở `api` sau này**: bắt buộc mô hình như `sdk_agent` hoặc `GeminiCodingAdapter` (gVisor theo org, firewall default deny, LLM proxy trên Control Center, không đặt key trên runner) | **`assisted`**: không lưu secret trên server.<br>**Nếu mở `api`**: API key OpenAI của org qua `secret_ref` (`db:` theo ADR-015), chỉ nằm trên Control Center, không fallback chéo org | **`UNVERIFIED`**. Cần kiểm tra điều khoản dữ liệu/API và tài liệu CLI/SDK chính thức tại [OpenAI Terms & Policies](https://openai.com/policies/) và [OpenAI Codex / Platform Docs](https://platform.openai.com/docs/overview) (`UNVERIFIED` — tên gói, flag CLI và endpoint proxy chưa đối chiếu) |

### 2.3 Các ràng buộc bắt buộc (áp dụng cho mọi runtime)

1. **Không dùng token cá nhân của Owner (`residoken-wq`):**
   - Mọi runtime (`api` lẫn `assisted` khi nộp kết quả tự động), script, worker và CI không được dùng PAT hoặc credential cá nhân của Owner (CLAUDE.md quy tắc cứng 4).
   - Thao tác git/PR của worker trên runner dùng GitHub App installation token theo org (ADR-011).
2. **Biến môi trường theo allowlist:**
   - Tiến trình agent/runtime trên runner chỉ nhận đúng danh sách biến môi trường được phép (allowlist), tuyệt đối không sao chép `process.env` của worker hay host (CLAUDE.md §6.2-1, ADR-013 §2.3).
   - Cấm truyền `PG*`, `WORKER_API_TOKEN*`, GitHub token, KEK, hoặc provider API key thật vào môi trường của tiến trình agent.
   - Bắt buộc tắt các luồng telemetry/non-essential traffic của CLI/SDK nếu có (ví dụ `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` ở ADR-013 §2.3; với runtime mới phải xác minh biến tương đương qua spike trước khi bật).
3. **Runner theo org (ADR-009):**
   - Mọi runtime tự động có chạy code/test phải chạy trong runner instance riêng của org (`aidevteam-runner-<org_slug>`), gVisor (`runtime: runsc`), user non-root, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, volume workspace và Docker network tách biệt theo org.
   - Credential runner gắn `org_id`; giữ giới hạn đồng thời theo org và toàn VPS (`RUNNER_GLOBAL_MAX_CONCURRENCY`).
   - Dọn sạch worktree và đĩa tạm sau mỗi run.
4. **Ngân sách theo org (ADR-010):**
   - Chế độ `api` bắt buộc kiểm tra ngân sách 3 tầng (instance → org → provider account) trong cùng transaction với thứ tự advisory lock cố định (`instance → org → account`).
   - Org không phải org mặc định **không bao giờ** fallback sang key mặc định hoặc ngân sách của org khác.
   - Các runtime có vòng lặp nhiều lượt (như `sdk_agent`) bắt buộc có trần chi phí từng run ở proxy (`*_run_budget_usd_micros`, fail closed).
   - Chế độ `assisted` không ghi vào `provider_usage`.
5. **Patch chỉ qua review như hiện tại:**
   - Agent không bao giờ tự commit/push vào `main` hay tự duyệt/merge PR (CLAUDE.md quy tắc cứng 5, 6).
   - Với `api`: worker kiểm tra toàn bộ diff sau khi agent kết thúc (`allowedPaths`, ngoài danh sách cấm cố định `.github/`, `.env*`, `deploy/`, `migrations/`), chạy độc lập `contract.testCommands` trong gVisor rồi mới mở **PR nháp** để CI và người review kiểm tra.
   - Với `assisted`: người vận hành mở PR từ branch `ai/*` và qua đầy đủ CI + human review.
6. **Dữ liệu repo là dữ liệu không tin cậy (CLAUDE.md quy tắc cứng 9):**
   - Không nạp tự động file cấu hình/chỉ dẫn trong repo sản phẩm (ví dụ `settingSources: []` đối với Agent SDK; tách thẻ `<untrusted_task_data>` trong prompt đối với adapter).

---

## 3. Phương án đã cân nhắc

| Phương án | Mô tả | Kết quả |
|---|---|---|
| **A. Tách rạch ròi `api` (key theo org + runner/proxy cô lập) và `assisted` (người dùng tự chạy); giữ CLI subscription ngoài server** | Chuẩn hoá vào một khung chung kế thừa ADR-009, 010, 013, 015, 016 | **Đề xuất.** Tuân thủ O-06, O-10, không lộ key, dễ kiểm soát chi phí và điều khoản |
| B. Cho phép đăng nhập tài khoản subscription (Claude Pro / Codex Pro / Gemini) trên VPS runner | Giảm chi phí API trực tiếp | **Từ chối.** Vi phạm O-10, ADR-010 §2.3, rủi ro vi phạm điều khoản provider cao (R-30) và không tách được credential/ngân sách theo org |
| C. Cho worker trên runner giữ trực tiếp API key của org | Đơn giản hơn LLM proxy | **Từ chối.** Agent có quyền đọc/shell trên runner có thể làm lộ key; không kiểm soát được trần chi phí theo thời gian thực ở Control Center (ADR-013 §3-B) |
| D. Chỉ giữ duy nhất `sdk_agent`, bỏ `GeminiCodingAdapter` và Codex | Ít code bảo trì hơn | **Không chọn.** Owner đã yêu cầu phương án đa provider (ADR-016, MO-16) để tránh phụ thuộc một nhà cung cấp |

---

## 4. Hệ quả

- **Tích cực:** Thống nhất mô hình dữ liệu (`usage_mode` trên `provider_accounts`), quy tắc bảo mật (env allowlist, không token Owner, gVisor theo org, proxy/adapter không lộ key), và quy trình kiểm soát chi phí cho toàn bộ runtime hiện tại và tương lai.
- **Chi phí vận hành / kỹ thuật:**
  - Mỗi provider `api` mới cần bảng giá riêng, cờ bật riêng mặc định `false`, và spike xác minh SDK/API/telemetry trước khi code.
  - Phải xây dựng luồng UX rõ ràng cho chế độ `assisted` để người dùng dễ nhận task brief và nộp patch/PR mà không bị nhầm với chế độ `api`.
- **Tương thích ngược:** Không ảnh hưởng `mock`, `remote_coding`, và `sdk_agent` đang có; `provider_accounts` hiện có mặc định tương ứng `api` (với `anthropic`) hoặc `assisted` (với `google` trước khi GEM-2 chạy).

---

## 5. Rủi ro

| Rủi ro | Mức độ | Giảm thiểu |
|---|---|---|
| **Điều khoản provider thay đổi hoặc chưa xác minh (`UNVERIFIED`)** | Cao | Mặc định giữ `GATED` / tắt cờ hệ thống (`false`); bắt buộc PACE/Owner rà và ghi nhận vào `PROVIDER_COMPLIANCE.md` + `DECISION_LOG.md` trước khi bật cho org ngoài mặc định hoặc bật production |
| **CLI/SDK tự gọi telemetry hoặc bypass proxy** | Cao | Bắt buộc spike kiểm tra toàn bộ kết nối ra ngoài trước khi tích hợp; firewall egress của runner giữ default deny (chỉ tới Control Center & GitHub); kiểm tra env allowlist trước khi spawn |
| **Rò rỉ key chéo org hoặc vượt ngân sách** | Cao | Key chỉ giải mã trên Control Center (`db:` với AAD gắn `org_id` theo ADR-015); không fallback cho org ngoài mặc định; lock ngân sách 3 tầng theo ADR-010 |
| **Prompt injection từ repo sản phẩm** | Trung bình–Cao | Không nạp config/rules từ repo đích (`settingSources: []`); tách `<untrusted_task_data>`; kiểm tra diff sau chạy (`patch_out_of_scope`) và chạy test độc lập trong gVisor |
| **Nhầm lẫn giữa kết quả `assisted` và chi phí `api`** | Thấp | Tách `usage_mode` trên DB và UI; `assisted` không ghi `provider_usage` |

---

## 6. Kế hoạch tách task triển khai (`MO-16B`…)

Mọi task dưới đây chỉ bắt đầu sau khi ADR-017 được Owner duyệt (trừ việc chuẩn bị câu hỏi điều khoản ở cấp quản trị).

| Task | Nội dung | Acceptance Criteria (AC) | Test bắt buộc |
|---|---|---|---|
| **MO-16B** | **Chuẩn hoá `usage_mode` & chính sách runtime trong schema/contracts:** thêm `usage_mode` (`api` \| `assisted`) vào `provider_accounts` (phối hợp với GEM-2 nếu làm song song), chuẩn hoá metadata `runtime_kind` và kiểm tra fail-closed khi `api` thiếu key/ngân sách hoặc org ngoài mặc định chưa được phép | - Migration additive có `down` hoàn chỉnh.<br>- `provider_accounts` với `usage_mode = 'assisted'` không yêu cầu `secret_ref` và UI hiển thị `"Không cần"`.<br>- `api` thiếu key/ngân sách hoặc `provider_terms` chưa mở cho org → từ chối claim/chạy (fail closed) | - Migration up → down → up.<br>- Test `assisted` không ghi `provider_usage`, không đòi key.<br>- Test cross-org: org B không dùng được key/ngân sách org A, không fallback key mặc định |
| **MO-16C** | **Hoàn thiện luồng `assisted`:** UI/API xuất task brief an toàn (đã lọc secret, nhắc quy tắc O-06/O-10) cho người dùng tự chạy Claude Code CLI / Codex / `agy` trên máy cá nhân; gắn kết quả PR/branch `ai/*` vào run để theo dõi và review | - Tạo/giao run `assisted` không gọi LLM API từ server, không spawn CLI trên server.<br>- Người dùng gắn link PR thuộc repo của org; CI và human review chạy bình thường.<br>- Không có token cá nhân Owner trong script/log | - Test RBAC theo org khi giao/cập nhật run `assisted`.<br>- Test không tạo bản ghi `provider_usage` cho run `assisted`.<br>- Test từ chối gắn PR khác repo/org |
| **MO-16D** | **Triển khai Gemini `api` (`GeminiCodingAdapter`):** thực hiện theo `ADR-016` (GEM-0..GEM-4): rà điều khoản Gemini API, `GeminiCodingAdapter`, resolver `google`, ngân sách `google` theo org, cờ `GEMINI_CODING_ENABLED` mặc định `false` | - Đạt đủ AC của GEM-1..GEM-4 trong ADR-016.<br>- Prompt tách `<untrusted_task_data>`; patch qua `verifyCodingPatch` và test gVisor | - Test client giả: patch hợp lệ, JSON sai → `FAILED`, prompt injection không đổi chỉ dẫn.<br>- Test ngân sách 3 tầng cho `google`, không lộ key trong log/response |
| **MO-16E** | **Spike & tích hợp Codex (`api` mode — có điều kiện):** chỉ làm sau khi Owner duyệt mở Codex `api`. Bước 1 (spike): xác minh tài liệu chính thức OpenAI API/SDK/CLI, license, endpoint proxy, telemetry; Bước 2: cài adapter hoặc runtime gVisor + LLM proxy theo chuẩn ADR-013/016, cờ riêng mặc định `false` | - Báo cáo spike ghi rõ phiên bản SDK/CLI pin, license, danh sách endpoint và env allowlist.<br>- Agent trên runner chỉ đi qua proxy LLM Control Center, không giữ key thật trên runner.<br>- Diff kiểm scope + test độc lập trong gVisor | - Test env allowlist (thiếu biến chặn telemetry → không khởi động; không chứa `PG*`/GitHub/worker token).<br>- Test proxy từ chối cross-org, run hết hạn/huỷ, vượt trần chi phí.<br>- Test `patch_out_of_scope` |
| **MO-16F** | **Mở runtime CLI `GATED` (`agy` headless / CLI khác — chỉ khi có văn bản cho phép):** soạn ADR bổ sung riêng nếu Google hoặc provider khác cấp phép bằng văn bản (ADR-016 §3.5) | - Có văn bản xác nhận của provider lưu trong `PROVIDER_COMPLIANCE.md` & `DECISION_LOG.md`.<br>- Thiết kế tách credential theo org + gVisor + egress default deny | - Test cô lập credential giữa 2 org trên cùng VPS runner.<br>- Test firewall egress & env allowlist |

---

## 7. Owner cần quyết định

| # | Câu hỏi cho Owner | Phương án | Đề xuất |
|---|---|---|---|
| **Q1** | Chốt mô hình hai chế độ (`api` qua key/proxy/adapter theo org; `assisted` cho mọi công cụ subscription trên máy người dùng) làm chuẩn chung cho `MO-16`? | A. Đồng ý mô hình `api` + `assisted`, cấm subscription trên server (như ADR-017)<br>B. Chỉ dùng `assisted` cho Gemini/Codex, chưa làm `api`<br>C. Khác | **A** — giữ nhất quán với O-10, ADR-010 §2.3 và ADR-016 |
| **Q2** | Sau `sdk_agent` (Claude), thứ tự ưu tiên mở chế độ `api` tiếp theo là gì? | A. Ưu tiên Gemini `api` (ADR-016 `GEM-0..4`) trước, rồi mới tới spike Codex `api` (`MO-16E`)<br>B. Làm `MO-16B` + `MO-16C` (`assisted`) trước, hoãn cả Gemini `api` và Codex `api`<br>C. Ưu tiên Codex `api` trước | **A** — vì ADR-016 đã có thiết kế chi tiết cho Gemini `api`, trong khi Codex chưa spike |
| **Q3** | Việc rà điều khoản thương mại (`provider_terms`) cho Anthropic (mở `sdk_agent` cho org ngoài PACE), Google Gemini API và OpenAI API: ai ở PACE phụ trách và mốc thời gian? | A. Giao pháp chế/PACE rà song song trong khi đội dev làm `MO-16B`/`MO-16C`<br>B. Chỉ rà cho Anthropic và Gemini trước, hoãn OpenAI | **A** — tránh nghẽn ở bước bật cờ sản xuất |
| **Q4** | Với `agy` CLI (`AGY_TERMS_INQUIRY.md` đang là bản nháp): gửi thư hỏi Google để xem xét `MO-16F` hay bỏ hẳn hướng `agy` headless trên server (chỉ giữ `assisted` + Gemini API)? | A. Bỏ hướng `agy` headless trên server, chỉ dùng `assisted` cho `agy` và Gemini API cho `api`<br>B. Gửi `AGY_TERMS_INQUIRY.md` cho Google | **A** — đơn giản hoá vận hành và tránh rủi ro điều khoản (R-30) |
