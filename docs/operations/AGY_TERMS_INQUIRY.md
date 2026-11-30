# Câu hỏi gửi Google về điều khoản Antigravity CLI (agy)

> Theo D-2026-11-30-14, rủi ro R-30. Trạng thái: **BẢN NHÁP — CHƯA GỬI**.
> Người gửi: Owner, bằng kênh chính thức của Google: support của gói đang dùng hoặc liên hệ sales/doanh nghiệp.
> Forum cộng đồng (`discuss.ai.google.dev`) chỉ để tham khảo. Nhân viên Google đã nói trên forum rằng câu trả lời ở đó không phải diễn giải pháp lý.
>
> **Trước khi gửi, Owner cần:**
> - Điền phần `[...]`.
> - Kiểm tra lại cách mô tả có đúng thực tế hay không.
> - Không đính kèm mã nguồn, secret, tên khách hàng hay dữ liệu học viên.
>
> Câu trả lời nhận được thì lưu ở `docs/operations/` (bỏ thông tin cá nhân), rồi cập nhật R-30 và `PROVIDER_COMPLIANCE.md`.

## Bản gửi (tiếng Anh)

**Subject:** Permitted use of the Antigravity CLI (`agy`) in headless mode for a company's internal software development

Hello,

We are a company in Vietnam, [company name], and we would like written confirmation on whether the following use of the Antigravity CLI is permitted, and under which plan or terms.

**Current setup**
- We run the official, unmodified `agy` binary on [a Windows workstation owned by the company].
- It is signed in with [plan name, e.g. Google AI Pro / Ultra], held by [an individual employee / a company account].
- An orchestration tool on the same machine, which is another AI coding assistant, starts `agy` in headless mode. It passes a task description file and waits for the result. Authentication and all traffic to Google stay inside `agy`.
- The work is software development for our company's internal products. This is commercial use, not personal experimentation.
- Several people review the results. Runs can start without a person watching each one, though a person reviews every change before it is merged.
- We only send source code from our own repository. We send no customer data, personal data or credentials.

**Questions**
1. Is this use permitted under the terms of the plan named above?
2. If not, which offering covers it? For example a business or enterprise plan, Antigravity Automations, or the Gemini API with an API key.
3. Do any limits apply to running `agy` headless from another tool, and to the number of concurrent runs?
4. May one subscription be used for work that benefits several people in the company, or does each person need their own licence?
5. Are the documented headless flags and the JSON output format a stable interface we may rely on?

Thank you. A reply in writing that we can keep on file would be very helpful.

[Name, role, company]

## Ghi chú cho Owner

- Câu 2 quan trọng nhất. Nếu câu trả lời là "dùng Gemini API key", thì chuyển sang adapter API chính thức theo P4-10 / D-2026-11-30-13.
- Chưa nhận được trả lời thì giữ nguyên các giới hạn trong D-2026-11-30-14.
