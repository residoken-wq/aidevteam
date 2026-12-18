import type { RunStatus } from "@aidevteam/contracts";

export type RunStatusTone = "info" | "success" | "warning" | "danger" | "neutral";

export interface RunStatusMeta {
  code: string;
  label: string;
  tone: RunStatusTone;
  hint: string;
}

export interface RunErrorMeta {
  code: string;
  message: string;
  suggestion: string;
  isKnown: boolean;
}

const RUN_STATUS_MAP: Record<RunStatus, Omit<RunStatusMeta, "code">> = {
  QUEUED: {
    label: "Đang chờ worker",
    tone: "info",
    hint: "Lượt chạy đang nằm trong hàng đợi, chờ worker nhận việc.",
  },
  RUNNING: {
    label: "Đang chạy",
    tone: "info",
    hint: "Worker đang thực thi lượt chạy.",
  },
  SUCCEEDED: {
    label: "Thành công",
    tone: "success",
    hint: "Worker đã hoàn thành lượt chạy.",
  },
  FAILED: {
    label: "Thất bại",
    tone: "danger",
    hint: "Lượt chạy kết thúc với lỗi.",
  },
  CANCELLED: {
    label: "Đã huỷ",
    tone: "neutral",
    hint: "Lượt chạy đã bị huỷ trước khi hoàn tất.",
  },
  INTERRUPTED: {
    label: "Bị gián đoạn",
    tone: "warning",
    hint: "Lượt chạy bị gián đoạn giữa chừng (worker mất kết nối hoặc khởi động lại).",
  },
};

const RUN_ERROR_MAP: Record<string, Omit<RunErrorMeta, "code" | "isKnown">> = {
  no_allowed_paths: {
    message: "Hợp đồng chưa khai báo file nào được phép sửa.",
    suggestion: "Kiểm tra mục File được phép sửa trong hợp đồng.",
  },
  no_matching_files: {
    message: "Không tìm thấy file nào trong repo khớp với phạm vi hợp đồng.",
    suggestion: "Kiểm tra mục File được phép sửa trong hợp đồng.",
  },
  too_many_files: {
    message: "Số lượng file khớp phạm vi hợp đồng vượt quá giới hạn cho phép.",
    suggestion: "Thu hẹp mục File được phép sửa trong hợp đồng để giảm số file.",
  },
  contract_not_approved: {
    message: "Hợp đồng chưa được duyệt hoặc đã thay đổi sau khi duyệt.",
    suggestion: "Vào trang hợp đồng để kiểm tra và duyệt lại hợp đồng.",
  },
  timeout: {
    message: "Lượt chạy vượt quá thời gian thực thi cho phép.",
    suggestion: "Thử giao lại lượt chạy hoặc chia nhỏ phạm vi công việc trong hợp đồng.",
  },
  interrupted: {
    message: "Lượt chạy bị gián đoạn khi worker dừng hoặc mất kết nối.",
    suggestion: "Kiểm tra trạng thái worker rồi giao lại lượt chạy.",
  },
  lease_expired: {
    message: "Worker không gia hạn được phiên giữ việc kịp thời.",
    suggestion: "Kiểm tra worker có đang quá tải hoặc mất kết nối không, sau đó giao lại.",
  },
  runner_error: {
    message: "Runner gặp lỗi kỹ thuật khi thực thi.",
    suggestion: "Mở Log chi tiết bên dưới để xem nguyên nhân và thử giao lại.",
  },
  invalid_output: {
    message: "Kết quả trả về từ agent không đúng định dạng quy định.",
    suggestion: "Kiểm tra Log chi tiết bên dưới hoặc thử giao lại lượt chạy.",
  },
  run_failed: {
    message: "Agent báo lượt chạy thất bại.",
    suggestion: "Xem kết quả tóm tắt và Log chi tiết bên dưới để biết lý do.",
  },
  tests_failed: {
    message: "Các lệnh kiểm thử trong hợp đồng chạy thất bại.",
    suggestion: "Mở Log chi tiết để xem test nào lỗi, hoặc kiểm tra lại lệnh test trong hợp đồng.",
  },
  tests_sandbox_acl_failed: {
    message: "Sandbox kiểm thử từ chối quyền thực thi lệnh.",
    suggestion: "Kiểm tra cấu hình sandbox hoặc lệnh kiểm thử trong hợp đồng.",
  },
  commit_failed: {
    message: "Không thể tạo commit trên nhánh làm việc.",
    suggestion: "Kiểm tra nhánh hoặc workspace có xung đột không rồi giao lại.",
  },
  branch_exists: {
    message: "Nhánh làm việc của lượt chạy đã tồn tại.",
    suggestion: "Kiểm tra nhánh trên repo hoặc liên hệ người vận hành trước khi giao lại.",
  },
  base_ref_not_found: {
    message: "Không tìm thấy nhánh gốc (base ref) trong repository.",
    suggestion: "Kiểm tra cấu hình nhánh mặc định của dự án.",
  },
  run_not_found: {
    message: "Không tìm thấy dữ liệu lượt chạy khi thực thi.",
    suggestion: "Thử giao lại một lượt chạy mới từ trang task.",
  },
};

export function getRunStatusMeta(status: RunStatus | string): RunStatusMeta {
  const known = RUN_STATUS_MAP[status as RunStatus];
  if (known) {
    return { code: status, ...known };
  }
  return {
    code: status,
    label: status,
    tone: "neutral",
    hint: "Trạng thái lượt chạy chưa xác định.",
  };
}

export function runStatusBadgeClass(tone: RunStatusTone): string {
  return `badge badge-${tone}`;
}

export function getRunErrorMeta(errorCode: string): RunErrorMeta {
  const known = RUN_ERROR_MAP[errorCode];
  if (known) {
    return {
      code: errorCode,
      ...known,
      isKnown: true,
    };
  }
  return {
    code: errorCode,
    message: errorCode,
    suggestion: "Mở Log chi tiết bên dưới để xem thêm thông tin.",
    isKnown: false,
  };
}
