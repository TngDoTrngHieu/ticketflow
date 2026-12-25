import type { components, paths } from './generated/catalog';
import { apiRequest } from './session';

export type EventKind = 'Âm nhạc' | 'Hội thảo' | 'Nghệ thuật';

type PublicEvent = Pick<components['schemas']['Event'],
  'id' | 'title' | 'startsAt' | 'salesClosedAt' | 'priceMinor' | 'currency' | 'description' | 'performers' | 'images'>;
type EventPage = paths['/events']['get']['responses'][200]['content']['application/json'];
export type SeatMap = paths['/events/{eventId}/seats']['get']['responses'][200]['content']['application/json'];

export type DisplayEvent = PublicEvent & {
  preview?: true;
  kind?: EventKind;
  location?: string;
  artwork: string;
  gallery?: string[];
};

export type Seat = SeatMap['items'][number];

export const demoEvents: DisplayEvent[] = [
  {
    id: 'indie', preview: true, title: 'Indie After Hours', startsAt: '2027-06-18T19:30:00+07:00',
    kind: 'Âm nhạc', location: 'TP. Hồ Chí Minh', priceMinor: '350000', currency: 'VND',
    artwork: '/event-art/indie.webp', description: 'Một đêm live indie với guitar, synth và sân khấu gần khán giả.',
  },
  {
    id: 'summit', preview: true, title: 'Design Forward 2027', startsAt: '2027-06-19T09:00:00+07:00',
    kind: 'Hội thảo', location: 'Hà Nội', priceMinor: '490000', currency: 'VND',
    artwork: '/event-art/summit.webp', description: 'Những câu chuyện về thiết kế sản phẩm và cách đưa ý tưởng vào thực tế.',
  },
  {
    id: 'art', preview: true, title: 'Sắc Độ Sau Hoàng Hôn', startsAt: '2027-06-26T18:00:00+07:00',
    kind: 'Nghệ thuật', location: 'Đà Nẵng', priceMinor: '220000', currency: 'VND',
    artwork: '/event-art/art.webp', description: 'Triển lãm sắp đặt khám phá ánh sáng, màu sắc và không gian sau khi thành phố lên đèn.',
  },
];

export const previewSeats: Seat[] = ['A', 'B', 'C'].flatMap((rowLabel, rowIndex) =>
  Array.from({ length: 8 }, (_, seatIndex) => ({
    id: `${rowLabel}${seatIndex + 1}`,
    section: 'Khu chính',
    rowLabel,
    seatNumber: String(seatIndex + 1),
    status: (rowIndex + seatIndex) % 5 === 3 ? 'SOLD' : 'AVAILABLE',
    heldUntil: null,
  })),
);

const formatter = new Intl.DateTimeFormat('vi-VN', {
  weekday: 'short', day: '2-digit', month: '2-digit',
  hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh',
});

export const formatDate = (value: string) => formatter.format(new Date(value));
export const formatPrice = (value: string) =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(BigInt(value));

export function searchable(value: string) {
  return value.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{Diacritic}/gu, '').replaceAll('đ', 'd');
}

function displayEvent(event: PublicEvent): DisplayEvent {
  const gallery = event.images?.map(image => `/api/v1/events/${event.id}/images/${image.id}`) ?? [];
  return { ...event, gallery, artwork: gallery[0] ?? '/event-art/hero.webp' };
}

export async function fetchEvents(cursor?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: '24' });
  if (cursor) params.set('cursor', cursor);
  const page = await apiRequest<EventPage>(`/events?${params}`, { signal });
  return {
    ...page,
    items: page.items.map(displayEvent),
  };
}

export async function fetchEvent(id: string, signal: AbortSignal): Promise<DisplayEvent> {
  const preview = demoEvents.find(event => event.id === id);
  if (preview) return preview;
  const event = await apiRequest<PublicEvent>(`/events/${encodeURIComponent(id)}`, { signal });
  return displayEvent(event);
}
