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
type Provider = Payments['schemas']['PaymentProvider'];
type Booking = Payments['schemas']['Booking'];
type Progress = { reservationId: string; checkoutKey: string; provider?: Provider; paymentId?: string; result?: 'SUCCEEDED' | 'FAILED' };
const providerLabels: Record<Provider, string> = { simulator: 'Thanh toán', momo: 'Thanh toán bằng MoMo', vnpay: 'NCB qua VNPAY sandbox' };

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
    case 'PAYMENT_PROVIDER_LOCKED': return 'Lượt giữ này đã dùng phương thức khác. Hủy và giữ ghế lại để đổi phương thức.';
    case 'PAYMENT_PROVIDER_UNAVAILABLE': return 'Cổng thanh toán sandbox chưa sẵn sàng. Bạn có thể thử lại cùng phương thức.';
    case 'INVALID_AMOUNT': return 'Số tiền của lượt giữ nằm ngoài hạn mức của phương thức này.';
    case 'RATE_LIMITED': return 'Bạn thao tác quá nhanh. Hãy chờ rồi thử lại.';
    case 'NOT_FOUND': return 'Không tìm thấy lượt giữ hoặc chế độ thanh toán demo đang tắt.';
    default: return 'Chưa hoàn tất thao tác. Bạn có thể thử lại.';
  }
}

export function CheckoutPanel({ userId, eventId, seats, salesClosed, refreshSeats }: {
  userId: string; eventId: string; seats: string[]; salesClosed: boolean; refreshSeats: () => void;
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
  const [methods, setMethods] = useState<Provider[] | null>(null);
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
    const controller = new AbortController();
    const { signal } = controller;
    void privateRequest<{ items: Provider[] }>('/payment-methods', { signal })
      .then(result => { if (!signal.aborted) setMethods(result.items); })
      .catch(() => { if (!signal.aborted) setMethods([]); });
    return () => controller.abort();
  }, [readAgain]);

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
        const waiting = !charge.reviewRequired && (charge.status === 'PENDING' || (charge.status === 'SUCCEEDED' && !current.bookingId));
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

  async function checkout(provider: Provider) {
    if (!progress) return;
    const current = { ...progress, provider };
    update(current);
    let charge: Payment;
    try {
      charge = await privateRequest<Payment>(`/reservations/${progress.reservationId}/checkout`, {
        method: 'POST', headers: { 'Idempotency-Key': progress.checkoutKey },
        ...(provider === 'simulator' ? {} : { body: JSON.stringify({ provider }) }),
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'INVALID_AMOUNT') update({ ...progress, provider: undefined });
      throw error;
    }
    setPayment(charge);
    update({ ...current, paymentId: charge.id });
    if (charge.checkoutUrl) location.assign(charge.checkoutUrl);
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
    setBooking(null);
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
  const external = payment?.provider;
  const choices = (methods ?? []).filter(method => !progress?.provider || progress.provider === method);
  const oldSimulator = methods && !methods.includes('simulator') &&
    (progress?.provider === 'simulator' || (payment && !payment.provider));

  return (
    <VStack gap={2}>
      {failure && <Text role="alert">{failure}</Text>}
      {!progress && !salesClosed && <Button label="Giữ ghế" variant="primary" isDisabled={!seats.length} isLoading={busy} onClick={() => void perform(hold)} />}
      {progress && !reservation && <Text role="status">Đang tải lượt giữ ghế…</Text>}
      {held && <Text weight="semibold">Còn {seconds} giây giữ ghế · {formatPrice(reservation.totalMinor)}</Text>}
      {expired && <Text role="status">Lượt giữ đã hết hạn.</Text>}
      {payment?.status === 'FAILED' && <Text role="status">Thanh toán thất bại. Hủy và giữ ghế lại để thử tiếp.</Text>}
      {payment?.status === 'REFUNDED' && <Text role="status">Thanh toán muộn đã được hoàn tiền giả lập.</Text>}
      {payment?.status === 'REFUND_PENDING'
        ? <Text role="status">Thanh toán đến sau khi lượt giữ kết thúc. Giao dịch đang chờ đối soát hoàn tiền.</Text>
        : payment?.reviewRequired && <Text role="status">Giao dịch sandbox cần được đối soát.</Text>}
      {(progress?.result || external) && payment?.status === 'PENDING' && !payment.reviewRequired
        && <Text role="status">Đang chờ xác nhận thanh toán…</Text>}
      {reservation?.status === 'CONFIRMED' && <Text role="status" weight="bold">
        {booking?.tickets.every(ticket => ticket.revokedAt) ? 'Đơn đã hoàn tiền toàn bộ' : 'Đặt vé thành công'}
      </Text>}
      {booking?.tickets.map(ticket => <Text key={ticket.id}>Mã vé {ticket.code}
        {ticket.revokedAt ? ' · Đã hoàn tiền' : ticket.refundPending ? ' · Đang chờ hoàn tiền' : ''}
      </Text>)}
      <HStack gap={2} style={{ flexWrap: 'wrap' }}>
        {held && !payment && choices.map(provider => <Button key={provider} label={providerLabels[provider]}
          variant="primary" isLoading={busy} onClick={() => void perform(() => checkout(provider))} />)}
        {held && oldSimulator && <Text role="status">
          Lượt giữ cũ đã dùng thanh toán thử. Hủy giữ ghế rồi chọn lại ghế để thanh toán bằng MoMo.
        </Text>}
        {held && !oldSimulator && !payment && !choices.length && <Text role="status">
          {methods === null ? 'Đang tải phương thức thanh toán…' : 'Chưa có phương thức thanh toán khả dụng.'}
        </Text>}
        {held && external && payment?.status === 'PENDING' && !payment.reviewRequired
          && <Button label={external === 'momo' ? 'Mở lại MoMo' : `Mở lại ${providerLabels[external]}`} isLoading={busy} onClick={() => void perform(() => checkout(external))} />}
        {held && !external && methods?.includes('simulator') && payment?.status === 'PENDING' && !progress?.result && (
          <>
            <Button label="Giả lập thành công" variant="primary" isLoading={busy} onClick={() => void perform(() => simulate('SUCCEEDED'))} />
            <Button label="Giả lập thất bại" isDisabled={busy} onClick={() => void perform(() => simulate('FAILED'))} />
          </>
        )}
        {held && <Button label="Hủy giữ ghế" isDisabled={busy} onClick={() => void perform(cancel)} />}
        {(expired || reservation?.status === 'CANCELLED') && <Button label="Chọn ghế lại" onClick={reset} />}
        {progress && !booking && <Button label="Đọc lại trạng thái" onClick={() => { setFailure(''); setReadAgain(count => count + 1); }} />}
        {booking && !salesClosed && <Button label="Đặt vé mới" onClick={reset} />}
      </HStack>
    </VStack>
  );
}
