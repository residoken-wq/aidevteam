# P0-04 — Provider Compliance

> Ngày: 26/11/2026 · Tài liệu này **ghi nhận trạng thái**, **không** đưa ra kết luận pháp lý. Mọi đánh giá điều khoản cần người có thẩm quyền của PACE xác nhận.

| Provider | Dùng cho | `internal_data_approval` | `provider_terms` | Ghi chú |
|---|---|---|---|---|
| **Anthropic (Claude)** | Claude Code (người dùng); automation qua API key Claude Platform (O-10) | `UNVERIFIED` — chưa có văn bản duyệt nội bộ trong repo | `UNVERIFIED` | O-10: không đăng nhập tài khoản subscription cá nhân trên server. Release 0.1 không gọi API Claude từ sản phẩm |
| **Google Antigravity (AGY)** | Công cụ hỗ trợ lập trình cho người vận hành (bộ prompt `docs/agy-prompts/`) | **APPROVED** (PACE duyệt nội bộ việc đưa code vào Antigravity — O-06) | **UNVERIFIED** (điều khoản headless/thương mại chưa xác minh — O-06; 30/12: bộ phận hỗ trợ Google trả lời rằng headless bằng binary chính thức được phép, nhưng gói cá nhân không được chia sẻ hay gộp giữa nhiều người; không phải chấp thuận pháp lý, chờ PACE rà. Xem `AGY_TERMS_INQUIRY.md` và R-30) | Release 0.1 **không tích hợp AGY** vào sản phẩm (§2 quy tắc 8). Chỉ đưa code repo này vào AGY; không đưa secret, dữ liệu khách hàng, dữ liệu học viên, tài liệu D4 |
| **GitHub** | Repo, Actions, ghcr.io, OAuth App (đăng nhập) | `UNVERIFIED` | `UNVERIFIED` | Gói Free→Pro (O-02); protected environment reviewer không có trên gói (O-01). OAuth chỉ đọc định danh công khai (không scope) |

## Dữ liệu đi ra ngoài trong Release 0.1

| Luồng | Dữ liệu | Ghi chú |
|---|---|---|
| Trình duyệt ↔ GitHub OAuth | Mã code, định danh GitHub công khai (id, login) | Access token bị bỏ ngay, không lưu |
| CI → ghcr.io | Image ứng dụng (không chứa secret — `.dockerignore`) | Package private |
| Người vận hành → AGY / Claude Code | Mã nguồn repo này | Theo O-06 / chính sách AI của PACE |

## SDK-1: proxy LLM cho `sdk_agent` (ADR-013 §2.2, §2.8)

> Ghi ngày 23/12/2026 khi làm SDK-1. Mục này **ghi nhận ràng buộc**, **không** kết luận pháp lý về điều khoản Anthropic.

- **Nguồn điều khoản:** trang [Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance) của Claude Code (SDK-0, V8). SDK và binary `claude` dùng license độc quyền của Anthropic. Trang có các mục: không sửa binary, không vô hiệu hoá cơ chế xác thực tích hợp, giới hạn việc trung gian / bán lại mức dùng cho bên thứ ba. `provider_terms` cho cách dùng này vẫn là `UNVERIFIED`.
- **Proxy làm gì:** endpoint `POST /llm-proxy/v1/messages` trong process `api` (tắt mặc định, `SDK_AGENT_ENABLED=false`). Proxy nhận run token của agent, đổi sang key Anthropic của org (MO-06) rồi chuyển request tới `api.anthropic.com`. Run token không bao giờ được chuyển tới Anthropic.
- **Ràng buộc đã cài trong code SDK-1:**
  - Proxy chỉ chuyển request của chính run đang `RUNNING`, bằng key của org sở hữu run. Key của org này không dùng cho org khác (truy vấn key lọc theo `org_id`; org không phải org mặc định thì không có fallback).
  - Cờ `orgs.sdk_agent_enabled` chỉ có hiệu lực với org mặc định (`DEFAULT_BUDGET_ORG`). Org khác bật cờ vẫn không claim được run và proxy trả 403, cho tới khi Owner rà điều khoản Anthropic hiện hành và ghi quyết định vào `DECISION_LOG.md`.
  - Proxy không lưu nội dung prompt hay response; chỉ lưu số token và chi phí (`provider_usage`, `purpose = 'sdk_agent'`, gắn `run_id`).
  - Chỉ cho đúng một đường dẫn và các header `anthropic-version`, `anthropic-beta`; model theo allowlist, `max_tokens` có trần, có trần chi phí từng run.
- **Chưa làm ở SDK-1 (SDK-2):** cài binary chính thức từ npm vào image runner (không sửa, không vá), worker `sdk_agent` trên runner.
- **Bật trên production:** cần Owner duyệt riêng (ADR-013 §2.1).

## Owner cần kiểm tra
- [ ] Ai ở PACE xác nhận `provider_terms` cho Anthropic, Google Antigravity, GitHub; hạn chót?
- [ ] Văn bản duyệt nội bộ cho Anthropic (`internal_data_approval`) — có hay chưa?
- [ ] SDK-1: rà điều khoản Anthropic hiện hành cho việc proxy request của agent bằng key của org; ghi quyết định vào `DECISION_LOG.md` trước khi bật `sdk_agent` cho org khác org mặc định (ADR-013 §2.8).

## P8-03B: Gợi ý trả lời ticket CSKH từ KB đã duyệt (`SUPPORT_ANSWER_ENABLED=false`)

> Ghi ngày 31/12/2026 khi triển khai P8-03B (D-2026-12-21-09). Tài liệu ghi nhận phạm vi dữ liệu gửi ra ngoài và điều kiện bật; không đưa ra kết luận pháp lý.

- **Model & điểm gọi:** `POST /support/products/:id/tickets/:ticketId/answer-suggestion` gọi Claude API (`claude-haiku-5-5`, không tool, `purpose = 'support_answer'`), dùng key Anthropic `usage_mode='api'` đã duyệt của chính org đó, ngân sách 3 tầng (`reserveProviderBudget`) và trần chi phí tháng riêng theo `purpose` (`SUPPORT_ANSWER_MONTHLY_BUDGET_USD`, D-2027-01-01-08: 10 USD/tháng cộng gộp mọi org, vượt trả `429 purpose_budget_exceeded`, không ảnh hưởng Claude Manager hay coding).
- **Dữ liệu gửi tới Anthropic:** Chỉ gửi `locale`, câu hỏi nhân viên nhập (`query`) đã qua `redact()` và tối đa 5 đoạn trích từ tài liệu KB nội bộ ở trạng thái `approved` (đều nằm trong khối `<untrusted_task_data>`). **Không gửi** mô tả ticket, evidence, lịch sử hội thoại, `end_user_ref` hay `tenant_hash`. Không thêm bên xử lý dữ liệu hay embedding ngoài PostgreSQL.
- **Lưu giữ & hiển thị:** Không lưu câu hỏi và câu trả lời vào DB hay log; audit `support_ticket.answer_suggested` chỉ ghi ID, model, `usageId`, `doc_key` và `revision`. Kết quả chỉ là gợi ý tham khảo (`requiresHuman: true`), hệ thống không tự gửi cho khách hàng.
- **Điều kiện bật trên staging/production:** Phải cấu hình ngân sách (`org_budgets` + tài khoản Anthropic `approved` / `usage_mode='api'`) và có chấp thuận của Owner trước khi đặt `SUPPORT_ANSWER_ENABLED=true`.
