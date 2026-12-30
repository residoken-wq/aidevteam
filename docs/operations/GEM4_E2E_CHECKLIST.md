# GEM-4: checklist chạy E2E thật với key Gemini (org thử)

> Ngày: 26/12/2026 · Nguồn: ADR-016 (ACCEPTED), GEM-1 (#391), GEM-2 (#394), GEM-3 (#396), GEM-5 (#402), D-2026-12-26-07.
> Tài liệu này **chưa chạy với hệ thống thật**. Mọi kết quả thật ghi `UNVERIFIED` cho tới khi có bằng chứng.
> Không ghi key, domain, IP hay dữ liệu khách hàng vào repo, issue hay chat.

## 1. Điều kiện trước (Owner/PACE)

| # | Điều kiện | Ai | Trạng thái |
|---|---|---|---|
| G4-1 | **GEM-0:** Owner/PACE đã đọc và xác nhận điều khoản thương mại + chính sách dữ liệu Gemini API cho gói sẽ dùng (có dùng dữ liệu để huấn luyện hay không) | Owner/PACE | Đang làm (D-2026-12-26-07) |
| G4-2 | Key Gemini riêng cho **org thử**, không dùng chung với việc khác; có hạn mức chi phí phía Google | Owner | `CHƯA CẤU HÌNH` |
| G4-3 | Release có OPS-18 (mount thư mục KEK) đã lên production; KEK và WebAuthn đã cấu hình (passkey đăng ký được, đặt key Anthropic trên UI thành công) | Owner | Chờ 0.13.1 |
| G4-4 | Giá model Gemini lấy từ **trang giá chính thức của Google**, ghi ngày kiểm tra | Owner (Claude soạn JSON khi Owner cung cấp số liệu + link) | `UNVERIFIED` |
| G4-5 | Owner duyệt riêng việc bật `GEMINI_CODING_ENABLED=true` trên production (ADR-016 §3.4) | Owner | Chưa duyệt |

Thiếu bất kỳ mục nào ở trên thì **không** chạy.

## 2. Cấu hình trên VPS (Owner chạy, sau G4-1..G4-5)

1. `/etc/aidevteam/app.env` (không ghi giá trị thật vào repo):
   - `GEMINI_PRICING_JSON={"<model>":{"inputPer1M":<usd>,"outputPer1M":<usd>,"source":"https://<trang giá chính thức>","checkedAt":"YYYY-MM-DD"}}`
   - `GEMINI_MODEL_ALLOWLIST=<model>` (phải có trong bảng giá ở trên, nếu không mọi run fail `model_not_allowed`).
   - `GEMINI_MONTHLY_BUDGET_USD=<trần tháng toàn instance, 0..10000>`.
   - `GEMINI_CODING_ENABLED=true` — **chỉ sau G4-5**.
2. Tạo lại container để nạp `app.env` (`restart` không nạp lại env):
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml up -d --no-deps --force-recreate api worker
   ```
3. Ngân sách `google` cho org thử (thiếu thì run bị từ chối):
   ```bash
   sudo docker compose --project-name aidevteam --env-file /opt/aidevteam/host.env --env-file /opt/aidevteam/release.env -f /opt/aidevteam/compose.yaml run --rm api node node_modules/@aidevteam/db/dist/admin-cli.js budget org set <org_slug> google <usd> <github_user_id>
   ```

## 3. Thao tác trên UI (org_admin của org thử)

1. **Tài khoản provider** → tạo account provider `google`, duyệt giấy phép theo quy trình hiện có.
2. Bấm **Đổi chế độ** → `API` → xác nhận hệ quả → xác thực passkey (GEM-5).
3. Bấm **Đặt key** → dán key Gemini → xác thực passkey. Trạng thái: "Đã cấu hình · …xxxx".
4. **Agent:** gắn agent thử vào account `google`, đặt model đúng giá trị trong `GEMINI_MODEL_ALLOWLIST`.
5. Tạo task thử trên **project gắn repo thử** (tên repo chứa `test`/`sandbox`/`e2e`/`demo`/`playground`/`scratch`/`pilot`, như `MO11_E2E_RUNBOOK.md` §1), contract chỉ cho sửa `README.md`.

## 4. Bằng chứng cần thu

| Mục | Bằng chứng | Kỳ vọng |
|---|---|---|
| Run thành công | Run ID, trạng thái, log đã redact | `SUCCEEDED`, adapter Gemini |
| PR | Link PR | `draft=true`, branch `ai/*`, chỉ sửa file trong `allowedPaths` |
| Chi phí | `/usage`, `/budgets` trước/sau | Có dòng `provider_usage` với `provider = google`; delta khớp |
| Không lộ key | Rà log run, audit, response API | Không có key; chỉ `key_hint` 4 ký tự |
| Fail closed | Tắt `GEMINI_CODING_ENABLED` rồi dispatch lại | Run fail `provider_adapter_disabled`, không gọi mạng |
| Chế độ `assisted` | Đổi account về `Hỗ trợ` rồi dispatch | Run fail `provider_usage_mode_assisted` |

Người review PR do agent tạo vẫn là con người; không tự merge dựa trên kết quả của adapter (ADR-016 §4).

## 5. Giới hạn đã biết

- Gemini chạy qua coding runner cục bộ trong container `worker`, runner này chỉ bật khi `CLAUDE_MANAGER_ENABLED=true` (ghi chú GEM-2). Đường đi qua runner `remote_coding` trên VPS runner với account `google`: `UNVERIFIED`.
- `/agent-models` chưa liệt kê model Gemini (GEM-2, để sau).
- Tính phí thinking token của Gemini: `UNVERIFIED`.

## Owner cần kiểm tra

- Hoàn tất G4-1, G4-2 và cung cấp giá + link trang giá (G4-4).
- Duyệt riêng việc bật `GEMINI_CODING_ENABLED` (G4-5) khi sẵn sàng chạy.
