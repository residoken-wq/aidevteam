export interface GuideStep {
  order: number;
  id: string;
  title: string;
  action: string;
  why: string;
  href: string;
  actionLabel: string;
}

export interface GuideGlossaryItem {
  term: string;
  definition: string;
}

export interface GuideFaqItem {
  id: string;
  question: string;
  answer: string;
}

export const GUIDE_STEPS: readonly GuideStep[] = [
  {
    order: 1,
    id: "project",
    title: "Tạo dự án",
    action: "Mở trang Dự án, nhập tên và slug để tạo không gian làm việc cho sản phẩm của bạn.",
    why: "Mọi task, repo GitHub và lượt chạy đều được gom theo từng dự án để dễ theo dõi và phân quyền.",
    href: "/projects",
    actionLabel: "Đi tới Dự án",
  },
  {
    order: 2,
    id: "agent",
    title: "Tạo agent từ mẫu",
    action: "Mở trang Agent và chọn một mẫu vai trò có sẵn (ví dụ lập trình viên hoặc kiểm thử).",
    why: "Agent định nghĩa vai trò, hướng dẫn làm việc và tài khoản provider sẽ được dùng khi nhận task.",
    href: "/agents",
    actionLabel: "Đi tới Agent",
  },
  {
    order: 3,
    id: "worker",
    title: "Tạo worker và kết nối",
    action: "Tạo worker trên trang Worker, rồi mở panel \"Hướng dẫn kết nối\" để copy cấu hình chạy trên máy hoặc server.",
    why: "Worker là tiến trình thực thi thực tế; phải có worker đang kết nối thì hệ thống mới chạy được task.",
    href: "/workers",
    actionLabel: "Đi tới Worker",
  },
  {
    order: 4,
    id: "github",
    title: "Gắn repo GitHub",
    action: "Mở dự án vừa tạo, vào tab GitHub để xem hoặc liên kết repository (hiện do quản trị viên thực hiện).",
    why: "Worker code thật cần biết repository đích để đọc mã nguồn và tạo nhánh làm việc cho từng task.",
    href: "/projects",
    actionLabel: "Mở danh sách Dự án",
  },
  {
    order: 5,
    id: "task",
    title: "Tạo task từ mẫu, điền file được phép sửa",
    action: "Vào tab Task của dự án, chọn mẫu task phù hợp và liệt kê rõ các file có sẵn được phép chỉnh sửa.",
    why: "Hợp đồng task giới hạn phạm vi sửa đổi giúp agent làm đúng việc và tránh đụng nhầm mã nguồn khác.",
    href: "/projects",
    actionLabel: "Chọn Dự án để tạo Task",
  },
  {
    order: 6,
    id: "run-review",
    title: "Giao cho worker, theo dõi lượt chạy, review kết quả",
    action: "Giao task cho worker từ trang chi tiết task, theo dõi tiến trình tại Lượt chạy và kiểm tra thay đổi trước khi duyệt.",
    why: "Bạn luôn nắm quyền kiểm soát: xem log thực thi, kiểm tra diff và quyết định duyệt release hay yêu cầu sửa lại.",
    href: "/runs",
    actionLabel: "Xem Lượt chạy",
  },
];

export const GUIDE_GLOSSARY: readonly GuideGlossaryItem[] = [
  {
    term: "Dự án",
    definition:
      "Không gian gom nhóm mã nguồn, repository GitHub, danh sách task và lịch sử thực thi của một sản phẩm.",
  },
  {
    term: "Task",
    definition:
      "Một đầu việc cụ thể cần hoàn thành (ví dụ sửa lỗi hoặc thêm tính năng nhỏ), đi qua các trạng thái từ Cần làm tới Hoàn thành.",
  },
  {
    term: "Hợp đồng task",
    definition:
      "Bản mô tả ràng buộc của task gồm mục tiêu, tiêu chí nghiệm thu và danh sách file được phép sửa để agent không đi quá phạm vi.",
  },
  {
    term: "Agent",
    definition:
      "Hồ sơ nhân sự AI có vai trò, chỉ dẫn riêng và gắn với một tài khoản provider để thực hiện task được giao.",
  },
  {
    term: "Tài khoản provider",
    definition:
      "Cấu hình kết nối tới nhà cung cấp mô hình AI (API key hoặc giấy phép đã được duyệt) dùng cho các agent trong tổ chức.",
  },
  {
    term: "Worker (mock / remote_coding)",
    definition:
      "Tiến trình chạy việc: worker mock dùng để thử nghiệm nhanh không sửa repo thật, còn worker remote_coding chạy trên máy ngoài để sửa mã nguồn thật.",
  },
  {
    term: "Lượt chạy",
    definition:
      "Một lần worker nhận task và thực thi từ đầu đến cuối, lưu lại trạng thái, thời gian và log để bạn kiểm tra.",
  },
  {
    term: "Duyệt release",
    definition:
      "Bước kiểm tra cuối cùng do con người thực hiện để xác nhận kết quả đạt yêu cầu trước khi phát hành.",
  },
];

export const GUIDE_FAQS: readonly GuideFaqItem[] = [
  {
    id: "dispatch-locked",
    question: "Vì sao nút Giao việc bị khoá?",
    answer:
      "Nút Giao việc sẽ bị khoá nếu chưa có worker sẵn sàng, task không ở trạng thái Cần làm hoặc Đang làm, hoặc bạn đang dùng worker code thật nhưng task chưa có hợp đồng hợp lệ.",
  },
  {
    id: "allowed-files",
    question: "Agent sửa được file nào?",
    answer:
      "Agent chỉ được phép chỉnh sửa các file có sẵn khớp với mục File được phép sửa trong hợp đồng task; hệ thống không cho phép tự ý tạo mới hoặc xoá file ngoài phạm vi đó.",
  },
  {
    id: "run-failed",
    question: "Lượt chạy thất bại thì làm gì?",
    answer:
      "Hãy mở trang chi tiết Lượt chạy để xem lý do lỗi và log thực thi, sau đó cập nhật lại mô tả hoặc hợp đồng task cho rõ ràng hơn rồi giao lại cho worker.",
  },
  {
    id: "auto-merge-deploy",
    question: "Agent có tự merge hoặc deploy không?",
    answer:
      "Không. Agent chỉ tạo đề xuất thay đổi trong phạm vi task; con người luôn là người review kết quả và thực hiện bước duyệt release.",
  },
];
