import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useRef, useState } from 'react';
import { formatPrice } from './catalog';
import type { components as Payments } from './generated/payments';
import type { components as Reservations } from './generated/reservations';
import { ApiError, privateRequest } from './session';

type Reservation = Reservations['schemas']['Reservation'];
type Payment = Payments['schemas']['Payment'];
type Booking = Payments['schemas']['Booking'];
type Progress = { reservationId: string; checkoutKey: string; paymentId?: string; result?: 'SUCCEEDED' | 'FAILED' };

function savedProgress(key: string): Progress | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') as Progress | null;
  } catch {
    return null;
  }
}

function remaining(reservation: Reservation) {
  return performance.now() + Date.parse(reservation.expiresAt) - Date.parse(reservation.serverTime);
}

function problem(error: unknown) {
  switch (error instanceof ApiError ? error.code : '') {
    case 'SEAT_UNAVAILABLE': return 'Ghế vừa được giữ. Vui lòng chọn ghế khác.';
    case 'HOLD_EXPIRED': return 'Lượt giữ đã hết hạn. Vui lòng chọn ghế lại.';
    case 'SALE_CLOSED': return 'Sự kiện hiện đã đóng bán.';
    case 'PAYMENT_FAILED': return 'Thanh toán thất bại. Hủy và giữ ghế lại để thử tiếp.';
    case 'RATE_LIMITED': return 'Bạn thao tác quá nhanh. Hãy chờ rồi thử lại.';
    case 'NOT_FOUND': return 'Không tìm thấy lượt giữ hoặc chế độ thanh toán demo đang tắt.';
    default: return 'Chưa hoàn tất thao tác. Bạn có thể thử lại.';
  }
}

export function CheckoutPanel({ userId, eventId, seats, refreshSeats }: {
  userId: string; eventId: string; seats: string[]; refreshSeats: () => void;
}) {
  const storageKey = `ticketflow:checkout:${userId}:${eventId}`;
  const [progress, setProgress] = useState(() => savedProgress(storageKey));
  const [reservation, setReservation] = useState<Reservation | null>(null);
  const [payment, setPayment] = useState<Payment | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [deadline, setDeadline] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [readAgain, setReadAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const attempt = useRef({ selection: '', key: '' });

  function update(next: Progress | null) {
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // Restricted storage still allows checkout in the current view.
    }
    setProgress(next);
  }

  function showReservation(next: Reservation) {
    const end = remaining(next);
    setDeadline(end);
    setSeconds(Math.max(0, Math.ceil((end - performance.now()) / 1000)));
    setReservation(next);
  }

  const reservationId = progress?.reservationId;
  const paymentId = progress?.paymentId;

  useEffect(() => {
    if (!reservationId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(count: number) {
      try {
        const current = await privateRequest<Reservation>(`/reservations/${reservationId}`, { signal });
        if (signal.aborted) return;
        showReservation(current);
        if (current.bookingId) {
          const confirmed = await privateRequest<Booking>(`/bookings/${current.bookingId}`, { signal });
          if (!signal.aborted) setBooking(confirmed);
        }
        if (!paymentId) return;
        const charge = await privateRequest<Payment>(`/payments/${paymentId}`, { signal });
        if (signal.aborted) return;
        setPayment(charge);
        const waiting = charge.status === 'PENDING' || (charge.status === 'SUCCEEDED' && !current.bookingId);
        if (waiting && count < 29) timer = setTimeout(() => void read(count + 1), 1000);
      } catch (error) {
        if (!signal.aborted) setFailure(problem(error));
      }
    }
    void read(0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [reservationId, paymentId, readAgain]);

  useEffect(() => {
    if (!deadline) return;
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - performance.now()) / 1000))), 250);
    return () => clearInterval(timer);
  }, [deadline]);

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await action();
    } catch (error) {
      setFailure(problem(error));
      if (error instanceof ApiError && error.status === 409) {
        refreshSeats();
        setReadAgain(count => count + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  async function hold() {
    const selection = [...seats].sort().join(',');
    if (attempt.current.selection !== selection) attempt.current = { selection, key: crypto.randomUUID() };
    const created = await privateRequest<Reservation>(`/events/${eventId}/reservations`, {
      method: 'POST', headers: { 'Idempotency-Key': attempt.current.key }, body: JSON.stringify({ seatIds: seats }),
    });
    update({ reservationId: created.id, checkoutKey: crypto.randomUUID() });
    showReservation(created);
    refreshSeats();
  }

  async function checkout() {
    if (!progress) return;
    const charge = await privateRequest<Payment>(`/reservations/${progress.reservationId}/checkout`, {
      method: 'POST', headers: { 'Idempotency-Key': progress.checkoutKey },
    });
    setPayment(charge);
    update({ ...progress, paymentId: charge.id });
  }

  async function simulate(result: 'SUCCEEDED' | 'FAILED') {
    if (!progress?.paymentId) return;
    await privateRequest(`/demo/payments/${progress.paymentId}/result`, {
      method: 'POST', body: JSON.stringify({ result, delaySeconds: 3 }),
    });
    update({ ...progress, result });
    setReadAgain(count => count + 1);
  }

  function reset() {
    attempt.current = { selection: '', key: '' };
    update(null);
    setReservation(null);
    setPayment(null);
    setFailure('');
    refreshSeats();
  }

  async function cancel() {
    if (!reservationId) return;
    await privateRequest(`/reservations/${reservationId}/cancel`, { method: 'POST' });
    reset();
  }

  const held = reservation?.status === 'HELD' && seconds > 0;
  const expired = reservation?.status === 'EXPIRED' || (reservation?.status === 'HELD' && seconds === 0);

  return (
    <VStack gap={2}>
      {failure && <Text role="alert">{failure}</Text>}
      {!progress && <Button label="Giữ ghế" variant="primary" isDisabled={!seats.length} isLoading={busy} onClick={() => void perform(hold)} />}
      {progress && !reservation && <Text role="status">Đang tải lượt giữ ghế…</Text>}
      {held && <Text weight="semibold">Còn {seconds} giây giữ ghế · {formatPrice(reservation.totalMinor)}</Text>}
      {expired && <Text role="status">Lượt giữ đã hết hạn.</Text>}
      {payment?.status === 'FAILED' && <Text role="status">Thanh toán thất bại. Hủy và giữ ghế lại để thử tiếp.</Text>}
      {payment?.status === 'REFUNDED' && <Text role="status">Thanh toán muộn đã được hoàn tiền giả lập.</Text>}
      {progress?.result && payment?.status === 'PENDING' && <Text role="status">Đang chờ xác nhận thanh toán…</Text>}
      {reservation?.status === 'CONFIRMED' && <Text role="status" weight="bold">Đặt vé thành công</Text>}
      {booking?.tickets.map(ticket => <Text key={ticket.id}>Mã vé {ticket.code}</Text>)}
      <HStack gap={2} style={{ flexWrap: 'wrap' }}>
        {held && !payment && <Button label="Thanh toán" variant="primary" isLoading={busy} onClick={() => void perform(checkout)} />}
        {held && payment?.status === 'PENDING' && !progress?.result && (
          <>
            <Button label="Giả lập thành công" variant="primary" isLoading={busy} onClick={() => void perform(() => simulate('SUCCEEDED'))} />
            <Button label="Giả lập thất bại" isDisabled={busy} onClick={() => void perform(() => simulate('FAILED'))} />
          </>
        )}
        {held && <Button label="Hủy giữ ghế" isDisabled={busy} onClick={() => void perform(cancel)} />}
        {(expired || reservation?.status === 'CANCELLED') && <Button label="Chọn ghế lại" onClick={reset} />}
        {progress && !booking && <Button label="Đọc lại trạng thái" onClick={() => { setFailure(''); setReadAgain(count => count + 1); }} />}
      </HStack>
    </VStack>
  );
}
