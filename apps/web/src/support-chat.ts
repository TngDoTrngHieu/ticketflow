import { fetchEvents, formatDate, formatPrice, searchable, type DisplayEvent, type SeatMap } from './catalog';
import { apiRequest } from './session';

export type SupportAction = 'events' | 'tickets';
export type SupportAnswer = { text: string; action?: SupportAction; events?: DisplayEvent[] };
export type SupportCatalog = {
  items: DisplayEvent[];
  cursor: string | null;
  mode: 'loading' | 'live' | 'preview';
};

const answers: Array<{ pattern: RegExp; answer: SupportAnswer }> = [
  {
    pattern: /hoan tien|huy ve|tra ve|doi ve/,
    answer: { text: 'Với vé đã thanh toán, hãy liên hệ ban tổ chức và cung cấp mã vé để yêu cầu hủy hoặc hoàn tiền. Bạn có thể tìm mã trong Vé của tôi.', action: 'tickets' },
  },
  {
    pattern: /thanh toan|chuyen khoan|momo|vnpay|ncb|tra tien|giao dich|bi tru tien/,
    answer: { text: 'Sau khi giữ ghế, chọn phương thức xuất hiện ở màn hình đặt vé. Nếu đang chờ xác nhận, bấm Đọc lại trạng thái trong sự kiện. Vé xuất hiện trong Vé của tôi sau khi TicketFlow xác nhận thanh toán.', action: 'tickets' },
  },
  {
    pattern: /qr|check[ -]?in|ma ve|ve cua toi|da mua|ve o dau|xem ve|nhan ve/,
    answer: { text: 'Đăng nhập bằng tài khoản đã mua vé, mở Vé của tôi và bấm Hiện mã QR ở ghế tương ứng. Khi đến sự kiện, đưa mã QR cho nhân viên soát vé.', action: 'tickets' },
  },
  {
    pattern: /giu ghe|chon ghe|dat ve|mua ve|bo chon|huy giu/,
    answer: { text: 'Mở chi tiết sự kiện, chọn tối đa 4 ghế trống rồi bấm Giữ ghế. Bấm lại vào ghế để bỏ chọn, hoặc bấm Hủy giữ ghế nếu bạn đã giữ chỗ.', action: 'events' },
  },
];

const seatQuestion = /con ghe|ghe trong|het ghe|bao nhieu ghe|so do ghe/;
const performerQuestion = /ca si|nghe si|ai hat|ai bieu dien|khach moi|lineup/;
const upcomingQuestion = /^(?:xem |tim |co )?(?:cac |danh sach )?su kien(?: sap toi| sap dien ra| nao)?(?: khong)?$/;
const resultLimit = 4;

function normalize(value: string) {
  return searchable(value).replace(/[^a-z0-9]+/g, ' ').trim();
}

function namedEvents(items: DisplayEvent[], query: string) {
  const names = items.filter(event => {
    const title = normalize(event.title);
    return title.length >= 2 && ` ${query} `.includes(` ${title} `);
  });
  if (names.length) return names;
  const keyword = query.replace(/^(?:cho (?:toi|minh) (?:xem|biet) |(?:tim|xem|hoi) )(?:su kien )?/, '')
    .replace(/^(?:su kien|chuong trinh) /, '');
  return keyword.length >= 2 ? items.filter(event => normalize(event.title).includes(keyword)) : [];
}

function upcomingEvents(items: DisplayEvent[]) {
  const now = Date.now();
  return items.filter(event => Date.parse(event.startsAt) >= now).slice(0, resultLimit);
}

async function answerForEvent(event: DisplayEvent, topic: 'details' | 'seats' | 'performers', signal: AbortSignal): Promise<SupportAnswer> {
  const details = `${event.title} · ${formatDate(event.startsAt)} · ${formatPrice(event.priceMinor)}/vé.`;
  if (event.preview) return { text: `${details} Đây là sự kiện mẫu để xem thử.`, events: [event] };
  if (topic === 'performers') return {
    text: event.performers ? `Ca sĩ tham gia ${event.title}\n${event.performers}`
      : `Ban tổ chức ${event.title} chưa công bố danh sách ca sĩ trên TicketFlow.`,
    events: [event],
  };
  if (topic === 'details') return { text: details, events: [event] };
  if (event.salesClosedAt) return { text: `${event.title} đã đóng bán vé.`, events: [event] };

  try {
    const map = await apiRequest<SeatMap>(`/events/${encodeURIComponent(event.id)}/seats`, { signal });
    if (map.salesClosedAt) return { text: `${event.title} đã đóng bán vé.`, events: [event] };
    const available = map.items.filter(seat => seat.status === 'AVAILABLE').length;
    return { text: `${details} Sơ đồ hiện có ${available} ghế trống. Mở chi tiết để kiểm tra giờ mở bán và chọn ghế.`, events: [event] };
  } catch {
    signal.throwIfAborted();
    return { text: `${details} Chưa tải được số ghế trống. Bạn có thể thử lại trong trang sự kiện.`, events: [event] };
  }
}

export async function answerSupport(
  input: string, catalog: SupportCatalog, previous: DisplayEvent | undefined, signal: AbortSignal,
): Promise<SupportAnswer> {
  const query = normalize(input);
  const topic = performerQuestion.test(query) ? 'performers' : seatQuestion.test(query) ? 'seats' : 'details';
  let items = catalog.items;
  let cursor = catalog.cursor;
  let matches = namedEvents(items, query);
  if (matches.length === 1) return answerForEvent(matches[0], topic, signal);
  if (matches.length > 1) return { text: 'Mình tìm thấy các sự kiện sau.', events: matches.slice(0, resultLimit) };
  if (previous && /^(?:con ghe(?: trong)?(?: khong)?|(?:con )?bao nhieu ghe(?: trong)?|het ghe chua)$/.test(query)) {
    return answerForEvent(previous, 'seats', signal);
  }
  if (previous && /^(?:co )?(?:ca si nao|ai hat|ai bieu dien|co nhung ai hat|khach moi la ai)(?: vay| khong)?$/.test(query)) {
    return answerForEvent(items.find(event => event.id === previous.id) ?? previous, 'performers', signal);
  }
  if (/^(?:xin chao|chao ban|chao|hello|hi)$/.test(query)) {
    return { text: 'Chào bạn! Bạn muốn tìm sự kiện hay cần hỗ trợ đặt vé?' };
  }

  const upcoming = upcomingQuestion.test(query);
  const eventQuery = /^(?:cho (?:toi|minh) xem |tim |xem )?(?:su kien|chuong trinh)(?: |$)/.test(query);
  const help = answers.find(item => item.pattern.test(query));
  if (help && !eventQuery) return help.answer;

  if (catalog.mode === 'loading' || (cursor && (!upcoming || upcomingEvents(items).length < resultLimit))) {
    try {
      let firstPage = catalog.mode === 'loading';
      for (let page = 0; page < 4 && (cursor || firstPage); page += 1) {
        const next = await fetchEvents(firstPage ? undefined : cursor ?? undefined, signal);
        firstPage = false;
        items = [...items, ...next.items];
        cursor = next.nextCursor;
        matches = namedEvents(items, query);
        if (matches.length || (upcoming && upcomingEvents(items).length >= resultLimit)) break;
      }
    } catch {
      signal.throwIfAborted();
      return { text: 'Chưa tải được danh sách sự kiện. Bạn có thể mở danh sách hoặc thử hỏi lại.', action: 'events' };
    }
  }

  if (upcoming) {
    const events = upcomingEvents(items);
    return {
      text: events.length ? catalog.mode === 'preview' ? 'Đây là các sự kiện mẫu để xem thử.' : 'Đây là một số sự kiện sắp tới.'
        : 'Hiện chưa thấy sự kiện sắp tới trong danh sách.',
      events, action: 'events',
    };
  }
  if (matches.length === 1) return answerForEvent(matches[0], topic, signal);
  if (matches.length > 1) return { text: 'Mình tìm thấy các sự kiện sau.', events: matches.slice(0, resultLimit) };
  if (topic === 'seats') return { text: 'Bạn cho mình tên sự kiện để kiểm tra ghế trống nhé.' };
  if (topic === 'performers') return { text: 'Bạn cho mình tên sự kiện để xem danh sách ca sĩ đã công bố nhé.' };
  if (eventQuery) return { text: 'Chưa tìm thấy sự kiện phù hợp. Bạn có thể thử một phần tên sự kiện hoặc mở danh sách.', action: 'events' };
  return { text: 'Mình có thể tìm sự kiện, kiểm tra ghế trống và hướng dẫn đặt vé. Thử hỏi “Sự kiện sắp tới” hoặc “Mã QR ở đâu?”.' };
}
