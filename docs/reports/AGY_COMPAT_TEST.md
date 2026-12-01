# P4-11 — Báo cáo kiểm thử hợp đồng AGY CLI bằng Mock

> **Trạng thái tương thích với `agy` thật:** `CHƯA KIỂM THỬ TRÊN AGY THẬT (GATED)` — `AGY_REAL_EXECUTION_ALLOWED = false`.  
> **Kết quả kiểm thử trong task này:** Chỉ kiểm thử hợp đồng bằng dữ liệu **mock/fixture tự viết** (không gọi `agy` thật, không spawn process).  
> **Ngày lập:** 01/12/2026  
> **Tham chiếu:** [D-2026-11-30-14](../governance/DECISION_LOG.md) · [R-26 & R-30](../governance/RISKS.md) · [AGY_TERMS_INQUIRY.md](../operations/AGY_TERMS_INQUIRY.md) · [PROVIDER_COMPLIANCE.md](../operations/PROVIDER_COMPLIANCE.md)

---

## 1. Phạm vi và cơ sở pháp lý / điều khoản

- Theo quyết định **[D-2026-11-30-14](../governance/DECISION_LOG.md)** (hướng 1) và rủi ro **[R-30](../governance/RISKS.md)**: Owner đang hỏi Google bằng văn bản thông qua [AGY_TERMS_INQUIRY.md](../operations/AGY_TERMS_INQUIRY.md).
- Trong lúc chờ phản hồi chính thức bằng văn bản từ Google, Control Center **không** tích hợp `agy` thật lên server và **không** chạy `agy` thật trong code hay test (`provider_terms: UNVERIFIED` trong [PROVIDER_COMPLIANCE.md](../operations/PROVIDER_COMPLIANCE.md)).
- Toàn bộ module tại `packages/worker-runtime/src/agy/` chỉ chứa các hàm thuần (dựng argv, lọc env theo allowlist, parse `stream-json`, phân loại kết quả, tóm tắt/redact response) và cổng chặn `assertAgyExecutionAllowed()` luôn fail-closed.

---

## 2. Bảng kiểm tra Flag CLI (`agy` 1.5.x quan sát trên máy điều phối)

Các dữ kiện `observed` được ghi nhận từ 32 lần chạy qua `.agent/bin/dispatch.sh` trên máy điều phối (tất cả đều exit 0). Tài liệu CLI chính thức **chưa được đối chiếu** (`official_doc: UNVERIFIED`).

| Flag | Dùng ở dispatch | `observed` | `official_doc` | Test (mock) |
|---|---|---|---|---|
| `-p <prompt>` | Có | `true` | `UNVERIFIED` | `argv.test.ts` (đúng thứ tự, chặn rỗng / dẫn `-` / NUL / > 20.000 ký tự) |
| `--model <model>` | Có | `true` | `UNVERIFIED` | `argv.test.ts` (regex `^[a-z0-9][a-z0-9.-]{0,63}$`, chặn `Gemini; rm`) |
| `--settings <path>` | Có | `true` | `UNVERIFIED` | `argv.test.ts` (tương đối, không `..`, không tuyệt đối, đuôi `.json`) |
| `--output-format stream-json` | Có | `true` | `UNVERIFIED` | `argv.test.ts` + `stream.test.ts` (JSON Lines schema) |
| `--print-timeout <N[smh]>` | Có | `true` | `UNVERIFIED` | `argv.test.ts` (regex `^[1-9][0-9]{0,3}[smh]$`, chặn `0m`, `10`, `5d`) |
| `--disable-slash-commands` | Không (chỉ có ở router v0.1) | `false` (có trong `agy --help` 1.5.20, 01/12) | `UNVERIFIED` | `argv.test.ts` khẳng định **không** đưa vào argv |
| `--conversation` | Không (chỉ có ở router v0.1) | `false` (có trong `agy --help` 1.5.20, alias `-r`/`--resume`) | `UNVERIFIED` | `argv.test.ts` khẳng định **không** đưa vào argv |

---

## 3. Bảng Event và Trường (`stream-json` JSON Lines)

Schema Zod được định nghĩa tại [`packages/contracts/src/agy.ts`](../../packages/contracts/src/agy.ts). Tất cả root envelope, `init`, `result`, `usage` đều dùng `.strict()`. Riêng phần tử object trong `init.tools` và sub-object `step_update` dùng `.passthrough()` ở mức object con vì CLI có thể bổ sung trường mới theo phiên bản.

| Event | Vị trí bắt buộc | Trường chính | Giá trị quan sát được | Quy tắc kiểm tra trong contract |
|---|---|---|---|---|
| `init` | Đúng 1 lần, dòng đầu tiên | `conversation_id`, `init.model`, `init.cwd`, `init.tools`, `init.permission_mode` | `permission_mode`: `always-proceed` | Root `.strict()`, `init` `.strict()`, `tools` chấp nhận string hoặc object `.passthrough()` |
| `step_update` | 0..N lần, giữa `init` và `result` | `step_update.conversation_id`, `step_index`, `state`, `step_type` | `state`: `ACTIVE`, `DONE`, `ERROR`; `step_type`: `user_input`, `agent_response`, `tool`, `system_message`, `checkpoint`, `error_message` | Root `.strict()`, sub-object `step_update` `.passthrough()`, `conversation_id` phải khớp `init`, đếm `errorSteps` |
| `result` | Tối đa 1 lần, nếu có phải là dòng cuối | `result.conversation_id`, `status`, `response`, `duration_seconds`, `num_turns`, `usage` (`input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens`, `total_tokens`) | `status`: `SUCCESS` (chưa quan sát được giá trị lỗi) | Root/sub-object/usage đều `.strict()`, các trường `usage` phải là số nguyên `>= 0`, `conversation_id` phải khớp `init` |

---

## 4. Bảng Exit Code

| Exit code | Trạng thái quan sát thực tế | Phân loại trong `classifyAgyRun` (mock) |
|---|---|---|
| `0` | Đã quan sát (32/32 lần chạy qua `dispatch.sh`) | Chỉ `SUCCEEDED` khi **đồng thời**: không `timedOut`, không `signal`, `stream.ok`, `result !== null`, và `result.status === "SUCCESS"`. Nếu thiếu `result` → `FAILED/missing_result`; nếu `status !== "SUCCESS"` → `FAILED/result_not_success`; nếu stream lỗi → `FAILED/stream_invalid`. |
| `1` | Đã quan sát 01/12/2026 (agy 1.5.20, máy 2): `--model` không hợp lệ → thông báo lỗi ở stderr, thoát sau ~3 giây, stdout không có event nào | Fail-closed: `FAILED/nonzero_exit` |
| Khác `0` và `1` | `CHƯA QUAN SÁT` | Fail-closed: `FAILED/nonzero_exit` (kể cả khi stream có `SUCCESS`). |
| Signal (`SIGTERM`, `SIGKILL`, ...) | `CHƯA QUAN SÁT` | Fail-closed: `FAILED/killed_by_signal` (ưu tiên cao hơn `nonzero_exit`). |
| Timeout (`timedOut = true`) | `CHƯA QUAN SÁT` | Fail-closed: `FAILED/timed_out` (ưu tiên cao nhất, kể cả khi `exitCode === 0`). |

---

## 5. Cơ chế đăng nhập (R-26)

- `agy` **không** có lệnh `login` độc lập. Việc đăng nhập Google diễn ra ở lần chạy tương tác đầu tiên.
- Theo rủi ro **[R-26](../governance/RISKS.md)** và phân tích router v0.1 (`CLAUDE.md` §6.2-9): credential lưu cục bộ (và trên một số nền tảng gắn credential manager của hệ điều hành); đăng nhập qua SSH bằng key không bền và việc chỉ đổi `HOME`/`USERPROFILE` không đảm bảo cô lập tài khoản thật sự.
- Do đó trong phạm vi P4-11 không có kiểm thử đăng nhập/headless login trên máy chủ; `buildAgyEnv` chỉ lọc biến môi trường theo allowlist cố định để không rò rỉ token/secret của tiến trình điều phối.

---

## 6. Kết quả chạy kiểm thử Mock (không phải tương thích `agy` thật)

| Hạng mục test | File test | Loại test | Kết quả |
|---|---|---|---|
| Zod schemas cho `init`, `step_update`, `result` | `packages/contracts/src/agy.test.ts` | Mock unit test | Thực thi qua `pnpm test` (xem `.agent/status/P4-11.json`) |
| `buildAgyArgv` (AC-1) | `packages/worker-runtime/test/unit/agy/argv.test.ts` | Mock unit test | Thực thi qua `pnpm test` |
| `buildAgyEnv` + snapshot allowlist (AC-2) | `packages/worker-runtime/test/unit/agy/env.test.ts` | Mock unit test | Thực thi qua `pnpm test` |
| `parseAgyStream` + 13 fixtures JSONL tự viết (AC-3) | `packages/worker-runtime/test/unit/agy/stream.test.ts` | Mock unit test | Thực thi qua `pnpm test` |
| `classifyAgyRun` & `summarizeAgyResult` (AC-4, AC-5) | `packages/worker-runtime/test/unit/agy/outcome.test.ts` | Mock unit test | Thực thi qua `pnpm test` |
| `gate.ts` & static check không spawn process (AC-6) | `packages/worker-runtime/test/unit/agy/gate.test.ts` | Mock unit test | Thực thi qua `pnpm test` |
| Tương thích CLI `agy` thật trên server / headless | — | — | **KHÔNG CHẠY (GATED — D-2026-11-30-14 / R-30)** |

---

## 7. Chưa xác minh / Cần làm khi Google trả lời

1. **Điều khoản sử dụng (`provider_terms`):** Đợi văn bản trả lời chính thức của Google cho các câu hỏi 1–5 trong [AGY_TERMS_INQUIRY.md](../operations/AGY_TERMS_INQUIRY.md). Nếu Google yêu cầu dùng Gemini API key thay cho `agy` headless, chuyển sang hướng adapter API chính thức (`P4-10` / `D-2026-11-30-13`).
2. **Tài liệu chính thức các flag CLI:** Đối chiếu lại `-p`, `--model`, `--settings`, `--output-format stream-json`, `--print-timeout` (và xác nhận bỏ `--disable-slash-commands`, `--conversation`) với tài liệu chính thức của `agy` khi có xác nhận từ Google.
3. **Hành vi lỗi thực tế của `agy`:** Chưa quan sát được mã exit khác `0`, giá trị `result.status` khi lỗi (ngoài `SUCCESS`), và hành vi khi timeout/signal từ `agy` thật. Khi được phép thử nghiệm có kiểm soát, cần chạy test đối chiếu và cập nhật bảng Exit Code / Event ở mục 3 và 4.
4. **Cơ chế cách ly tài khoản và đăng nhập (R-26):** Nếu được phép chạy `agy` trên worker host chuyên biệt, phải thiết kế cô lập ở mức OS user/VM/container riêng thay vì chỉ đổi `HOME`/`USERPROFILE`.

---

## 8. Đối chiếu QA (Claude, 01/12/2026)

- **Log thật, chỉ chạy cục bộ, không commit:** `parseAgyStream` + `classifyAgyRun` (exit 0) chạy trên 25 log `stream-json` thật: 24 log agy 1.5.x của máy điều phối và 1 log agy **1.5.20** của máy 2 (task P4-11). Kết quả: 25/25 `ok` → `SUCCEEDED`. Hợp đồng mock khớp với output thật đã có. Đây vẫn **không** phải test tương thích có kiểm soát theo mục 7.
- **agy 1.5.20 đổi danh sách model:** `gemini-3.8-flash-high` không còn. ID hiện tại lấy bằng subcommand `agy models` (ví dụ `gemini-4-hydrogen-high`). Regex `--model` vẫn khớp các ID mới, nhưng tên model **phải** đối chiếu với `agy models` lúc chạy, không hard-code.
- **Changelog 1.5.20** (CLI tự mô tả, không phải tài liệu chính thức): `-p` với `--conversation` có ID không tồn tại trước đây vẫn exit `0`, giờ exit khác `0`. Điều này củng cố quy tắc fail closed theo exit code.
- `agy --help` 1.5.20 còn liệt kê các flag `--effort`, `--json-schema`, `--sandbox`, `--mode`, `--dangerously-skip-permissions`. Hợp đồng **không** dùng các flag này. Muốn thêm flag nào phải có quyết định riêng.

