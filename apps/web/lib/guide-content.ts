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
    why: "Mọi task, repo GitHub, hợp đồng và lượt chạy đều được gom theo từng dự án để dễ theo dõi và phân quyền.",
    href: "/projects",
    actionLabel: "Đi tới Dự án",
  },
  {
    order: 2,
    id: "github",
    title: "Gắn repo GitHub",
    action:
      "Mở dự án vừa tạo, vào tab GitHub rồi dùng khối Gắn repo để chọn repository. Nếu đã cấp quyền GitHub App trên GitHub mà chưa thấy repo, bấm nút Đồng bộ từ GitHub.",
    why: "Worker code thật cần biết repository đích để đọc mã nguồn và tạo nhánh làm việc cho từng task.",
    href: "/projects",
    actionLabel: "Mở danh sách Dự án",
  },
  {
    order: 3,
    id: "task-template",
    title: "Tạo task từ mẫu",
    action:
      "Vào tab Task của dự án và chọn mẫu phù hợp như Sửa lỗi, Tính năng nhỏ hoặc Tính năng lớn (có sẵn câu hỏi gợi ý về phân quyền, dữ liệu cá nhân, migration, test và hiệu năng).",
    why: "Dùng mẫu giúp không bỏ sót thông tin quan trọng; với Tính năng lớn, bạn nên tách nhỏ nếu phạm vi quá rộng.",
    href: "/projects",
    actionLabel: "Chọn Dự án để tạo Task",
  },
  {
    order: 4,
    id: "contract",
    title: "Viết hợp đồng task tốt",
    action:
      "Soạn hợp đồng với tiêu chí nghiệm thu (AC) cụ thể (ít nhất 3 AC, thay các câu mẫu chung bằng điều kiện kiểm chứng được), liệt kê rõ file được phép sửa và thêm lệnh test (ví dụ pnpm test).",
    why: "Hệ thống sẽ hiện cảnh báo vàng nếu thiếu giới hạn file, ít hơn 3 AC, AC trùng câu mẫu, thiếu lệnh test hoặc có dấu hiệu thu thập dữ liệu cá nhân mà chưa ghi rõ lưu trữ/quyền truy cập.",
    href: "/projects",
    actionLabel: "Mở Dự án để soạn Hợp đồng",
  },
  {
    order: 5,
    id: "approve-contract",
    title: "Duyệt hợp đồng",
    action:
      "Vào tab Hợp đồng của dự án, lọc theo Chờ duyệt, Đã đổi sau khi duyệt, Đã duyệt hoặc Chưa có hợp đồng; kiểm tra các cảnh báo vàng (nếu có) rồi bấm Duyệt cho từng hợp đồng.",
    why: "Chỉ hợp đồng đã duyệt (và chưa bị sửa đổi sau khi duyệt) mới đủ điều kiện để giao task cho worker code thật.",
    href: "/projects",
    actionLabel: "Đi tới Dự án duyệt Hợp đồng",
  },
  {
    order: 6,
    id: "dispatch-worker",
    title: "Chuẩn bị agent, worker và giao việc",
    action:
      "Đảm bảo đã có agent và worker đang kết nối (tại trang Agent và Worker), sau đó mở chi tiết task để giao việc cho worker thực thi.",
    why: "Worker là tiến trình chạy thực tế; phải có worker sẵn sàng và hợp đồng hợp lệ thì nút Giao việc mới mở.",
    href: "/workers",
    actionLabel: "Đi tới Worker",
  },
  {
    order: 7,
    id: "run-patch",
    title: "Xem lượt chạy và patch đề xuất",
    action:
      "Mở trang Lượt chạy để theo dõi trạng thái, log chi tiết và xem phần Patch agent đề xuất; dùng nút Sao chép patch hoặc Tải file .patch để kiểm tra và áp dụng thử.",
    why: "Bạn luôn kiểm soát thay đổi trước khi áp dụng hoặc duyệt release, hạn chế rủi ro sửa nhầm mã nguồn.",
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
  {
    term: "Hợp đồng đã đổi sau khi duyệt",
    definition:
      "Trạng thái hợp đồng bị chỉnh sửa sau lần duyệt trước đó (hiển thị nhãn Đã đổi sau khi duyệt trong tab Hợp đồng); cần xem lại thay đổi và bấm Duyệt lại trước khi giao việc.",
  },
  {
    term: "Patch đề xuất",
    definition:
      "Phần Patch agent đề xuất trên trang chi tiết Lượt chạy, chứa diff thay đổi do agent tạo kèm nút Sao chép patch và Tải file .patch để người dùng kiểm tra và áp dụng thủ công.",
  },
  {
    term: "Đồng bộ từ GitHub",
    definition:
      "Nút trong tab GitHub của dự án giúp cập nhật lại danh sách repository từ GitHub App khi bạn đã cấp quyền repo trên GitHub nhưng repo chưa hiện ở khối Gắn repo.",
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
  {
    id: "github-sync-missing-repo",
    question: "Đã cấp quyền GitHub App cho repo mà không thấy repo để gắn?",
    answer:
      "Vào tab GitHub của dự án và bấm nút Đồng bộ từ GitHub (thao tác này cần quyền quản trị tổ chức). Nếu hệ thống báo GitHub App chưa được cấu hình, hãy liên hệ người vận hành để kiểm tra cấu hình.",
  },
  {
    id: "good-acceptance-criteria",
    question: "Viết tiêu chí nghiệm thu thế nào cho đủ?",
    answer:
      "Hãy viết tiêu chí cụ thể, kiểm chứng được thay vì câu chung chung. Ví dụ với tính năng thêm bộ lọc ngày cho báo cáo — SAI: \"Bộ lọc hoạt động tốt\". ĐÚNG: \"Chọn khoảng ngày hợp lệ lọc đúng dữ liệu theo ngày tạo; ngày bắt đầu lớn hơn ngày kết thúc hiển thị lỗi rõ ràng; người dùng chưa đăng nhập nhận mã 401; có test tự động cho cả trường hợp hợp lệ và lỗi\".",
  },
  {
    id: "personal-data-contract",
    question: "Tính năng có thu thập dữ liệu cá nhân thì cần ghi gì trong hợp đồng?",
    answer:
      "Cần ghi rõ loại dữ liệu thu thập, thời gian lưu trữ, ai được quyền xem và có cần người dùng đồng ý trước hay không. Phần yêu cầu pháp lý liên quan phải do người phụ trách xác nhận trước khi duyệt hợp đồng.",
  },
  {
    id: "contract-reapproval-on-edit",
    question: "Vì sao hợp đồng đã duyệt lại về Chờ duyệt?",
    answer:
      "Sửa nội dung hợp đồng sẽ tự huỷ duyệt để đảm bảo agent chỉ chạy đúng bản đã được người duyệt; hãy duyệt lại ở tab Hợp đồng.",
  },
];
