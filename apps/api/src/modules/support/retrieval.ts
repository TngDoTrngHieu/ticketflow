export const guides = [
  {
    title: 'Chọn và giữ ghế',
    exact: true,
    phrases: ['giữ ghế', 'giữ chỗ', 'chọn ghế', 'đặt vé', 'mua vé', 'hết hạn', 'tối đa', 'hủy giữ'],
    detail: 'Mở chi tiết sự kiện, chọn tối đa 4 ghế trống rồi bấm Giữ ghế. Chạm lại để bỏ chọn. Thanh toán trước khi hết hạn giữ ghế hoặc bấm Hủy giữ ghế.',
  },
  {
    title: 'Xác nhận thanh toán',
    phrases: ['thanh toán', 'momo', 'vnpay', 'ncb', 'trừ tiền', 'bị trừ', 'chuyển khoản', 'chờ xác nhận', 'giao dịch'],
    detail: 'Sau khi giữ ghế, chọn phương thức đang hiển thị. Nếu đã trả tiền nhưng còn chờ xác nhận, chọn Đọc lại trạng thái. Chỉ xem là thành công khi TicketFlow xác nhận.',
  },
  {
    title: 'Vé của tôi và check-in',
    phrases: ['mã qr', 'qr', 'check in', 'checkin', 'vào cổng', 'soát vé', 'mã vé', 'vé của tôi', 'xem vé', 'nhận vé', 'vé ở đâu', 'tìm vé'],
    detail: 'Đăng nhập bằng tài khoản mua vé, mở Vé của tôi, tìm theo sự kiện, địa điểm hoặc mã vé. Tải thêm vé nếu cần. Chọn Hiện mã QR ở đúng ghế và đưa cho nhân viên tại cổng. Không gửi mã vào chat.',
  },
  {
    title: 'Hủy vé và hoàn tiền',
    exact: true,
    phrases: ['hoàn tiền', 'hoàn vé', 'hủy vé', 'trả vé', 'đổi vé', 'refund', 'đòi tiền', 'lấy lại tiền'],
    detail: 'Liên hệ ban tổ chức để yêu cầu hoàn tiền vé đã mua. Vé đã check-in không thể hủy. Vé đang chờ hoàn bị tạm khóa check-in. Khi đã hoàn tiền, mã QR không còn hiệu lực. Không cam kết thời hạn hay số tiền hoàn.',
  },
  {
    title: 'Đóng bán vé',
    phrases: ['đóng bán', 'ngừng bán', 'dừng bán', 'hết giờ bán', 'mở bán', 'không đặt được'],
    detail: 'Kiểm tra thời gian mở bán trong chi tiết sự kiện. Khi ban tổ chức đóng bán, không thể giữ ghế mới dù còn ghế trống. Lượt giữ từ trước còn hạn vẫn có thể thanh toán.',
  },
];

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const index = guides.map(({ phrases, ...guide }) => ({ guide, phrases: phrases.map(normalize) }));
const noise = new Set(('toi minh cho biet muon hoi xem tim su kien chuong trinh sap nao co con khong ghe trong bao nhieu gia ve dau tai ' +
  'ai hat ca si nghe bieu dien khach moi vay nhe va gio ngay luc the la gi duoc hay nay do thi sao ban cach lam nhu de nhung cac dia diem may').split(' '));

export function retrieve(message: string, previous?: string) {
  const query = normalize(message);
  const knowledge = index.map(({ guide, phrases }) => ({
    guide, score: phrases.reduce((score, phrase) =>
      score + (` ${query} `.includes(` ${phrase} `) ? phrase.split(' ').length : 0), 0),
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score)
    .slice(0, 2).map(item => item.guide);
  if (/\b(dat|mua|chon|giu) (?:duoc )?(?:\d+|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi|may|bao nhieu) (ghe|cho|ve)\b/.test(query)
    && !knowledge.includes(index[0].guide)) {
    knowledge.unshift(index[0].guide);
    knowledge.splice(2);
  }
  const keywords = (text: string) => [...new Set(text.split(' ').filter(word =>
    word.length > 1 && !noise.has(word)))].slice(0, 12);
  const followUp = /\b(ghe|gia|ca si|ai hat|dia diem|may gio|o dau|bieu dien|su kien do)\b/.test(query);
  const stripTopics = (text: string) => index.reduce((rest, entry) =>
    entry.phrases.reduce((value, phrase) => value.replaceAll(` ${phrase} `, ' '), rest), ` ${text} `);
  let terms = keywords(stripTopics(query));
  if (!terms.length && !knowledge.length && followUp && previous) terms = keywords(stripTopics(normalize(previous)));
  const upcoming = !terms.length && !knowledge.length && /\b(su kien|chuong trinh)\b/.test(query) && !followUp;
  return { knowledge, terms, upcoming };
}
