# Hướng dẫn Pipeline Video Tài liệu Cục bộ (`P9-04A`)

> **Trạng thái:** Đã triển khai phần ghép ảnh → video + phụ đề soft-sub cục bộ (`P9-04A`). **Chưa tích hợp TTS**, không gọi mạng, không dùng dịch vụ ngoài.
> Script: [`scripts/doc-video/build-video.mjs`](../../scripts/doc-video/build-video.mjs)
> Plan mẫu: [`scripts/doc-video/sample-plan.json`](../../scripts/doc-video/sample-plan.json)
> Bộ test: [`scripts/doc-video/build-video.test.mjs`](../../scripts/doc-video/build-video.test.mjs)
> Tham chiếu: [`DOC_CAPTURE_PLAN.md`](./DOC_CAPTURE_PLAN.md) (`P9-03`), [`DOC_ARTIFACTS.md`](./DOC_ARTIFACTS.md) (`P9-05`)

---

## 1. Phạm vi `P9-04A`

`P9-04A` chuyển danh sách ảnh chụp màn hình (đã qua bước capture/mask dữ liệu nhạy cảm ở `P9-03`) thành video hướng dẫn kèm phụ đề mềm:

- Đọc file plan JSON chứa danh sách cảnh (`image`, `duration_s`, `caption`).
- Sinh tệp phụ đề chuẩn SubRip (`subtitles.srt`) tính mốc thời gian tích luỹ từ `duration_s` của từng cảnh.
- Gọi `ffmpeg` cục bộ qua `child_process.spawn` với `argv` dạng mảng (`shell: false`), ghép ảnh theo thời lượng thành `video.mp4` (`libx264`, `yuv420p`) và gắn phụ đề dạng **soft-sub (`mov_text`)** — không burn-in để tránh phụ thuộc font chữ của hệ điều hành.
- Sinh `manifest.json` ghi `sha256` của file plan, từng ảnh đầu vào, các tệp đầu ra (`subtitles.srt`, `video.mp4`), và phiên bản `ffmpeg` đã dùng.

---

## 2. Cách chạy

### 2.1 Yêu cầu môi trường

- Node.js `>= 24` (không thêm dependency npm ngoài stdlib).
- `ffmpeg` có sẵn trên `PATH` (hoặc truyền đường dẫn qua `--ffmpeg <path>`). Đã kiểm chứng trên `ffmpeg 8.1.1`.

### 2.2 Cú pháp lệnh

```bash
node scripts/doc-video/build-video.mjs \
  --plan <duong-dan/plan.json> \
  --out <thu-muc-dau-ra> \
  --release-version <X.Y.Z> \
  --release-sha <40-hex> \
  [--ffmpeg <path-toi-ffmpeg>] \
  [--force]
```

| Tham số | Bắt buộc | Mặc định | Mô tả |
|---|---|---|---|
| `--plan <file.json>` | Có | — | File JSON mô tả danh sách cảnh. Đường dẫn ảnh trong plan phải nằm tương đối trong thư mục chứa file plan. |
| `--out <dir>` | Có | — | Thư mục đầu ra chứa `subtitles.srt`, `video.mp4`, `manifest.json`. Mặc định từ chối ghi đè nếu thư mục đã có dữ liệu. |
| `--release-version <X.Y.Z>` | Có | — | Release mà video này mô tả. Phải trùng với release trong manifest ảnh (`P9-07C`). |
| `--release-sha <40-hex>` | Có | — | SHA đầy đủ của release, chữ thường. Phải trùng với manifest ảnh. |
| `--ffmpeg <path>` | Không | `ffmpeg` | Đường dẫn tới binary `ffmpeg`. |
| `--force` | Không | `false` | Cho phép ghi đè nếu `--out` đã tồn tại và không rỗng. |

Ghép từ thư mục ảnh do `run-capture.mjs` tạo ra (cách dùng thường ngày):

```bash
node scripts/doc-video/assemble-from-capture.mjs \
  --plan scripts/doc-video/plans/getting-started.json \
  --capture-dir <thu-muc-anh> \
  --out <thu-muc-dau-ra> \
  --release-version <X.Y.Z> \
  --release-sha <40-hex>
```

**Đối chiếu release (`P9-07C`).** Thư mục ảnh phải có `manifest.json` của `run-capture.mjs` (với `build-video.mjs`, đó là thư mục chứa file plan). Script dừng với exit `2`, không gọi `ffmpeg` và không tạo `--out`, khi:

- không có manifest, hoặc manifest/ảnh thiếu `release_version` hay `release_sha`;
- manifest hoặc **bất kỳ** ảnh nào trong manifest thuộc release khác giá trị yêu cầu, kể cả ảnh không dùng trong video;
- ảnh trong plan không có trong manifest, hoặc `sha256` không khớp (ảnh bị thay sau khi chụp);
- manifest không ghi `release_source: "operator_supplied"` và `release_verified: false`.

Ảnh chụp trước `P9-07C` không có `release_sha` nên bị từ chối; phải chụp lại.

### 2.3 Định dạng file plan JSON

```json
{
  "plan_id": "sample-doc-video",
  "scenes": [
    {
      "image": "scene-01.png",
      "duration_s": 1.5,
      "caption": "Step 1: Open the seeded Control Center dashboard."
    }
  ]
}
```

### 2.4 Đầu ra trong `--out`

- `subtitles.srt`: tệp phụ đề UTF-8 (thời gian `HH:MM:SS,mmm --> HH:MM:SS,mmm`, escape ký tự điều khiển, dòng trống, `&`, `<`, `>`).
- `video.mp4`: video H.264 (`yuv420p`, `30 fps`, `+faststart`) kèm track phụ đề mềm `mov_text`.
- `manifest.json`: chứa `release_version`, `release_sha`, `release_source`, `release_verified` (luôn `false`: giá trị do người chạy khai, chưa đối chiếu với app), `capture_manifest.sha256`, `plan.sha256`, `ffmpeg.version`, danh sách `inputs[].sha256`, `outputs.subtitles.sha256`, `outputs.video.sha256`, và `total_duration_s`.

---

## 3. Lệnh test riêng (không sửa `package.json`)

> `package.json` thuộc danh sách loại trừ nên không thêm script mới vào `package.json`. Chạy trực tiếp bằng `node --test`:

```bash
node --test scripts/doc-video/build-video.test.mjs
```

Hành vi bộ test:
- Các test đơn vị (định dạng/thời gian SRT, escape phụ đề, argv không shell, chặn path traversal, giới hạn timeout/stderr, chống ghi đè) sử dụng `ffmpeg` giả và **luôn chạy** kể cả trên CI không cài `ffmpeg`.
- Test round-trip với `ffmpeg` + `ffprobe` thật (xác nhận có đúng `1` stream `video` và `1` stream `subtitle` `mov_text`) tự động chạy khi máy có `ffmpeg` & `ffprobe` trên `PATH`, và tự động skip khi CI không có.
- `scripts/doc-video/sample-plan.json` tham chiếu 3 ảnh PNG giả (`scene-01.png`..`scene-03.png`) do test tự sinh vào thư mục tạm khi chạy; không commit ảnh hay dữ liệu thật vào repo.

---

## 4. Giới hạn và ràng buộc an toàn

| Ràng buộc | Giá trị / Hành vi | Ghi chú |
|---|---|---|
| Kích thước file plan | Tối đa `512 KiB` | Vượt ngưỡng trả exit `2`. |
| Số cảnh (`scenes`) | `1 .. 200` cảnh | Vượt ngưỡng trả exit `2`. |
| Thời lượng mỗi cảnh (`duration_s`) | `0.5 .. 60` giây | Số hữu hạn; ngoài khoảng trả exit `2`. |
| Nội dung `caption` | Không rỗng sau trim, tối đa `200` ký tự | Không chứa byte null `\u0000`; được sanitize & escape chuẩn SRT. |
| Đường dẫn ảnh (`image`) | Tương đối, nằm trong thư mục chứa file plan | Chặn `..`, đường dẫn tuyệt đối (POSIX/Windows), và symlink trỏ ra ngoài thư mục plan (exit `2`). |
| Thực thi `ffmpeg` | `child_process.spawn` với `shell: false` | Không bao giờ gọi qua shell. |
| Timeout & bộ nhớ `stderr` | Mặc định `120_000 ms` timeout, `256 KiB` cap cho `stderr` | Quá hạn gửi `SIGTERM` rồi `SIGKILL` và trả exit `1`. |
| Chống ghi đè `--out` | Từ chối thư mục không rỗng khi thiếu `--force` | Trả exit `1`, giữ nguyên tệp hiện có. |
| TTS & mạng | Không có | Không gọi mạng, không gắn TTS provider ở bước này. |

---

## 5. Việc còn chờ Owner quyết định (`P9-04B` / tích hợp tiếp theo)

Trước khi triển khai phần thuyết minh (TTS) và lưu trữ video phát hành, cần Owner chốt:

1. **TTS provider & mô hình xử lý:** Chọn engine TTS cục bộ/offline (ví dụ Piper/Coqui chạy trong container cách ly không mạng) hay dịch vụ ngoài (chỉ định provider cụ thể và phạm vi dữ liệu được phép gửi — lưu ý tuân thủ `PROVIDER_COMPLIANCE.md` và không gửi dữ liệu thật).
2. **Giọng đọc & ngôn ngữ mặc định:** Chọn giọng đọc chuẩn (`vi` / `en`), tốc độ đọc, và quy tắc xử lý khi thời lượng audio TTS dài hơn `duration_s` của cảnh (tự kéo dài cảnh hay cắt/cảnh báo).
3. **Nơi lưu video đầu ra (artifact storage):** Xác nhận lưu `video.mp4` + `subtitles.srt` + `manifest.json` lên GitHub Release asset gắn với hồ sơ `P9-05` (`D-2026-12-20-14`, Q3 = A) hay object storage riêng, cùng giới hạn dung lượng tệp tối đa cho mỗi bản phát hành.
