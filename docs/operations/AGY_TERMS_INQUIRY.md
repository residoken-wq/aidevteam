# Câu hỏi gửi Google về điều khoản Antigravity CLI (agy)

> Theo D-2026-11-30-14, rủi ro R-30. Trạng thái: **ĐÃ GỬI, ĐÃ CÓ PHẢN HỒI 30/12/2026** (xem mục "Phản hồi của Google"). Chờ người có thẩm quyền rà điều khoản.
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

## Phản hồi của Google (30/12/2026)

> Nguồn: ảnh chụp email của Antigravity Support mà Owner gửi trong phiên 30/12/2026. Dưới đây là tóm tắt, đã bỏ thông tin định danh; email gốc do Owner giữ.
> Bộ phận hỗ trợ nói rõ họ **không** đưa ra tư vấn pháp lý hay chấp thuận bằng hợp đồng, và khuyên rà điều khoản với cố vấn pháp lý. Vì vậy đây **không** phải văn bản cấp phép.

| Câu hỏi | Trả lời |
|---|---|
| 1. Có được phép không | Chạy binary `agy` chính thức, không sửa, ở chế độ headless (`agy -p`), hoặc gọi như tool/subagent với xác thực nằm trong `agy`, là được phép theo điều khoản và FAQ hiện hành. Gói cá nhân (Google AI Pro, Ultra) cấm chia sẻ, gộp hay bán lại quyền sử dụng giữa nhiều người; máy trạm dùng chung của công ty có phù hợp hay không thì pháp lý phải đánh giá |
| 2. Gói cho doanh nghiệp | Gemini Team (Standard, Premium), Google Workspace pay-as-you-go, Gemini Enterprise, hoặc Gemini API trả theo mức dùng bằng API key / Google Cloud project |
| 3. Giới hạn | Headless tính chung quota với phiên tương tác. Các run song song trên một tài khoản dùng chung quota. Không được dùng tự động hoá để gộp mức dùng của nhiều người hay né giới hạn |
| 4. Số giấy phép | Mỗi thành viên dùng Antigravity cần giấy phép hoặc seat riêng |
| 5. Độ ổn định | Flag headless và JSON output dành cho script, nhưng không cam kết schema cố định hay SLA. Nên test lại mỗi khi cập nhật CLI |

### Đối chiếu với trang công khai (đọc ngày 30/12/2026, trang không ghi ngày cập nhật)

- [Điều khoản](https://antigravity.google/terms) §6 cho phép chạy CLI headless và gọi như tool hoặc subagent từ harness khác; cấm chia sẻ/gộp quyền sử dụng cá nhân, và cấm dùng harness làm proxy model.
- Điều khoản §5: mặc định Google dùng dữ liệu tương tác để cải thiện sản phẩm và công nghệ học máy, nhân viên và nhà thầu có thể xem; người dùng đổi được trong phần cài đặt. Với Gemini Team, mặc định **không** dùng cho mục đích đó.
- [FAQ](https://antigravity.google/docs/faq): Google AI Pro và Ultra chỉ dành cho tài khoản Gmail cá nhân.
- Chưa đọc: điều khoản Gemini API, Gemini Enterprise, trang gói và chính sách riêng tư của Google.

### Còn chờ Owner/PACE

- [ ] Gói và chủ sở hữu tài khoản đang dùng trên từng máy chạy `agy` (hiện `UNVERIFIED`).
- [ ] Trạng thái cài đặt thu thập dữ liệu trên từng tài khoản (hiện `UNVERIFIED`).
- [ ] Chọn gói doanh nghiệp hoặc xác nhận cách dùng hiện tại sau khi rà pháp lý.
- [ ] Tới khi có quyết định mới: giữ D-2026-11-30-14, không đưa `agy` lên server, `AGY_REAL_EXECUTION_ALLOWED = false`.
