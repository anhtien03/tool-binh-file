import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PkIcon } from './PrintKitUI';

const GUIDE_GROUPS = [
  {
    id: 'start',
    label: '1. BẮT ĐẦU',
    defaultOpen: true,
    articleIds: ['quick-start', 'overview', 'file-prep'],
  },
  {
    id: 'sticker',
    label: '2. BÙ XÉN & BÌNH TEM BẾ',
    defaultOpen: true,
    articleIds: ['bleed-contour', 'sticker-impose', 'pair-export'],
  },
  {
    id: 'impose',
    label: '3. BÌNH CẮT XÉN & BÌNH SÁCH',
    defaultOpen: false,
    articleIds: ['cut-trim', 'booklet'],
  },
  {
    id: 'advanced',
    label: '4. VDP, KHUÔN HỘP 3D & MẸO NHANH',
    defaultOpen: false,
    articleIds: ['vdp-numbering', 'dieline-3d', 'tips-troubleshoot'],
  },
];

const GUIDE_ARTICLES = {
  'quick-start': {
    id: 'quick-start',
    groupLabel: 'Bắt đầu',
    title: 'Hướng dẫn nhanh PrintKit trong 5 bước',
    updatedAt: 'V5.3.2',
    ctaStudio: 'bleed',
    ctaLabel: 'Mở Bù xén & Tạo đường cắt',
    intro:
      'PrintKit chia quy trình chế bản thành các khu làm việc rõ ràng: Bù xén & Bình Tem Bế cho decal, Bình Cắt Xén cho ấn phẩm xén thẳng, Bình Sách cho ấn phẩm đóng quyển và Khuôn Bế 3D cho bao bì. Toàn bộ xử lý diễn ra trực tiếp tại máy, giữ nguyên vector CMYK.',
    sections: [
      {
        id: 'sec-sticker',
        heading: 'Bù xén & Bình Tem Bế: tem decal, sticker, nhãn bế hình',
        steps: [
          {
            lead: 'Mở file thiết kế',
            body: 'Vào mục Bù xén - Tạo đường cắt, kéo thả file PDF hoặc ảnh PNG/JPG (1 tem hoặc tờ ghép nhiều tem).',
            linkArticle: 'bleed-contour',
            linkLabel: 'Chi tiết Bù xén',
          },
          {
            lead: 'Kiểm tra đường bế & tràn nền (Bleed)',
            body: 'PrintKit tự nhận diện đường bế vector gốc hoặc dò biên Bézier High Detail, tự bù nền theo màu mép tem (mặc định +1.5 đến +2.0 mm).',
          },
          {
            lead: 'Chuyển sang Bình Tem Bế',
            body: 'Bấm "Bình bài Bế Tem" (hoặc "Bình lồng ghép tự do" cho nhiều mẫu khác kích thước). Đường Bézier gốc được giữ nguyên 100%.',
            linkArticle: 'sticker-impose',
            linkLabel: 'Xem kiểu xếp tem',
          },
          {
            lead: 'Chọn khổ giấy, kiểu xếp & boong máy cắt',
            body: 'Chọn khổ giấy (320×330, 330×390, 325×430...), chọn kiểu xếp Tối ưu / Tổ ong / Lồng khớp True-Shape và chọn profile boong (Graphtec ARMS, Avitech, Boong tròn 5mm).',
          },
          {
            lead: 'Soi cặp IN | BẾ và xuất file sản xuất',
            body: 'Bật chế độ xem IN | BẾ hoặc Chồng lớp để kiểm tra độ khớp 0.000 mm, sau đó xuất File IN (.PDF) sạch và File Khuôn Bế (.AI phân lớp kts_vn / Graphtec).',
            linkArticle: 'pair-export',
            linkLabel: 'Chi tiết xuất cặp IN/BẾ',
          },
        ],
      },
      {
        id: 'sec-cut',
        heading: 'Bình Cắt Xén: namecard, tờ rơi, voucher, thẻ treo',
        steps: [
          {
            lead: 'Mở file PDF cần bình',
            body: 'Bấm "Mở file PDF" trên thanh tiêu đề hoặc kéo thả trực tiếp vào bàn vẽ, chọn công cụ Bình Cắt Xén.',
          },
          {
            lead: 'Chọn nhanh preset hoặc kích thước thành phẩm',
            body: 'Dùng nút 1 chạm Bình nhanh R4, Lưới Namecard 90×54, Tờ rơi A5, Voucher 70×180 hoặc nhập kích thước tùy chỉnh.',
            linkArticle: 'cut-trim',
            linkLabel: 'Xem Bình Cắt Xén',
          },
          {
            lead: 'Thiết lập 2 mặt & trở tờ',
            body: 'Chọn 1 Mặt (Simplex), 2 Mặt Trở nhíp (Work & Turn), Trở đít (Work & Tumble) hoặc Sheetwise (xuất riêng 2 kẽm Mặt trước / Mặt sau).',
          },
          {
            lead: 'Chỉnh bleed, rãnh cắt & dấu xén',
            body: 'Đặt Bleed (1.5–2 mm), rãnh cắt (Gutter) và kiểu dấu xén (1 dao / 2 dao) theo máy xén tại xưởng.',
          },
          {
            lead: 'Xuất PDF Bình Bài chuẩn CMYK',
            body: 'Bấm "Xuất PDF In" trên thanh trên cùng hoặc cuối bảng thông số — file giữ nguyên vector và hệ màu gốc.',
          },
        ],
      },
      {
        id: 'sec-book',
        heading: 'Bình Sách & Catalog: đóng ghim, keo gáy, khâu chỉ',
        steps: [
          {
            lead: 'Nạp file PDF ruột sách',
            body: 'Mở file PDF nhiều trang và chọn mục Bình Sách & Tạp chí ở menu bên phải.',
          },
          {
            lead: 'Chọn kiểu đóng sách',
            body: 'Chọn Bấm kim giữa (tự bù Creep theo độ dày giấy), Đóng keo gáy / Khâu chỉ chia tép (4/8/16/32 trang/tép), Gáy xoắn Wire-O hoặc Zine 8 trang.',
            linkArticle: 'booklet',
            linkLabel: 'Chi tiết Bình Sách',
          },
          {
            lead: 'Tính độ dày gáy & tách Spread Bìa',
            body: 'Nhập độ dày tờ giấy (mm) và cộng keo để hệ thống tính tự động độ dày gáy, sau đó xuất riêng Spread Bìa có sẵn 4 đường cấn Cyan.',
          },
          {
            lead: 'Kiểm tra bằng Xem Sách 3D',
            body: 'Bấm "Xem Sách 3D" để lật trực quan từng trang, kiểm tra thứ tự trang chẵn/lẻ và mép gáy trước khi ra bài.',
          },
          {
            lead: 'Xuất PDF Sách & Phiếu lệnh sản xuất',
            body: 'Xuất file PDF đã đảo trang hoàn chỉnh (hỗ trợ cả Dán đối lưng 180°) và phiếu Job Ticket nếu cần.',
          },
        ],
      },
      {
        id: 'sec-tips',
        heading: 'Mẹo nhanh khi thao tác',
        bullets: [
          {
            lead: 'Không gian xem rộng tối đa',
            body: 'Bấm nút » để thu gọn độc lập Menu công cụ hoặc Bảng thông số mà không mất dữ liệu đang nhập; bấm "Toàn màn hình" (hoặc Esc để thoát) khi cần soi file lớn.',
          },
          {
            lead: 'Chất lượng in chuẩn nhà in',
            body: 'PDF vector giữ nguyên độ nét, màu CMYK và Spot CutContour. Với ảnh PNG/JPG nên dùng độ phân giải 300 DPI trở lên để đường bế Bézier mượt sắc nét.',
          },
          {
            lead: 'Xử lý 100% tại máy & bảo mật tuyệt đối',
            body: 'Toàn bộ file thiết kế, danh sách Excel VDP và font chữ đều được xử lý trực tiếp trên máy tính của bạn, không tải lên máy chủ ngoài.',
          },
        ],
      },
    ],
    related: ['overview', 'bleed-contour', 'sticker-impose', 'tips-troubleshoot'],
  },

  overview: {
    id: 'overview',
    groupLabel: 'Bắt đầu',
    title: 'Tổng quan các khu làm việc trong PrintKit',
    updatedAt: 'V5.3.2',
    ctaStudio: 'viewer',
    ctaLabel: 'Về Xem trang PDF gốc',
    intro:
      'Menu công cụ bên phải gom toàn bộ chức năng chế bản theo đúng trình tự công việc thực tế tại xưởng in. Bạn có thể thu gọn menu thành thanh icon 52px bằng nút » để mở rộng bàn vẽ.',
    sections: [
      {
        id: 'ov-groups',
        heading: '6 nhóm công cụ chính',
        bullets: [
          {
            lead: 'Bàn làm việc (Xem PDF gốc & Hướng dẫn)',
            body: 'Kiểm tra kích thước TrimBox/MediaBox từng trang, lọc trang, xoay trang trước khi đưa sang công cụ khác.',
          },
          {
            lead: 'Bình bài in (Cắt Xén · Tem Bế · Sách 3D)',
            body: 'Ba công cụ dàn trang sản xuất chính — dùng chung file đang mở nên không cần chọn lại file nhiều lần.',
          },
          {
            lead: 'Chuẩn hóa & Đường cắt (Bù xén - Tạo đường cắt)',
            body: 'Bóc tách tem từ PNG/PDF, tạo CutContour Bézier High Detail, bù xén màu nền thông minh và chuyển thẳng sang Bình Tem Bế.',
          },
          {
            lead: 'Xử lý file (Resize · Xáo trộn · Crop · Trim & Shift)',
            body: 'Cứu file khách hàng: đổi khổ hàng loạt, tự cắt bon cũ theo vùng mực, xoay thẳng tem nghiêng và dịch lề chẵn/lẻ.',
          },
          {
            lead: 'Dữ liệu & Kiểm tra (Số nhảy · VDP · Preflight · Báo giá)',
            body: 'Đánh số nhảy đa mẫu, trộn Excel/CSV + QR/Barcode với font tiếng Việt 100% K CMYK, quét lỗi Preflight và tính nhanh giá thành.',
          },
          {
            lead: 'Khuôn bế bao bì (Khuôn Bế 2D & 3D · Thư viện ECMA)',
            body: 'Dựng khuôn hộp 1:1, dán artwork từng mặt, mô phỏng gập 3D, kiểm tra va chạm tai gài và bình khuôn lên tờ in.',
          },
        ],
      },
    ],
    related: ['quick-start', 'file-prep', 'tips-troubleshoot'],
  },

  'file-prep': {
    id: 'file-prep',
    groupLabel: 'Bắt đầu',
    title: 'Chuẩn bị & cứu file khách hàng (File Prep)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'resize',
    ctaLabel: 'Mở Co giãn trang (Resize)',
    intro:
      'Khi nhận file từ khách bị sai khổ, thừa lề trắng, dính bon cắt cũ hoặc thiếu trang trắng, hãy xử lý nhanh trong nhóm Xử lý file trước khi bình bài.',
    sections: [
      {
        id: 'fp-tools',
        heading: '4 công cụ xử lý nhanh',
        steps: [
          {
            lead: 'Co giãn trang (Resize)',
            body: 'Đổi toàn bộ trang về đúng khổ thành phẩm (A4, A5, Namecard, tùy chỉnh mm) và tự động thêm Bleed.',
          },
          {
            lead: 'Xáo trộn trang (Organizer)',
            body: 'Kéo thả đổi thứ tự trang, xoay 90°/180°, nhân bản trang hoặc chèn trang trắng để đủ bội số 4 cho sách.',
          },
          {
            lead: 'Cắt khổ trang (Crop & Tách tờ ghép)',
            body: 'Tự dò vùng mực (Auto-Trim) để bỏ lề thừa/bon cũ ở 4 cạnh, hoặc tự tách nhiều tem rời trên cùng 1 trang PDF mà vẫn giữ nguyên vector.',
          },
          {
            lead: 'Trim & Shift (Dịch lề chẵn/lẻ)',
            body: 'Dịch nội dung trang lẻ/chẵn đối xứng theo trục X/Y để chừa lề đóng gáy mà không làm méo bố cục.',
          },
        ],
      },
    ],
    related: ['quick-start', 'cut-trim', 'booklet'],
  },

  'bleed-contour': {
    id: 'bleed-contour',
    groupLabel: 'Bù xén & Bình Tem Bế',
    title: 'Tách tem & Bù xén tự động (Bleed + CutContour)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'bleed',
    ctaLabel: 'Mở Bù xén - Tạo đường cắt',
    intro:
      'Tab Bù Xén là bước chuẩn hóa đường cắt và tràn nền trước khi đưa sang Bình Tem Bế. Hệ thống ưu tiên đọc vector gốc từ PDF và chỉ dùng Raster 300 DPI khi file nguồn là ảnh hoặc PDF không có đường cắt.',
    sections: [
      {
        id: 'bc-steps',
        heading: 'Quy trình 5 bước chuẩn xưởng',
        steps: [
          {
            lead: 'Chọn chế độ đầu vào đúng loại file',
            body: 'Chọn "Có biên sẵn" nếu là PDF đã có TrimBox/Bleed hoặc PNG 1 tem đơn; chọn "Tách nhiều tem" nếu 1 trang chứa nhiều tem cần tách riêng.',
          },
          {
            lead: 'Chọn chế độ đường cắt (Dieline)',
            body: 'Hỗ trợ 4 chế độ: Viền gốc Vector, PNG Alpha Pro (giữ cả lỗ khoét trong), Viền ngoài Bleed hoặc Tắt đường cắt.',
          },
          {
            lead: 'Chỉnh Offset CUT & Bù xén (Bleed)',
            body: 'Offset CUT màu hồng Magenta (âm để cắt lẹm vào trong, dương để chừa viền trắng); Bù xén màu xanh Cyan (thường +1.5 đến +2.0 mm).',
          },
          {
            lead: 'Sửa nhanh vùng tem bằng cọ hoặc ngưỡng nền trắng',
            body: 'Nếu ảnh dính bóng mờ hoặc rác nhỏ, bật công cụ Xóa bóng / Giữ lại để quét trực tiếp lên ảnh, hoặc kéo thanh Ngưỡng xóa nền trắng.',
          },
          {
            lead: 'Đẩy sang Bình Tem Bế',
            body: 'Với PDF nhiều trang, bấm "Bóc tách tất cả" rồi bấm "Bình bài Bế Tem" để chuyển trọn bộ sang tab Bình Tem Bế mà không mất độ nét Bézier.',
          },
        ],
      },
    ],
    related: ['sticker-impose', 'pair-export', 'quick-start'],
  },

  'sticker-impose': {
    id: 'sticker-impose',
    groupLabel: 'Bù xén & Bình Tem Bế',
    title: 'Bình Tem Bế (Tổ ong, True-Shape Nesting & Boong)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'sticker',
    ctaLabel: 'Mở Bình Tem Bế',
    intro:
      'Tab Bình Tem Bế sử dụng bộ giải hình học tốc độ cao (Rust/Wasm & Clipper2) để xếp tối đa số tem trên tờ decal mà vẫn bảo đảm tuyệt đối không phạm vùng boong và không lấn đường cắt.',
    sections: [
      {
        id: 'si-modes',
        heading: 'Chọn kiểu xếp tem phù hợp',
        bullets: [
          {
            lead: 'Lưới tối ưu (Optimal / Grid)',
            body: 'Phù hợp tem vuông, chữ nhật, tem bế thẳng 1 dao — căn hàng cột thẳng tắp, dễ lột và đếm số lượng.',
          },
          {
            lead: 'Xếp Tổ ong (Honeycomb)',
            body: 'Dành cho tem tròn, oval, tam giác — tự động xếp so le và xoay 0°/180° giúp tăng thêm 10–20% số tem trên mỗi tờ giấy.',
          },
          {
            lead: 'Lồng khớp tự do (True-Shape Nesting)',
            body: 'Dành cho tem hình chữ L, tem dáng tự do hoặc ghép nhiều mẫu kích thước khác nhau — tự xoay và nhét tem nhỏ vào hốc trống của tem lớn.',
          },
          {
            lead: 'Bình 2 mặt (Bế rớt lật gương)',
            body: 'Bật tùy chọn Bình 2 mặt và chọn trục lật (Ngang / Dọc) để xuất tờ mặt sau lật gương chuẩn 0.000 mm cho tem treo, thẻ bế rớt 2 mặt.',
          },
        ],
      },
    ],
    related: ['bleed-contour', 'pair-export', 'quick-start'],
  },

  'pair-export': {
    id: 'pair-export',
    groupLabel: 'Bù xén & Bình Tem Bế',
    title: 'Soi cặp IN | BẾ & Xuất File IN (.PDF) + Khuôn Bế (.AI)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'sticker',
    ctaLabel: 'Mở Bình Tem Bế',
    intro:
      'Trước khi xuất file đưa xuống máy in và máy bế, hãy luôn kiểm tra nhanh bằng chế độ xem cặp để chắc chắn 100% đường bế ôm khít artwork và boong không đè tem.',
    sections: [
      {
        id: 'pe-steps',
        heading: '3 bước kiểm tra & xuất file chuẩn xưởng',
        steps: [
          {
            lead: 'Chuyển chế độ xem IN | BẾ hoặc Chồng lớp',
            body: 'Trên thanh công cụ Preview, chọn "IN | BẾ" để xem 2 tờ song song (zoom/cuộn đồng bộ) hoặc "Chồng lớp" để soi độ lệch giữa hình in và nét cắt Magenta.',
          },
          {
            lead: 'Chọn profile máy cắt & màu boong',
            body: 'Chọn đúng profile xưởng (Graphtec ARMS Type 1/2, Avitech, Boong tròn 5mm, Boong vuông). Với decal trong hoặc nền tối, bật màu boong tương phản cao.',
          },
          {
            lead: 'Xuất bộ file sản xuất',
            body: 'Xuất File IN (.PDF) sạch (chỉ Artwork + Bleed + Boong), File BẾ (.PDF CutContour) hoặc File AI phân lớp (.ai chuẩn kts_vn: khuonbe / bon / noidung).',
          },
        ],
      },
    ],
    related: ['sticker-impose', 'bleed-contour', 'tips-troubleshoot'],
  },

  'cut-trim': {
    id: 'cut-trim',
    groupLabel: 'Bình Cắt Xén & Bình Sách',
    title: 'Bình Cắt Xén (Namecard, Tờ rơi, R4 & Sheetwise)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'namecard',
    ctaLabel: 'Mở Bình Cắt Xén',
    intro:
      'Dành cho mọi ấn phẩm cắt xén thẳng trên máy xén giấy: danh thiếp, tờ rơi, phiếu giảm giá, voucher, thiệp mời.',
    sections: [
      {
        id: 'ct-highlights',
        heading: 'Tính năng nên dùng để tiết kiệm thao tác',
        bullets: [
          {
            lead: 'Bình nhanh R4 & Lưới cắt xén 1 chạm',
            body: 'Ngay đầu bảng thông số có sẵn các nút Bình nhanh R4 (2×2), Namecard 90×54, Tờ rơi A5, Voucher 70×180 tự điền chuẩn khổ 325×430mm, lề và bleed.',
          },
          {
            lead: 'Dutch Cut (Xếp hỗn hợp ngang + dọc)',
            body: 'Khi khổ giấy còn dải trống ở mép, chọn chế độ Tối ưu (Dutch Cut) để tự xoay thêm 1 hàng dọc tận dụng tối đa giấy in.',
          },
          {
            lead: 'Trở mặt 2 chiều & Sheetwise (2 kẽm)',
            body: 'Hỗ trợ đầy đủ Trở nhíp (Work & Turn), Trở đít (Work & Tumble) cho in nhanh và Sheetwise tách riêng 2 file Kẽm A / Kẽm B cho in offset.',
          },
        ],
      },
    ],
    related: ['quick-start', 'booklet', 'file-prep'],
  },

  booklet: {
    id: 'booklet',
    groupLabel: 'Bình Cắt Xén & Bình Sách',
    title: 'Bình Sách & Catalog (Creep, Khâu chỉ, Spread Bìa & 3D)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'booklet',
    ctaLabel: 'Mở Bình Sách & Tạp chí',
    intro:
      'Tự động đảo trang theo đúng quy cách đóng sách, bù nhảy trang gáy (Creep), tính độ dày gáy để xuất riêng Spread Bìa và kiểm tra trực quan bằng mô hình lật trang 3D.',
    sections: [
      {
        id: 'bk-modes',
        heading: 'Các kiểu đóng sách hỗ trợ',
        bullets: [
          {
            lead: 'Bấm kim giữa (Saddle Stitch + Creep)',
            body: 'Tự đệm trang trắng đủ bội số 4 và dịch dần các tờ lõi vào trong theo thông số Creep (mm/tờ) để mép ngoài không bị xén lẹm chữ.',
          },
          {
            lead: 'Đóng keo gáy & Khâu chỉ chia tép',
            body: 'Chia tự động thành các tay sách 4 / 8 / 16 / 32 trang kèm dấu bắt tay gáy; nhập độ dày giấy & cộng keo để xuất riêng Spread Bìa có 4 đường cấn Cyan.',
          },
          {
            lead: 'Dán đối lưng 180°, Gáy xoắn Wire-O & Zine 8 trang',
            body: 'Hỗ trợ xoay 180° mặt sau cho album dán đối lưng và các ấn phẩm gấp Zine 8 trang.',
          },
          {
            lead: 'Xem Sách 3D trước khi in',
            body: 'Bấm "Xem Sách 3D" trên thanh công cụ để lật từng trang 3D xác nhận đúng chiều mở Trái/Phải và vị trí bìa.',
          },
        ],
      },
    ],
    related: ['quick-start', 'cut-trim', 'file-prep'],
  },

  'vdp-numbering': {
    id: 'vdp-numbering',
    groupLabel: 'VDP, Khuôn hộp 3D & Mẹo nhanh',
    title: 'Chạy số nhảy & Trộn dữ liệu Excel/CSV (VDP)',
    updatedAt: 'V5.3.2',
    ctaStudio: 'numbering',
    ctaLabel: 'Mở Chạy số nhảy',
    intro:
      'Đánh số thứ tự cho vé, hóa đơn, phiếu bảo hành, BIB giải chạy hoặc đổ danh sách hàng nghìn dòng từ Excel/CSV kèm mã QR & Barcode vector sắc nét.',
    sections: [
      {
        id: 'vdp-steps',
        heading: '5 bước chạy số nhảy & trộn dữ liệu',
        steps: [
          {
            lead: 'Chọn file PDF phôi mẫu',
            body: 'Hỗ trợ phôi 1 trang hoặc nhiều trang (đa mẫu batch). Trang trắng không có nội dung vẫn được xử lý an toàn không gây lỗi.',
          },
          {
            lead: 'Đặt vị trí trực tiếp trên bản vẽ',
            body: 'Click chuột lên vùng cần in số hoặc mã QR/Barcode để lấy đúng tọa độ XY (mm), hỗ trợ căn trái/giữa/phải và tự co cỡ chữ nếu chuỗi dài.',
          },
          {
            lead: 'Chọn font tiếng Việt & màu 100% K CMYK',
            body: 'Dùng bộ font tiếng Việt có dấu tích hợp sẵn hoặc tải file .TTF/.OTF riêng; bật chế độ Đen thuần 100% K để chữ in sắc nét không bị chồng 4 màu.',
          },
          {
            lead: 'Xếp Cut & Stack (đánh số theo chồng)',
            body: 'Bật Cut & Stack để sau khi xén từng chồng vé/phiếu sẽ tự xếp đúng thứ tự liên tục từ 001 → 1000 mà không cần nhặt tay.',
          },
          {
            lead: 'Xuất PDF lô hoặc đẩy thẳng sang Bình Bài',
            body: 'Xuất file PDF thành phẩm siêu nhẹ (tái sử dụng XObject phôi mẫu) sẵn sàng đưa vào máy in nhanh.',
          },
        ],
      },
    ],
    related: ['quick-start', 'cut-trim', 'tips-troubleshoot'],
  },

  'dieline-3d': {
    id: 'dieline-3d',
    groupLabel: 'VDP, Khuôn hộp 3D & Mẹo nhanh',
    title: 'Thiết kế Khuôn Bế Hộp 2D & Mô phỏng gập 3D',
    updatedAt: 'V5.3.2',
    ctaStudio: 'dieline',
    ctaLabel: 'Mở Khuôn Bế 2D & 3D',
    intro:
      'Tạo nhanh bản vẽ khuôn bế chuẩn ECMA tỷ lệ 1:1 mm, dán file thiết kế lên từng mặt hộp, kiểm tra va chạm tai gài và mô phỏng gập 3D gửi khách duyệt ngay.',
    sections: [
      {
        id: 'dl-steps',
        heading: 'Các bước dựng khuôn hộp 1:1',
        steps: [
          {
            lead: 'Chọn mẫu khuôn chuẩn ECMA',
            body: 'Chọn hộp nắp cài thuận (STE), nắp cài nghịch (RTE), đai hộp (Sleeve), khay giấy (Tray) hoặc túi giấy.',
          },
          {
            lead: 'Nhập kích thước Dài × Rộng × Cao (mm)',
            body: 'Chuyển đổi linh hoạt giữa kích thước Lọt lòng, Sản xuất và Phủ bì theo độ dày giấy Ivory / Duplex / Carton.',
          },
          {
            lead: 'Gập 3D, soi X-Ray & dán artwork',
            body: 'Chuyển chế độ 3D hoặc Split 2D+3D để kéo thanh gập hộp, dán thiết kế mặt ngoài/trong, đổi hiệu ứng cán màng/ép kim và kiểm tra va chạm tai gài.',
          },
          {
            lead: 'Bình khuôn lên tờ in & xuất PDF/SVG 1:1',
            body: 'Chuyển tab Bình khuôn để xếp lồng khuôn tiết kiệm giấy (hỗ trợ xoay 180°/270° & Dutch Cut) rồi xuất file PDF vector chuẩn đường Cắt/Cấn.',
          },
        ],
      },
    ],
    related: ['quick-start', 'overview', 'tips-troubleshoot'],
  },

  'tips-troubleshoot': {
    id: 'tips-troubleshoot',
    groupLabel: 'VDP, Khuôn hộp 3D & Mẹo nhanh',
    title: 'Phím tắt & Xử lý sự cố thường gặp',
    updatedAt: 'V5.3.2',
    ctaStudio: 'viewer',
    ctaLabel: 'Quay lại bàn làm việc',
    intro:
      'Tổng hợp các phím tắt giúp thao tác nhanh hơn và cách xử lý nhanh những lỗi phổ biến nhất tại xưởng in.',
    sections: [
      {
        id: 'tt-shortcuts',
        heading: 'Phím tắt nhanh',
        bullets: [
          { lead: 'Cuộn chuột', body: 'Phóng to / thu nhỏ vùng Preview (lên đến 1000% để soi mép Bleed & CutContour).' },
          { lead: 'Giữ chuột trái + kéo', body: 'Di chuyển (Pan) tự do trên bàn vẽ khi đang zoom lớn.' },
          { lead: 'Esc', body: 'Thoát chế độ Toàn màn hình (Focus Mode) và khôi phục nguyên trạng 2 cột bảng điều khiển trước đó.' },
          { lead: 'F1 hoặc ?', body: 'Mở nhanh bảng danh sách phím tắt.' },
        ],
      },
      {
        id: 'tt-issues',
        heading: 'Xử lý nhanh 4 tình huống hay gặp',
        bullets: [
          {
            lead: 'Báo lỗi "Vùng tràn nền giữa các tem đang chạm nhau"',
            body: 'Xảy ra khi Khe bế (Gutter) nhỏ hơn 2 × Bleed. Hãy tăng khe bế lên ≥ 2 × Bleed hoặc tích chọn "Cho phép chồng BLEED vùng rác" nếu các tem cùng màu nền.',
          },
          {
            lead: 'In ra bị sai tỷ lệ kích thước (nhỏ hơn 3–5%)',
            body: 'Khi in từ Acrobat/trình duyệt, luôn chọn "Actual Size / 100%" — tuyệt đối không để chế độ "Fit to Page / Shrink to Fit".',
          },
          {
            lead: 'Ảnh PNG tách tem bị dính bóng mờ ở chân tem',
            body: 'Vào mục Tinh chỉnh nâng cao trong Tab Bù Xén → bật Khử bóng "Tự động" hoặc dùng cọ Xóa bóng quét trực tiếp lên phần bóng.',
          },
          {
            lead: 'Màn hình nhỏ (1366×768) thấy vùng Preview hơi hẹp',
            body: 'Bấm nút » ở góc trên Menu công cụ phải để thu gọn thành thanh icon 52px, hoặc bấm » ở Bảng thông số khi chỉ cần soi bản vẽ.',
          },
        ],
      },
    ],
    related: ['quick-start', 'bleed-contour', 'pair-export'],
  },
};

const ORDERED_ARTICLE_IDS = GUIDE_GROUPS.flatMap((g) => g.articleIds);

export function resolveContextualGuideArticle(contextStudio = '') {
  switch (contextStudio) {
    case 'bleed':
      return 'bleed-contour';
    case 'sticker':
      return 'sticker-impose';
    case 'namecard':
      return 'cut-trim';
    case 'booklet':
      return 'booklet';
    case 'numbering':
    case 'vdp':
    case 'preflight':
    case 'quote':
      return 'vdp-numbering';
    case 'dieline':
    case 'library':
      return 'dieline-3d';
    case 'fileprep':
    case 'splitSheet':
    case 'resize':
    case 'crop':
    case 'overlay':
    case 'split':
    case 'pdfOverlay':
    case 'flipShuffle':
      return 'file-prep';
    default:
      return 'quick-start';
  }
}

export default function QuickGuideStudio({ onOpenStudio, contextStudio = '', isDuplexActive = false, onClose }) {
  const [activeId, setActiveId] = useState(() => resolveContextualGuideArticle(contextStudio));
  const [openGroups, setOpenGroups] = useState(() =>
    Object.fromEntries(GUIDE_GROUPS.map((g) => [g.id, g.defaultOpen]))
  );
  const [tocOpen, setTocOpen] = useState(false);
  const contentScrollRef = useRef(null);

  const article = GUIDE_ARTICLES[activeId] || GUIDE_ARTICLES['quick-start'];

  const { prevArticle, nextArticle } = useMemo(() => {
    const idx = ORDERED_ARTICLE_IDS.indexOf(article.id);
    return {
      prevArticle: idx > 0 ? GUIDE_ARTICLES[ORDERED_ARTICLE_IDS[idx - 1]] : null,
      nextArticle:
        idx >= 0 && idx < ORDERED_ARTICLE_IDS.length - 1
          ? GUIDE_ARTICLES[ORDERED_ARTICLE_IDS[idx + 1]]
          : null,
    };
  }, [article.id]);

  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setTocOpen(false);
    // Ensure sidebar group containing the active article is expanded
    const ownerGroup = GUIDE_GROUPS.find((g) => g.articleIds.includes(article.id));
    if (ownerGroup) {
      setOpenGroups((prev) => (prev[ownerGroup.id] ? prev : { ...prev, [ownerGroup.id]: true }));
    }
  }, [article.id]);

  const jumpToSection = (sectionId) => {
    const el = document.getElementById(`pk-guide-${sectionId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden bg-white text-[#17212F]">
      {/* LEFT SIDEBAR: COLLAPSIBLE GUIDE TOC (Trimto-style clean 2-column doc layout) */}
      <aside className="w-[248px] xl:w-[272px] bg-[#FAFBFD] border-r border-[#E2E8F0] h-full overflow-y-auto shrink-0 p-3.5 select-none">
        <button
          type="button"
          onClick={() => setActiveId('quick-start')}
          className="w-full flex items-center gap-2 px-2 py-1.5 mb-3 rounded-md text-left hover:bg-[#F1F5F9] transition-colors cursor-pointer"
        >
          <span className="w-6 h-6 rounded-md bg-[#DDF5EC] text-[#087F5B] flex items-center justify-center shrink-0">
            <PkIcon name="book" className="w-3.5 h-3.5" />
          </span>
          <span className="text-[13px] font-extrabold text-[#17212F]">Hướng dẫn sử dụng</span>
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="w-full mb-2.5 px-2.5 py-1.5 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-left text-[11.5px] font-semibold text-[#087F5B] cursor-pointer"
          >
            ← Quay lại công việc đang làm
          </button>
        )}
        {isDuplexActive && article.id === 'cut-trim' && (
          <div className="mb-2.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-900">
            Gợi ý: Bạn đang bật chế độ 2 mặt — xem mục kiểm tra chiều lật và mặt sau trong bài này.
          </div>
        )}

        <nav className="flex flex-col gap-3" aria-label="Mục lục hướng dẫn">
          {GUIDE_GROUPS.map((grp) => {
            const isOpen = Boolean(openGroups[grp.id]);
            return (
              <div key={grp.id} className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => setOpenGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }))}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1 text-[10.5px] font-extrabold uppercase tracking-wider text-[#64748B] hover:text-[#17212F] cursor-pointer"
                >
                  <span className="truncate text-left">{grp.label}</span>
                  <span className="text-xs font-mono text-[#94A3B8] shrink-0">{isOpen ? '−' : '+'}</span>
                </button>

                {isOpen && (
                  <div className="flex flex-col gap-0.5 pl-1">
                    {grp.articleIds.map((aid) => {
                      const item = GUIDE_ARTICLES[aid];
                      if (!item) return null;
                      const isActive = aid === article.id;
                      return (
                        <button
                          key={aid}
                          type="button"
                          onClick={() => setActiveId(aid)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-r-md border-l-2 text-[12.5px] leading-snug transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#DDF5EC]/80 border-[#087F5B] text-[#064E3B] font-bold'
                              : 'border-transparent text-[#475569] hover:bg-[#F1F5F9] hover:text-[#17212F] font-medium'
                          }`}
                        >
                          {item.title}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </aside>

      {/* MAIN EDITORIAL READING COLUMN */}
      <main ref={contentScrollRef} className="flex-1 min-w-0 h-full overflow-y-auto bg-white">
        <article className="max-w-[740px] mx-auto px-6 sm:px-10 py-8 sm:py-10">
          {/* Breadcrumb */}
          <div className="flex items-center gap-1.5 text-xs text-[#64748B] mb-3">
            <button
              type="button"
              onClick={() => onOpenStudio?.('viewer')}
              className="hover:text-[#087F5B] underline-offset-2 hover:underline cursor-pointer"
            >
              PrintKit
            </button>
            <span>›</span>
            <button
              type="button"
              onClick={() => setActiveId('quick-start')}
              className="hover:text-[#087F5B] underline-offset-2 hover:underline cursor-pointer"
            >
              Hướng dẫn
            </button>
            <span>›</span>
            <span className="text-[#475569] font-medium">{article.groupLabel}</span>
          </div>

          {/* Hero Title */}
          <h1 className="text-[28px] sm:text-[34px] font-extrabold tracking-tight text-[#111827] leading-tight">
            {article.title}
          </h1>

          {/* Meta Row */}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B]">
            <span>Cập nhật {article.updatedAt}</span>
            <span>·</span>
            <button
              type="button"
              onClick={() => onOpenStudio?.(article.ctaStudio)}
              className="text-[#087F5B] hover:text-[#064E3B] font-semibold underline underline-offset-2 cursor-pointer"
            >
              {article.ctaLabel} ↗
            </button>
          </div>

          {/* Collapsible In-Page TOC ("TRÊN TRANG NÀY") */}
          {article.sections.length > 1 && (
            <div className="my-5 border-y border-[#E2E8F0] py-2.5">
              <button
                type="button"
                onClick={() => setTocOpen((v) => !v)}
                className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#64748B] hover:text-[#17212F] cursor-pointer"
              >
                <span className="text-[10px]">{tocOpen ? '▾' : '▸'}</span>
                <span>TRÊN TRANG NÀY</span>
              </button>
              {tocOpen && (
                <ul className="mt-2 pl-4 flex flex-col gap-1.5 text-[13px]">
                  {article.sections.map((sec) => (
                    <li key={sec.id}>
                      <button
                        type="button"
                        onClick={() => jumpToSection(sec.id)}
                        className="text-[#087F5B] hover:text-[#064E3B] hover:underline text-left cursor-pointer"
                      >
                        {sec.heading}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Lead Paragraph */}
          <p className="mt-5 text-[15px] leading-[1.7] text-[#334155]">{article.intro}</p>

          {/* Content Sections */}
          <div className="mt-8 flex flex-col gap-9">
            {article.sections.map((sec) => (
              <section key={sec.id} id={`pk-guide-${sec.id}`} className="scroll-mt-6">
                <h2 className="text-[20px] font-extrabold text-[#111827] tracking-tight mb-3.5">
                  {sec.heading}
                </h2>

                {Array.isArray(sec.steps) && (
                  <ol className="list-decimal pl-5 flex flex-col gap-2.5 text-[14.5px] leading-[1.68] text-[#334155]">
                    {sec.steps.map((st, idx) => (
                      <li key={idx} className="pl-1">
                        <strong className="font-bold text-[#111827]">{st.lead}:</strong>{' '}
                        {st.body}
                        {st.linkArticle && (
                          <>
                            {' '}
                            <button
                              type="button"
                              onClick={() => setActiveId(st.linkArticle)}
                              className="text-[#087F5B] hover:text-[#064E3B] font-semibold underline underline-offset-2 cursor-pointer"
                            >
                              {st.linkLabel || 'Xem chi tiết'}
                            </button>
                            .
                          </>
                        )}
                      </li>
                    ))}
                  </ol>
                )}

                {Array.isArray(sec.bullets) && (
                  <ul className="list-disc pl-5 flex flex-col gap-2.5 text-[14.5px] leading-[1.68] text-[#334155]">
                    {sec.bullets.map((bl, idx) => (
                      <li key={idx} className="pl-1">
                        <strong className="font-bold text-[#111827]">{bl.lead}:</strong> {bl.body}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))}
          </div>

          {/* Bottom Soft-Tinted CTA Banner Card */}
          <div className="mt-10 rounded-xl bg-[#ECFDF5] border border-[#087F5B]/25 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-[16px] font-extrabold text-[#064E3B]">
                Làm ngay với công cụ PrintKit
              </div>
              <div className="text-[13px] text-[#065F46]/85 mt-0.5">
                Xử lý trực tiếp tại máy, giữ nguyên vector CMYK &amp; đường bế Bézier gốc.
              </div>
            </div>
            <button
              type="button"
              onClick={() => onOpenStudio?.(article.ctaStudio)}
              className="h-10 px-5 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-[13px] font-bold shadow-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <span>{article.ctaLabel}</span>
              <span>→</span>
            </button>
          </div>

          {/* Related Articles */}
          {Array.isArray(article.related) && article.related.length > 0 && (
            <div className="mt-9 pt-6 border-t border-[#E2E8F0]">
              <h3 className="text-[15px] font-extrabold text-[#111827] mb-2.5">Bài liên quan</h3>
              <ul className="list-disc pl-5 flex flex-col gap-1.5 text-[14px]">
                {article.related.map((rid) => {
                  const rel = GUIDE_ARTICLES[rid];
                  if (!rel) return null;
                  return (
                    <li key={rid}>
                      <button
                        type="button"
                        onClick={() => setActiveId(rid)}
                        className="text-[#087F5B] hover:text-[#064E3B] font-medium underline underline-offset-2 text-left cursor-pointer"
                      >
                        {rel.title}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Previous / Next Article Pagination Footer */}
          <div className="mt-8 pt-5 border-t border-[#E2E8F0] flex items-center justify-between gap-4">
            <div>
              {prevArticle && (
                <button
                  type="button"
                  onClick={() => setActiveId(prevArticle.id)}
                  className="text-left group cursor-pointer"
                >
                  <div className="text-[11px] font-semibold text-[#64748B]">← Bài trước</div>
                  <div className="text-[13.5px] font-bold text-[#087F5B] group-hover:underline mt-0.5">
                    {prevArticle.title}
                  </div>
                </button>
              )}
            </div>
            <div className="text-right">
              {nextArticle && (
                <button
                  type="button"
                  onClick={() => setActiveId(nextArticle.id)}
                  className="text-right group cursor-pointer"
                >
                  <div className="text-[11px] font-semibold text-[#64748B]">Bài sau →</div>
                  <div className="text-[13.5px] font-bold text-[#087F5B] group-hover:underline mt-0.5">
                    {nextArticle.title}
                  </div>
                </button>
              )}
            </div>
          </div>
        </article>
      </main>
    </div>
  );
}
