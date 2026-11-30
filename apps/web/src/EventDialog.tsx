import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { formatDate, formatPrice, previewSeats, type DisplayEvent, type Seat, type SeatMap } from './catalog';
import { CheckoutPanel } from './CheckoutPanel';
import { apiRequest, type User } from './session';

type MapState = { kind: 'loading' | 'error' } | { kind: 'ready'; seats: Seat[] };

function navigateSeats(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.findIndex(button => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + step + buttons.length) % buttons.length;
  buttons[next].focus();
}

export function EventDialog({ event, user, close, signIn }: {
  event: DisplayEvent; user: User | null; close: () => void; signIn: () => void;
}) {
  const [map, setMap] = useState<MapState>(event.preview ? { kind: 'ready', seats: previewSeats } : { kind: 'loading' });
  const [selected, setSelected] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const refreshSeats = () => setRefresh(count => count + 1);

  useEffect(() => {
    if (event.preview) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(attempt: number) {
      try {
        const result = await apiRequest<SeatMap>(`/events/${encodeURIComponent(event.id)}/seats`, { signal });
        if (signal.aborted) return;
        setMap({ kind: 'ready', seats: result.items });
        const free = new Set(result.items.filter(seat => seat.status === 'AVAILABLE').map(seat => seat.id));
        setSelected(previous => previous.filter(id => free.has(id)));
        const now = Date.parse(result.serverTime);
        if (attempt < 5 && result.items.some(seat => seat.status === 'HELD'
          && seat.heldUntil && Date.parse(seat.heldUntil) <= now)) {
          timer = setTimeout(() => void read(attempt + 1), 500);
        }
      } catch {
        if (!signal.aborted) setMap({ kind: 'error' });
      }
    }
    void read(0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [event.id, event.preview, refresh]);

  function select(id: string) {
    setSelected(previous => previous.includes(id) ? previous.filter(seat => seat !== id)
      : previous.length < 4 ? [...previous, id] : previous);
  }

  const rows = new Map<string, Seat[]>();
  if (map.kind === 'ready') {
    for (const seat of map.seats) {
      const row = `${seat.section} · ${seat.rowLabel}`;
      const group = rows.get(row);
      if (group) group.push(seat);
      else rows.set(row, [seat]);
    }
  }
  const available = map.kind === 'ready' ? map.seats.filter(seat => seat.status === 'AVAILABLE').length : 0;

  return (
    <Dialog isOpen onOpenChange={open => { if (!open) close(); }} width="min(42rem, 94vw)" purpose="info">
      <Layout height="auto" header={<DialogHeader title={event.title} onOpenChange={open => { if (!open) close(); }} />}>
        <LayoutContent>
          <VStack gap={4} paddingBlockEnd={4}>
            <Text as="p" color="secondary">{formatDate(event.startsAt)}{event.location ? ` · ${event.location}` : ''}</Text>
            {event.description && <Text as="p">{event.description}</Text>}
            <Text as="p" weight="bold">Giá vé {formatPrice(event.priceMinor)}</Text>
            <Heading level={3}>Sơ đồ ghế</Heading>
            {event.preview && <Text as="p" color="secondary">Bản xem trước. Bạn có thể chọn thử tối đa 4 ghế.</Text>}
            {map.kind === 'loading' && <Text role="status">Đang tải sơ đồ ghế…</Text>}
            {map.kind === 'error' && <HStack gap={2}>
              <Text role="alert">Không tải được sơ đồ ghế.</Text><Button label="Tải lại sơ đồ" onClick={refreshSeats} />
            </HStack>}
            {map.kind === 'ready' && (
              <VStack gap={3}>
                <HStack justify="between" align="center" gap={2} style={{ flexWrap: 'wrap' }}>
                  <Text as="p" color="secondary">{available} ghế còn trống</Text>
                  {!event.preview && <Button label="Cập nhật sơ đồ" variant="ghost" onClick={refreshSeats} />}
                </HStack>
                <VStack role="group" aria-label="Chọn ghế" onKeyDown={navigateSeats} gap={2}>
                  {Array.from(rows, ([row, seats]) => (
                    <VStack key={row} role="group" aria-label={row} gap={1}>
                      <Text weight="semibold">{row}</Text>
                      <HStack gap={1} style={{ flexWrap: 'wrap' }}>
                        {seats.map(seat => <ToggleButton key={seat.id} label={`${seat.rowLabel}${seat.seatNumber}`}
                          isDisabled={seat.status !== 'AVAILABLE'}
                          isPressed={selected.includes(seat.id)}
                          onPressedChange={() => select(seat.id)} />)}
                      </HStack>
                    </VStack>
                  ))}
                </VStack>
                <Text role="status" weight="semibold">
                  {selected.length} / 4 ghế đã chọn{selected.length ? ` · ${formatPrice((BigInt(event.priceMinor) * BigInt(selected.length)).toString())}` : ''}
                </Text>
              </VStack>
            )}
            {!event.preview && user?.role === 'BUYER' && <CheckoutPanel key={user.id} userId={user.id}
              eventId={event.id} seats={selected} refreshSeats={refreshSeats} />}
            {!event.preview && !user && <Button label="Đăng nhập để đặt vé" onClick={signIn} />}
            {!event.preview && user?.role === 'ADMIN' && <Text>Tài khoản quản trị chỉ có thể xem sơ đồ ghế.</Text>}
            <HStack justify="end"><Button label="Đóng" onClick={close} /></HStack>
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
