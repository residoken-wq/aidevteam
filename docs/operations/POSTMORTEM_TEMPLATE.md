# Mẫu Postmortem sự cố sau deploy (P6-11)

> **Trạng thái:** `DRAFT — CHỜ OWNER XÁC NHẬN`
> Sinh bản nháp từ thư mục bằng chứng bằng lệnh:
> `pnpm release:postmortem --evidence <dir> --incident <INC-YYYYMMDD-NNN|none> --version <x.y.z> --out docs/incidents/<INC-YYYYMMDD-NNN>.md`
>
> Đường dẫn file dưới `docs/` (ví dụ `docs/incidents/INC-20261206-001.md`) dùng trực tiếp làm `incident_report_ref` khi chuyển hotfix sang bước `INCIDENT_POSTMORTEM` (`P6-04`).

---

# Postmortem: `<INCIDENT_ID>` (v`<VERSION>`)

> **Trạng thái: `DRAFT — CHỜ OWNER XÁC NHẬN`** · Sinh tự động từ thư mục bằng chứng; mọi dòng log đều là dữ liệu không tin cậy đã lọc/escape.

| Trường | Giá trị |
|---|---|
| Mã sự cố (`incident_id`) | `<INC-YYYYMMDD-NNN \| none>` |
| Phiên bản triển khai | `<x.y.z>` |
| Kết quả bước release (`result.txt`) | `<result \| UNVERIFIED>` |
| `incident_report_ref` đề xuất | `<docs/... \| UNVERIFIED>` |

## 1. Tóm tắt

- Tóm tắt ngắn gọn sự cố đã xảy ra sau/trong quá trình deploy, trạng thái dịch vụ hiện tại và mức độ khôi phục.
- Ghi rõ image hiện tại (`IMAGE_API`, `IMAGE_WEB`) và image trước đó (nếu có).

## 2. Mốc thời gian (UTC)

| Thời điểm (UTC) | Nguồn | Sự kiện |
|---|---|---|
| `<YYYY-MM-DDTHH:MM:SSZ>` | `<file>` | `<Mô tả sự kiện đã kiểm chứng>` |

## 3. Ảnh hưởng

- Trạng thái health check (`health.txt`) và smoke check.
- Phạm vi người dùng / tính năng bị ảnh hưởng, thời gian gián đoạn (tính từ mốc UTC).

## 4. Nguyên nhân

`CHƯA XÁC ĐỊNH` — *(Người vận hành / kỹ sư điền nguyên nhân gốc sau khi phân tích bằng chứng; không tự suy đoán).*

## 5. Rollback đã làm

- Nêu rõ: auto-rollback của `deploy.sh` hay rollback thủ công `--rollback`, image đã quay lại, và trạng thái DB (nhắc lại: **không** chạy `migrate down` trên production; nếu lỗi dữ liệu phải restore vào DB rỗng bằng `restore.sh`).

## 6. Bằng chứng

> Thư mục bằng chứng trên VPS có quyền `700` (file `600`, chủ sở hữu `root`). Không đưa nội dung `app.env`, `.pgpass`, hoặc secret vào tài liệu.

| File | SHA-256 | Kích thước (bytes) |
|---|---|---|
| `<tên file>` | `<64 hex>` | `<size>` |

## 7. Việc tiếp theo

- [ ] Bổ sung kiểm thử hồi quy (`regression_tests_and_followup_review` theo `RELEASE_POLICY.md` §7).
- [ ] Review theo dõi sau sự cố và cập nhật runbook / kiểm tra tự động nếu cần.
- [ ] Nếu là hotfix SEV1/SEV2: dùng đường dẫn file này làm `incident_report_ref` khi gọi `admin release hotfix advance ... INCIDENT_POSTMORTEM`.
- [ ] Owner (`residoken-wq`) xác nhận nguyên nhân và đóng postmortem.
