import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { QRCodeCanvas } from 'qrcode.react';
import { useEffect, useState } from 'react';
import type { operations as Payments } from './generated/payments';
import type { operations as Notifications } from './generated/notifications';
import { privateRequest } from './session';
import { ticketQr } from './ticket-code';
import { searchable } from './catalog';

type Bookings = Payments['listOwnBookings']['responses'][200]['content']['application/json'];
type Inbox = Notifications['listOwnNotifications']['responses'][200]['content']['application/json'];
const localDate = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh',
});

function formatTicketDate(value: string) {
  return localDate.format(new Date(value));
}

function useHistoryPage<T>(path: string) {
  type Page = { items: T[]; nextCursor: string | null };
  const [page, setPage] = useState<Page>();
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const suffix = request.cursor ? `?cursor=${encodeURIComponent(request.cursor)}` : '';
    void privateRequest<Page>(path + suffix, { signal }).then(next => {
      if (signal.aborted) return;
      setPage(previous => request.cursor && previous ? { ...next, items: [...previous.items, ...next.items] } : next);
      setStatus('ready');
    }).catch(() => { if (!signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [path, request]);

  function load(cursor: string | null) {
    if (!cursor) setPage(undefined);
    setStatus('loading');
    setRequest({ cursor });
  }
  return { page, status, reload: () => load(null), more: () => load(page?.nextCursor ?? null) };
}

export function TicketsDialog({ close }: { close: () => void }) {
  const tickets = useHistoryPage<Bookings['items'][number]>('/me/bookings');
  const notifications = useHistoryPage<Inbox['items'][number]>('/me/notifications');
  const bookings = tickets.page;
  const inbox = notifications.page;
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [uncheckedOnly, setUncheckedOnly] = useState(false);
  const term = searchable(query.trim());
  const matches = (bookings?.items ?? []).flatMap(booking => {
    if (!term && !uncheckedOnly) return [booking];
    const eventMatches = !term || searchable(booking.event?.title ?? '').includes(term) ||
      searchable(booking.event?.venueName ?? '').includes(term);
    const filtered = booking.tickets.filter(ticket =>
      (!uncheckedOnly || (!ticket.checkedInAt && !ticket.revokedAt && !ticket.refundPending)) &&
      (eventMatches || searchable(ticket.code).includes(term)));
    return filtered.length ? [{ ...booking, tickets: filtered }] : [];
  });

  const eventTitles = new Map(bookings?.items.map(booking => [booking.eventId, booking.event?.title]));

  return (
    <Dialog isOpen onOpenChange={open => { if (!open) close(); }} width="min(38rem, 94vw)" maxHeight="90dvh" purpose="info">
      <Layout header={<DialogHeader title="Vé của tôi" onOpenChange={open => { if (!open) close(); }} />}>
        <LayoutContent>
          <VStack gap={3} paddingBlockEnd={3}>
            {(query || uncheckedOnly || bookings?.items.length) ? <>
              <TextInput type="search" hasClear label="Tìm theo sự kiện, địa điểm hoặc mã vé" value={query}
                onChange={value => { setActiveCode(null); setQuery(value); }} />
              <HStack>
                <ToggleButton label="Chỉ vé chưa check-in" isPressed={uncheckedOnly}
                  onPressedChange={value => { setActiveCode(null); setUncheckedOnly(value); }} />
              </HStack>
              {uncheckedOnly && <Text size="sm" color="secondary">Đã ẩn vé đã hủy và vé đang chờ hoàn tiền.</Text>}
            </> : null}
            {bookings && (
              <>
                {!bookings.items.length && <Text>Chưa có vé.</Text>}
                {(term || uncheckedOnly) && bookings.items.length > 0 && <Text role="status" size="sm" color="secondary">
                  {matches.length ? `Tìm thấy ${matches.length} đơn trong số ${bookings.items.length} đơn đã tải.` : 'Không tìm thấy vé phù hợp trong các đơn đã tải.'}
                  {bookings.nextCursor && ' Tải thêm vé để tìm trong các đơn cũ hơn.'}
                </Text>}
                {matches.map(booking => (
                  <Card key={booking.id} padding={3}>
                    <VStack as="article" gap={2} aria-label={booking.event?.title}>
                      <HStack gap={2} align="start" style={{ flexWrap: 'wrap' }}>
                        {booking.event?.coverImageId && <img
                          src={`/api/v1/events/${booking.eventId}/images/${booking.event.coverImageId}`}
                          alt="" loading="lazy" style={{ width: '6.25rem', aspectRatio: '16 / 9', objectFit: 'cover',
                            borderRadius: 'var(--radius-element)' }} />}
                        <VStack gap={1} style={{ flex: '1 1 12rem', minWidth: 0 }}>
                          <Heading level={3} style={{ overflowWrap: 'anywhere' }}>{booking.event?.title ?? 'Vé sự kiện'}</Heading>
                          {booking.event && <>
                            <Text size="sm">Giờ diễn · <time dateTime={booking.event.startsAt}>{formatTicketDate(booking.event.startsAt)}</time></Text>
                            <Text size="sm">Địa điểm · {booking.event.venueName}</Text>
                          </>}
                          <Text color="secondary" size="sm">Đặt ngày {formatTicketDate(booking.createdAt)}</Text>
                        </VStack>
                      </HStack>
                      <List hasDividers edge="flush" density="compact">
                        {booking.tickets.map(ticket => (
                          <ListItem key={ticket.id} label={ticket.seatNumber ? `Hàng ${ticket.rowLabel} · Ghế ${ticket.seatNumber}` : 'Vé vào cửa'}
                            description={<VStack gap={1} align="start">
                              {ticket.section && <Text size="sm" color="secondary">Khu vực · {ticket.section}</Text>}
                              {ticket.checkedInAt && <Text size="sm" color="secondary">Đã check-in · {formatTicketDate(ticket.checkedInAt)}</Text>}
                              <Text size="sm" color="secondary" style={{ overflowWrap: 'anywhere' }}>Mã vé {ticket.code}</Text>
                              {ticket.revokedAt && <Text size="sm" weight="semibold">Đã hủy và hoàn tiền · {formatTicketDate(ticket.revokedAt)}</Text>}
                              {ticket.refundPending && <Text size="sm" weight="semibold">Đang chờ hoàn tiền</Text>}
                              {!ticket.revokedAt && !ticket.refundPending && <Button label={activeCode === ticket.code ? 'Ẩn mã QR' : 'Hiện mã QR'} size="sm"
                                aria-expanded={activeCode === ticket.code}
                                onClick={() => setActiveCode(current => current === ticket.code ? null : ticket.code)} />}
                              {!ticket.revokedAt && !ticket.refundPending && activeCode === ticket.code && <QRCodeCanvas value={ticketQr(ticket.code)} size={232}
                                marginSize={4} level="M" role="img" aria-label="Mã QR vé TicketFlow" style={{ maxWidth: '100%', height: 'auto' }} />}
                            </VStack>} />
                        ))}
                      </List>
                    </VStack>
                  </Card>
                ))}
              </>
            )}
            {tickets.status === 'loading' && <Text role="status">Đang tải vé…</Text>}
            {tickets.status === 'error' && <Text role="alert">Chưa tải được vé.</Text>}
            {tickets.status !== 'loading' && bookings?.nextCursor &&
              <Button label="Tải thêm vé" onClick={tickets.more} />}
            <Heading level={3}>Thông báo</Heading>
            {inbox && (
              <>
                {!inbox.items.length && <Text>Chưa có thông báo.</Text>}
                {inbox.items.map(item => <Text key={item.id} size="sm">
                  Đã xác nhận đặt vé · {eventTitles.get(item.eventId) && `${eventTitles.get(item.eventId)} · `}{formatTicketDate(item.createdAt)}
                </Text>)}
              </>
            )}
            {notifications.status === 'loading' && <Text role="status">Đang tải thông báo…</Text>}
            {notifications.status === 'error' && <Text role="alert">Chưa tải được thông báo.</Text>}
            {notifications.status !== 'loading' && inbox?.nextCursor &&
              <Button label="Tải thêm thông báo" onClick={notifications.more} />}
            <Button label="Tải lại" onClick={() => {
              setActiveCode(null);
              tickets.reload();
              notifications.reload();
            }} />
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
