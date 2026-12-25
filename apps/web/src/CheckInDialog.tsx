import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import jsQR from 'jsqr';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { operations } from './generated/payments';
import { formatPrice } from './catalog';
import { ApiError, privateRequest } from './session';
import { ticketCode } from './ticket-code';

type CheckIn = operations['checkInTicket']['responses'][200]['content']['application/json'];
type RefundInfo = operations['getTicketRefundInfo']['responses'][200]['content']['application/json'];
const checkInTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'medium' });

function scanImage(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, 900 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, 0, 0, w, h);
  const { data } = context.getImageData(0, 0, w, h);
  const decoded = jsQR(data, w, h, { inversionAttempts: 'attemptBoth' });
  return decoded ? ticketCode(decoded.data, true) : null;
}

export function CheckInDialog({ event, close }: { event: { id: string; title: string }; close: () => void }) {
  const [manualCode, setManualCode] = useState('');
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [result, setResult] = useState<CheckIn | null>(null);
  const [revokeCode, setRevokeCode] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [refundInfo, setRefundInfo] = useState<RefundInfo | null>(null);
  const [refundReference, setRefundReference] = useState('');
  const video = useRef<HTMLVideoElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);

  const submitCode = useCallback(async (input: string) => {
    if (inFlight.current) return;
    setFailure('');
    setResult(null);
    setRevoked(false);
    setRevokeCode(null);
    const code = ticketCode(input);
    if (!code) { setFailure('Mã vé không hợp lệ.'); return; }
    setCamera(false);
    inFlight.current = true;
    setBusy(true);
    try {
      const admitted = await privateRequest<CheckIn>(`/admin/events/${event.id}/check-ins`, {
        method: 'POST', body: JSON.stringify({ code }),
      });
      setResult(admitted);
      setManualCode('');
    } catch (error) {
      const cause = error instanceof ApiError ? error.code : '';
      setFailure(cause === 'TICKET_REVOKED' ? 'Vé đã hủy và không thể check-in.'
        : cause === 'TICKET_REFUND_PENDING' ? 'Vé đang chờ hoàn tiền và không thể check-in.'
        : cause === 'TICKET_NOT_FOUND' ? 'Mã vé không thuộc sự kiện đang chọn.'
        : 'Chưa thể ghi nhận vé. Hãy thử lại.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [event.id]);

  async function confirmRevoke() {
    const code = ticketCode(manualCode);
    setFailure(code ? '' : 'Mã vé không hợp lệ.');
    setResult(null);
    setRevoked(false);
    setCamera(false);
    setRefundInfo(null);
    setRefundReference('');
    if (!code || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const info = await privateRequest<RefundInfo>(`/admin/events/${event.id}/tickets/${code}/refund`);
      setRefundInfo(info);
      setRevokeCode(code);
    } catch (error) {
      setRefundFailure(error);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function setRefundFailure(error: unknown) {
    const cause = error instanceof ApiError ? error.code : '';
    setFailure(cause === 'TICKET_ALREADY_CHECKED_IN' ? 'Vé đã check-in nên không thể hủy.'
      : cause === 'TICKET_REVOKED' ? 'Vé này đã được hủy.'
      : cause === 'TICKET_NOT_FOUND' ? 'Mã vé không thuộc sự kiện đang chọn.'
      : cause === 'REFUND_REFERENCE_IN_USE' ? 'Mã giao dịch hoàn tiền đã được ghi cho vé khác.'
      : 'Chưa thể xử lý hoàn tiền. Hãy thử lại.');
  }

  async function revokeTicket(code: string, info: RefundInfo, cancel = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure('');
    try {
      const path = `/admin/events/${event.id}/tickets/${code}`;
      if (cancel) {
        await privateRequest<void>(`${path}/refund`, { method: 'DELETE' });
        setRevokeCode(null);
        return;
      }
      if (info.provider === 'simulator') {
        await privateRequest<void>(path, { method: 'DELETE' });
      } else if (!info.refundPending) {
        await privateRequest<void>(`${path}/refund/start`, { method: 'POST' });
        setRefundInfo({ ...info, refundPending: true });
        return;
      } else {
        await privateRequest<void>(`${path}/refund`, { method: 'POST', body: JSON.stringify({ reference: refundReference.trim() }) });
      }
      setRevokeCode(null);
      setManualCode('');
      setRevoked(true);
    } catch (error) {
      setRefundFailure(error);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!camera) return;
    let active = true;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const canvas = document.createElement('canvas');
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const player = video.current;
        if (!active || !player) { stream.getTracks().forEach(track => track.stop()); return; }
        player.srcObject = stream;
        await player.play();
        if (!active) return;
        timer = setInterval(() => {
          if (!player.videoWidth || !player.videoHeight || player.readyState < 2 || inFlight.current) return;
          const code = scanImage(canvas, player, player.videoWidth, player.videoHeight);
          if (code) void submitCode(code);
        }, 200);
      } catch {
        if (!active) return;
        setCamera(false);
        setFailure('Không mở được camera. Bạn có thể chọn ảnh QR hoặc nhập mã vé.');
      }
    }
    void start();
    return () => {
      active = false;
      clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
    };
  }, [camera, submitCode]);

  async function readUpload(file: File) {
    if (inFlight.current) return;
    setCamera(false);
    setResult(null);
    setFailure('');
    if (!file.type.startsWith('image/') || file.size > 12 * 1024 * 1024) {
      setFailure('Chọn ảnh QR có dung lượng tối đa 12 MB.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    let code: string | null = null;
    try {
      const image = await createImageBitmap(file);
      try { code = scanImage(document.createElement('canvas'), image, image.width, image.height); }
      finally { image.close(); }
    } catch { /* Invalid or unsupported image. */ }
    finally { inFlight.current = false; setBusy(false); }
    if (code) await submitCode(code);
    else setFailure('Không tìm thấy mã QR TicketFlow trong ảnh.');
  }

  return (
    <Dialog isOpen onOpenChange={open => { if (!open && !busy) close(); }} width="min(32rem, 94vw)" maxHeight="90dvh" purpose="info">
      <Layout header={<DialogHeader title="Check-in vé" onOpenChange={open => { if (!open && !busy) close(); }} />}>
        <LayoutContent>
          <VStack gap={3} paddingBlockEnd={3}>
            <Heading level={3}>{event.title}</Heading>
            {result && <Banner role="status" status={result.status === 'CHECKED_IN' ? 'success' : 'warning'}
              title={result.status === 'CHECKED_IN' ? 'Check-in thành công' : 'Vé đã check-in'}
              description={`${result.section} · Hàng ${result.rowLabel} · Ghế ${result.seatNumber} · ${checkInTime.format(new Date(result.checkedInAt))}`} />}
            {failure && <Banner role="alert" status="error" title={failure} />}
            {revoked && <Banner role="status" status="success" title="Đã hoàn tiền và mở lại ghế" />}
            <HStack gap={2} style={{ flexWrap: 'wrap' }}>
              <Button label={camera ? 'Tắt camera' : 'Bật camera quét QR'} variant="primary" isDisabled={busy}
                onClick={() => { setFailure(''); setResult(null); setCamera(current => !current); }} />
              <Button label="Chọn ảnh QR" isDisabled={busy} onClick={() => upload.current?.click()} />
              <input ref={upload} type="file" accept="image/*" hidden aria-label="Ảnh mã QR"
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void readUpload(file);
                }} />
            </HStack>
            {camera && <video ref={video} muted playsInline aria-label="Camera quét mã QR"
              style={{ width: '100%', maxHeight: '44dvh', borderRadius: 'var(--radius-element)' }} />}
            {busy && <Text role="status">{revokeCode ? 'Đang hủy vé…' : 'Đang kiểm tra vé…'}</Text>}
            <VStack as="form" gap={2} onSubmit={event => { event.preventDefault(); void submitCode(manualCode); }}>
              <TextInput label="Mã vé" value={manualCode} isDisabled={busy}
                onChange={value => { setManualCode(value); setRevokeCode(null); }} isRequired />
              <HStack gap={2} style={{ flexWrap: 'wrap' }}>
                <Button label="Xác nhận mã vé" type="submit" isDisabled={busy || !!revokeCode} />
                <Button label="Hủy vé" type="button" isDisabled={busy || !manualCode.trim() || !!revokeCode} onClick={() => void confirmRevoke()} />
              </HStack>
            </VStack>
            {revokeCode && refundInfo && <VStack gap={2}>
              <Text>Số tiền hoàn cho vé này là {formatPrice(refundInfo.amountMinor)}. Ghế được mở bán sau khi ghi nhận hoàn tiền.</Text>
              {refundInfo.refundPending && <>
                <Text>Mã đơn tại {refundInfo.provider === 'momo' ? 'MoMo' : 'VNPAY'} là {refundInfo.providerRef}. Nhập mã giao dịch hoàn tiền sau khi cổng xác nhận đã hoàn đúng số tiền.</Text>
                <TextInput label="Mã giao dịch hoàn tiền" value={refundReference} onChange={setRefundReference}
                  isDisabled={busy} isRequired />
              </>}
              <HStack gap={2} style={{ flexWrap: 'wrap' }}>
                {refundInfo.refundPending
                  ? <Button label="Dừng yêu cầu nếu chưa hoàn tiền" isDisabled={busy}
                      onClick={() => void revokeTicket(revokeCode, refundInfo, true)} />
                  : <Button label="Quay lại" isDisabled={busy} onClick={() => setRevokeCode(null)} />}
                <Button label={refundInfo.refundPending ? 'Ghi nhận hoàn tiền và mở ghế'
                  : refundInfo.provider === 'simulator' ? 'Xác nhận hủy vé' : 'Bắt đầu hoàn tiền'}
                  variant="destructive" isLoading={busy} isDisabled={refundInfo.refundPending && !refundReference.trim()}
                  onClick={() => void revokeTicket(revokeCode, refundInfo)} />
              </HStack>
            </VStack>}
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
