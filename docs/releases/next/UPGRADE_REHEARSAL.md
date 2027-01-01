# Diễn tập nâng cấp DB: 0.16.1 (migration 0064) lên bản kế tiếp (migration 0071)

> Bản nháp cho người vận hành và Owner. Chạy ngày 01/01/2027 trên máy cục bộ, PostgreSQL 16.16, dữ liệu giả.
> Bản cũ: `2cbc5daa`. Bản mới: `5633337e` (đỉnh chuỗi PR đang chờ, chưa merge đủ vào `main`).

## 1. Kết luận

1. **Nâng cấp chạy được, không cần dừng dịch vụ.** Cả 7 migration chạy xong trong 2 đến 5 giây. Khi có tải, yêu cầu chậm nhất mất dưới 1 giây và không có lỗi nào.
2. **Không chạy migration khi có giao dịch dài đang mở**, ví dụ một `pg_dump` khác. Migration không đặt `lock_timeout`, nên nó chờ và các thao tác ghi xếp hàng phía sau cũng chờ theo. Kiểm tra trước bằng lệnh ở mục 6.
3. **Muốn quay lui thì khôi phục DB từ backup, cùng lúc với container.** Owner chọn ngày 01/01/2027, theo [ROLLBACK_WITH_DB_RESTORE.md](../../operations/ROLLBACK_WITH_DB_RESTORE.md). Không chạy `migrate down`. Về kỹ thuật, 0.16.1 vẫn khởi động và báo `health/ready` 200 trên schema 0071, nhưng Owner không chấp nhận phương án chỉ đổi container.
4. **Khi bản cũ chạy trên schema mới, có một chức năng hỏng ngay:** xuất bản bản nháp tài liệu trả lỗi 500. Không mất dữ liệu.
5. **Sau khi quay lui, không phát hành lại bằng hồ sơ cũ được.** Xem mục 5, cần biết trước khi quyết định quay lui.
6. **Phải xác nhận PostgreSQL production từ 14 trở lên trước giờ deploy.** Phiên bản production chưa được ghi trong repo: `UNVERIFIED`.

## 2. Thời gian từng migration

Dữ liệu giả: 300.000 `audit_events` (136 MB), 44.000 `agent_runs` (180 MB), 50.000 `provider_usage`, 5.000 ticket với 25.000 tin nhắn, 1.200 bản nháp tài liệu ở đủ 3 trạng thái, 200 agent, 400 manifest và 400 biên nhận duyệt.

| Migration | Lần 1, không tải (ms) | Lần 2, không tải (ms) | Có tải, lần 1 (ms) | Có tải, lần 2 (ms) | Việc chính trên bảng đang có dữ liệu |
|---|---:|---:|---:|---:|---|
| 0065 niêm phong audit | 1.556 | 337 | 344 | 977 | Không, chỉ tạo bảng mới |
| 0066 xuất bản tài liệu | 454 | 346 | 369 | 857 | Thêm cột và ràng buộc vào `docs_drafts` |
| 0067 bản ghi deploy | 479 | 312 | 588 | 664 | Tạo index trên `audit_events`, khoá ghi bảng này |
| 0068 ticket và hotfix | 298 | 243 | 340 | 393 | Không, chỉ tạo bảng mới |
| 0069 xác nhận đã sửa | 531 | 387 | 515 | 565 | Thêm ràng buộc vào `support_tickets` |
| 0070 mục đích dùng AI | 448 | 196 | 358 | 380 | Kiểm tra lại toàn bộ `provider_usage` |
| 0071 lịch sử cấu hình agent | 963 | 311 | 548 | 914 | Chép cấu hình agent, thêm cột vào `agent_runs` |
| **Tổng** | **4.729** | **2.132** | **3.062** | **4.750** | |

Thời gian gồm cả bước khoá và ghi sổ của công cụ migrate. Chạy một mạch bằng `cli.js up` như `release.sh` mất 4.079 ms khi có tải. Hai lần không tải dùng cùng dữ liệu mà lệch nhau hơn 2 lần, nên số đo phụ thuộc nhiều vào đĩa.

## 3. Cái gì bị chặn và bao lâu

Trong lúc migrate, các module đã build của 0.16.1 chạy liên tục: ghi audit, nhận và kết thúc run, giữ và chốt chi phí AI. Lệnh sửa agent, tạo ticket, tạo bản nháp và đọc danh sách run dùng SQL chép từ 0.16.1. Lệnh cập nhật người dùng là SQL tự viết tương đương.

| Tình huống | Thao tác chậm nhất | Lỗi |
|---|---|---:|
| Bình thường, chạy một mạch như `release.sh` | 397 ms (ghi audit) | 0 |
| Bình thường, chạy từng migration, 2 lần | 524 ms và 980 ms | 0 |
| Có giao dịch chỉ đọc mở 12 giây (giống `pg_dump`) | 10.822 ms (tạo bản nháp tài liệu) | 0 |
| Có giao dịch ghi audit mở 12 giây | 9.501 ms (ghi audit, kết thúc run) | 0 |

- Ở tình huống bình thường, thời gian chờ khoá bảng dài nhất đo được là 326 ms (`audit_events`). Phần chậm còn lại nhiều khả năng là chờ đĩa, chưa đo riêng.
- Với giao dịch dài, thời gian chặn bằng đúng thời gian giao dịch đó còn mở. Gần như mọi thao tác ghi của API đều ghi audit, nên trường hợp `audit_events` bị chặn ảnh hưởng rộng nhất.
- API có tối đa 10 kết nối DB và chờ kết nối 5 giây. Nếu bị chặn lâu và đông người dùng, API trả 503. Đây là suy ra từ code, lần diễn tập không gây ra lỗi 503.

## 4. Bản 0.16.1 chạy trên schema 0071

`release.sh` migrate trước rồi mới đổi container, nên có một khoảng ngắn code cũ chạy trên schema mới. Nếu quay lui container, tình trạng này kéo dài.

| Kiểm tra | Kết quả |
|---|---|
| API 0.16.1 khởi động, `/health/ready` | 200, `database: ok`, `migrations: ok` |
| Worker 0.16.1 khởi động | Chạy, đăng ký được worker |
| `cli.js status` và `cli.js up` của 0.16.1 | **Từ chối**, exit 1: `applied migration 0065_audit_seals is missing from the migrations directory` |
| Test tích hợp của chính 0.16.1, chạy trên schema 0071 | 335/339 đạt (33 file chọn lọc). 3 test lỗi vì xuất bản tài liệu, xem bên dưới. 1 test lỗi sẵn vì gắn cứng tháng 12/2026, chạy trên schema cũ cũng lỗi |
| Cột `NOT NULL` mới trên bảng cũ | Chỉ có `docs_drafts.editor_user_ids`, có giá trị mặc định. Lệnh ghi cũ vẫn chạy |

API không tự migrate và không gọi kiểm tra lịch sử migration khi khởi động. Nó chỉ cần DB ở phiên bản bằng hoặc mới hơn bản của nó.

**Hỏng hoặc thay đổi khi bản cũ chạy trên schema 0071:**

- **Xuất bản bản nháp tài liệu: lỗi 500.** Trigger mới đòi bản ghi xuất bản mà code cũ không tạo. Trạng thái bản nháp giữ nguyên.
- **Rà soát bản nháp bằng code cũ vẫn chạy nhưng không có digest.** Sau khi lên lại bản mới, phải rà soát lại mới xuất bản được.
- **Xoá dữ liệu CSKH quá hạn có thể dừng giữa chừng.** Điều kiện: bản mới đã gắn ticket với hotfix, sau đó quay lui, và ticket đó đã đóng quá hạn lưu (mặc định 90 ngày, tối thiểu 30). Job báo lỗi khoá ngoại mỗi lần chạy, ticket còn lại và tin nhắn không được xoá. Chỉ xảy ra nếu ở lại bản cũ nhiều tuần.
- Run do code cũ nhận không ghi phiên bản cấu hình agent. Cột này cho phép trống.

## 5. Quay lui

**Owner chọn (01/01/2027): khôi phục DB từ backup, không chỉ quay lui container.** Làm theo [ROLLBACK_WITH_DB_RESTORE.md](../../operations/ROLLBACK_WITH_DB_RESTORE.md). Dữ liệu ghi sau lúc backup sẽ mất. Sau khi khôi phục, DB về 0064, nên các lưu ý 1 đến 4 dưới đây không áp dụng; phát hành lại vẫn cần hồ sơ mới.

Bản đầu của tài liệu này khuyến nghị chỉ quay lui container và giữ DB ở 0071. Phần dưới giữ lại để tham khảo, vì `deploy.sh` vẫn tự quay lui container khi health check lỗi, và DB ở 0071 cho tới khi khôi phục xong.

Lưu ý khi container 0.16.1 chạy trên DB 0071:

1. Dùng `deploy.sh --rollback`. **Không** chạy `release.sh` với image 0.16.1: bước migrate của nó sẽ dừng với lỗi ở mục 4.
2. Quy trình 3 bước hiện tại chưa ghi bản ghi deploy. Nếu project đã có bản ghi (chế độ gate), chạy `release deployment withdraw … rollback …` bằng **image mới**, vì image 0.16.1 không có lệnh này.
3. **Phát hành lại sau khi quay lui:** `release-prepare.sh` dừng ở bước A6 nếu manifest còn liệt kê migration đã có trong DB. Tạo hồ sơ mới với `--prev-sha` là SHA của bản vừa bị quay lui, để manifest chỉ còn migration mới.
4. **Hotfix phải tách từ bản mới**, hoặc ít nhất chứa đủ file migration 0065 đến 0071. Hotfix tách từ 0.16.1 sẽ bị chặn ở bước migrate.

### Vì sao không dùng `migrate down`

Ngay sau khi nâng cấp, chưa ai dùng tính năng mới, cả 7 bước lùi chạy sạch (dưới 100 ms mỗi bước) và số dòng của các bảng cũ không đổi. Khi đã có dữ liệu mới thì khác:

| Lùi | Khi đã có dữ liệu mới | Dữ liệu mất |
|---|---|---|
| 0071 | Từ chối nếu có agent đã sửa cấu hình, hoặc run đã gắn phiên bản | Toàn bộ lịch sử cấu hình agent |
| 0070 | Từ chối nếu đã dùng AI trả lời CSKH | Không, nếu chạy được |
| 0069 | Từ chối nếu đã có xác nhận "đã sửa" | Không, nếu chạy được |
| 0068 | Từ chối nếu đã gắn ticket với hotfix | Không, nếu chạy được |
| 0067 | **Chạy, không cảnh báo** | Lịch sử deploy |
| 0066 | **Chạy, không cảnh báo** | Hồ sơ xuất bản, người rà soát, digest |
| 0065 | **Chạy, không cảnh báo** | Chuỗi niêm phong audit |

- Chỉ cần một lần sửa cấu hình agent sau nâng cấp, kể cả bằng code cũ, là 0071 không lùi được.
- Dòng đang chặn 0071 và 0070 không xoá được bằng lệnh thường vì bảng chỉ cho ghi thêm. Muốn lùi phải tắt trigger bảo vệ, việc này không nên làm trên production.
- CLI cũng chặn `down` khi `NODE_ENV=production`.

## 6. Yêu cầu phiên bản và kiểm tra trước giờ deploy

**0065 cần PostgreSQL 14 trở lên.** Nguyên nhân là kiểu `int8multirange` (`0065_audit_seals.up.sql` dòng 9) và hàm `isempty()` trên kiểu đó (dòng 25). Multirange có từ PostgreSQL 14 ([ghi chú phát hành](https://www.postgresql.org/docs/release/14.0/)). Các migration 0066 đến 0071 không dùng kiểu này.

Lúc diễn tập, `release-prepare.sh` và `release.sh` chưa kiểm tra phiên bản server; PR #536 (OPS-PGCHECK-1) thêm kiểm tra này ở bước 1 và chặn giao dịch dài ở bước 3. Trên PostgreSQL 13, 0065 sẽ lỗi ngay, DB giữ ở 0064 và container cũ vẫn chạy (suy ra từ code, chưa chạy thử trên 13).

Người vận hành chạy trước giờ deploy, chỉ đọc:

```sql
-- Phải từ 140000 trở lên
SHOW server_version_num;

-- Phải không có dòng nào. Có dòng thì chờ giao dịch đó xong rồi mới deploy
SELECT pid, application_name, state, now() - xact_start AS dang_mo
  FROM pg_stat_activity
 WHERE datname = current_database() AND xact_start < now() - interval '5 seconds'
   AND pid <> pg_backend_pid();
```

Không để lịch backup riêng trùng khung deploy. Bản backup trong `release.sh` không gây vấn đề vì nó xong trước khi migrate.

Nếu `release.sh` báo `MIGRATE_FAILED`, kiểm tra migration cuối trong `schema_migrations`. Mỗi migration có giao dịch riêng, nên DB có thể dừng ở giữa, ví dụ 0068. Container cũ vẫn chạy, nhưng DB có thể đã lên một phần.

## 7. Giới hạn của lần diễn tập

- Máy cục bộ dùng chung, đĩa chậm. Số đo cho biết cỡ độ lớn, không phải dự báo cho production.
- Dữ liệu giả. Số dòng thật của production: `UNVERIFIED`. Bảng `audit_events` lớn gấp nhiều lần thì 0067 chặn ghi lâu hơn tương ứng.
- Tải thử có 8 luồng song song, không phải lưu lượng thật.
- Không chạy Docker, `release.sh`, `deploy.sh` hay image thật. Kết quả quay lui container dựa trên code 0.16.1 build từ nguồn: quay lui bằng image thật là `UNVERIFIED`.
- Chưa chạy hết bộ test của 0.16.1. Một nhóm test DB (hotfix, release train, biên nhận duyệt và vài nhóm khác) quá thời gian 280 giây, chưa có kết quả: `UNVERIFIED`.
- Bước A6 được thử bằng cách chạy riêng đoạn lệnh đó với phiên bản DB giả lập.
- Worker từ xa bản cũ nói chuyện với API bản mới: `UNVERIFIED`, ngoài phạm vi.
- Schema dựa trên đỉnh chuỗi PR đang chờ. Nếu migration đổi trước khi merge, phải chạy lại.

## Owner cần kiểm tra

- [ ] Phiên bản PostgreSQL production từ 14 trở lên.
- [ ] Không có backup hoặc giao dịch dài trùng khung deploy.
- [x] Phương án quay lui: khôi phục DB từ backup (Owner chọn 01/01/2027), theo [ROLLBACK_WITH_DB_RESTORE.md](../../operations/ROLLBACK_WITH_DB_RESTORE.md).
- [ ] Đủ dung lượng đĩa cho hai DB và hai bản backup.
