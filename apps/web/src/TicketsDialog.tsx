import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useState } from 'react';
import { formatDate } from './catalog';
import type { operations as Payments } from './generated/payments';
import type { operations as Notifications } from './generated/notifications';
import { privateRequest } from './session';

type Bookings = Payments['listOwnBookings']['responses'][200]['content']['application/json'];
type Inbox = Notifications['listOwnNotifications']['responses'][200]['content']['application/json'];

export function TicketsDialog({ close }: { close: () => void }) {
  const [bookings, setBookings] = useState<Bookings>();
  const [inbox, setInbox] = useState<Inbox>();
  const [failure, setFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      privateRequest<Bookings>('/me/bookings', { signal }),
      privateRequest<Inbox>('/me/notifications', { signal }),
    ]).then(([tickets, notices]) => { setBookings(tickets); setInbox(notices); })
      .catch(() => { if (!signal.aborted) setFailure(true); });
    return () => controller.abort();
  }, [attempt]);

  return (
    <Dialog isOpen onOpenChange={open => { if (!open) close(); }} width="min(38rem, 94vw)" purpose="info">
      <Layout height="auto" header={<DialogHeader title="Vé và thông báo" onOpenChange={open => { if (!open) close(); }} />}>
        <LayoutContent>
          <VStack gap={3} paddingBlockEnd={3}>
            {failure && <Text role="alert">Chưa tải được vé và thông báo.</Text>}
            {!failure && !bookings && <Text role="status">Đang tải vé…</Text>}
            {bookings && (
              <>
                <Heading level={3}>Vé của bạn</Heading>
                {!bookings.items.length && <Text>Chưa có vé.</Text>}
                {bookings.items.map(booking => <VStack key={booking.id} gap={1}>
                  <Text weight="semibold">{formatDate(booking.createdAt)}</Text>
                  {booking.tickets.map(ticket => <Text key={ticket.id}>Mã vé {ticket.code}</Text>)}
                </VStack>)}
              </>
            )}
            {inbox && (
              <>
                <Heading level={3}>Thông báo</Heading>
                {!inbox.items.length && <Text>Chưa có thông báo.</Text>}
                {inbox.items.map(item => <Text key={item.id}>Đã xác nhận đặt vé · {formatDate(item.createdAt)}</Text>)}
              </>
            )}
            <Button label="Tải lại" onClick={() => { setFailure(false); setAttempt(count => count + 1); }} />
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
