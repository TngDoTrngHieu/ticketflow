import type { components } from './generated/payments';
import { privateRequest } from './session';

type Report = components['schemas']['SalesReport'];

function csvText(value: string) {
  // Spreadsheet applications may evaluate formulas even inside quoted fields.
  const prefix = /^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(value) ? "'" : '';
  return `"${prefix}${value.replaceAll('"', '""')}"`;
}

export async function downloadSalesCsv(search: string, signal: AbortSignal) {
  const params = new URLSearchParams({ search, limit: '100' });
  const rows = ['Mã sự kiện,Sự kiện,Địa điểm,Bắt đầu (UTC),Tổng số ghế,Vé đã bán,Đã check-in,Đơn đã xác nhận,Doanh thu sau hoàn tiền (VND)'];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let total: number | undefined;
  let revenue = 0n;
  let sold = 0;
  let checkedIn = 0;
  let capacity = 0;
  let bookings = 0;
  for (;;) {
    const { items, summary, nextCursor } = await privateRequest<Report>(`/admin/sales-reports?${params}`, { signal });
    signal.throwIfAborted();
    total ??= summary.events;
    if (!items.length || total !== summary.events) throw new Error('Report changed');
    for (const event of items) {
      if (ids.has(event.id)) throw new Error('Duplicate event');
      ids.add(event.id);
      revenue += BigInt(event.revenueMinor);
      sold += event.soldTickets;
      checkedIn += event.checkedInTickets;
      capacity += event.seatCapacity;
      bookings += event.confirmedBookings;
      rows.push([event.id, csvText(event.title), csvText(event.venueName), new Date(event.startsAt).toISOString(),
        event.seatCapacity, event.soldTickets, event.checkedInTickets, event.confirmedBookings, event.revenueMinor].join(','));
    }
    if (!nextCursor) {
      if (ids.size !== total || revenue !== BigInt(summary.revenueMinor) || sold !== summary.soldTickets ||
        checkedIn !== summary.checkedInTickets || capacity !== summary.seatCapacity || bookings !== summary.confirmedBookings) {
        throw new Error('Inconsistent report');
      }
      break;
    }
    if (ids.size >= total || cursors.has(nextCursor)) throw new Error('Invalid pagination');
    cursors.add(nextCursor);
    params.set('cursor', nextCursor);
  }
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob(['\uFEFF', rows.join('\r\n'), '\r\n'], { type: 'text/csv;charset=utf-8' }));
  link.href = url;
  link.download = `ticketflow-sales-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
