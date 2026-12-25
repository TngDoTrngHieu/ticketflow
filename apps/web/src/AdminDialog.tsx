import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { DateTimeInput, type ISODateTimeString } from '@astryxdesign/core/DateTimeInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { useState, type ComponentProps, type FormEvent } from 'react';
import type { components, paths } from './generated/catalog';
import { AdminList } from './AdminList';
import { SalesReportPanel } from './SalesReportPanel';
import { AdminEventImages, eventImageLimit, eventImageMaxBytes } from './AdminEventImages';
import { formatDate, formatPrice } from './catalog';
import { ApiError, privateRequest } from './session';

type Event = components['schemas']['Event'];
type Venue = components['schemas']['VenueSummary'];
type Seat = components['schemas']['VenueSeat'];
type Draft = paths['/admin/events/{eventId}']['put']['requestBody']['content']['application/json'];

const dateFields = [
  { name: 'saleStartsAt', label: 'Bắt đầu bán' },
  { name: 'saleEndsAt', label: 'Kết thúc bán' },
  { name: 'startsAt', label: 'Giờ diễn' },
] as const;
type DateField = (typeof dateFields)[number]['name'];
type LocalTime = ComponentProps<typeof DateTimeInput>['value'];
const adminSteps = [
  { id: 'venue', label: 'Địa điểm' },
  { id: 'seats', label: 'Sơ đồ ghế' },
  { id: 'event', label: 'Sự kiện' },
  { id: 'report', label: 'Báo cáo bán vé' },
] as const;
type AdminStep = (typeof adminSteps)[number]['id'];
const maxSeatsPerBatch = 100;

function labels(value: string) {
  return value.split(',').map(label => label.trim()).filter(Boolean);
}

function localTime(date: Date): ISODateTimeString {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) as ISODateTimeString;
}

export function AdminDialog({ close, onCatalogChange, onCheckIn }: {
  close: () => void; onCatalogChange: () => void; onCheckIn: (event: Pick<Event, 'id' | 'title'>) => void;
}) {
  const [step, setStep] = useState<AdminStep>('venue');
  const [venueName, setVenueName] = useState('');
  const [venue, setVenue] = useState<Venue | null>(null);
  const [showSavedSeats, setShowSavedSeats] = useState(false);
  const [seatToRemove, setSeatToRemove] = useState<Seat | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmCloseSales, setConfirmCloseSales] = useState(false);
  const [section, setSection] = useState('Khu chính');
  const [rows, setRows] = useState('A, B, C');
  const [mode, setMode] = useState<'sequence' | 'manual'>('sequence');
  const [firstNumber, setFirstNumber] = useState('1');
  const [rowSize, setRowSize] = useState('10');
  const [numbers, setNumbers] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [performers, setPerformers] = useState('');
  const [priceMinor, setPrice] = useState('');
  const [dates, setDates] = useState<Partial<Record<DateField, LocalTime>>>({});
  const [draft, setDraft] = useState<Event | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const hasPromotionEdits = !!draft && ((draft.description ?? '') !== description || (draft.performers ?? '') !== performers);
  const hasDraftEdits = draft?.status === 'DRAFT' && (draft.title !== title || draft.priceMinor !== priceMinor || hasPromotionEdits
    || dateFields.some(field => localTime(new Date(draft[field.name])) !== dates[field.name]));

  const rowLabels = labels(rows);
  const start = Number(firstNumber);
  const count = Number(rowSize);
  const sequenceValid = /^\d+$/.test(firstNumber) && /^\d+$/.test(rowSize)
    && Number.isSafeInteger(start + count - 1) && start >= 1 && count >= 1;
  const manualNumbers = labels(numbers);
  const seatsPerRow = mode === 'manual' ? manualNumbers.length : sequenceValid ? count : 0;
  const totalSeats = rowLabels.length * seatsPerRow;
  const previewNote = totalSeats > maxSeatsPerBatch
    ? `Giảm số hàng hoặc số ghế để còn tối đa ${maxSeatsPerBatch} ghế mỗi lần.`
    : mode === 'sequence' && totalSeats > 0
      ? `Mỗi hàng đánh số từ ${start} đến ${start + count - 1}.`
      : `Mỗi lần lưu tối đa ${maxSeatsPerBatch} ghế.`;

  function goTo(next: AdminStep) {
    setFailure('');
    setMessage('');
    setSeatToRemove(null);
    setConfirmCloseSales(false);
    setStep(next);
  }

  function editEvent(event: Event | null) {
    setDraft(event);
    setTitle(event?.title ?? '');
    setDescription(event?.description ?? '');
    setPerformers(event?.performers ?? '');
    setPrice(event?.priceMinor ?? '');
    setDates(event ? {
      saleStartsAt: localTime(new Date(event.saleStartsAt)),
      saleEndsAt: localTime(new Date(event.saleEndsAt)),
      startsAt: localTime(new Date(event.startsAt)),
    } : {});
    setEditing(true);
    goTo('event');
  }

  function selectVenue(selected: Venue) {
    setVenue(selected);
    setDraft(null);
    setEditing(false);
    setShowSavedSeats(false);
    goTo('seats');
  }

  async function submit(event: FormEvent<HTMLElement> | null, request: () => Promise<void>) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure('');
    setMessage('');
    try { await request(); }
    catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setFailure(code === 'DUPLICATE_SEAT' ? 'Có ghế trùng trong khu vực và hàng đã chọn. Kiểm tra số ghế rồi thử lại.'
        : code === 'SEAT_IN_USE' ? 'Ghế đã nằm trong sơ đồ của một sự kiện công bố.'
        : code === 'EVENT_IMAGE_LIMIT' ? 'Sự kiện chỉ có thể lưu tối đa 5 ảnh.'
        : code === 'INVALID_EVENT_IMAGE_TYPE' ? 'Chỉ tải được ảnh JPEG, PNG hoặc WebP.'
        : error instanceof ApiError && error.status === 413 ? 'Mỗi ảnh chỉ được tối đa 2 MB.'
        : code === 'EVENT_NOT_PUBLISHABLE' ? 'Thêm từ 1 đến 2.000 ghế trước khi mở bán.'
        : code === 'EVENT_ALREADY_PUBLISHED' ? 'Sự kiện đã công bố. Quay lại danh sách để xem trạng thái mới nhất.'
        : code === 'FORBIDDEN' ? 'Tài khoản này không có quyền quản trị.'
        : 'Kiểm tra thông tin và thử lại.');
    } finally { setBusy(false); }
  }

  async function createVenue() {
    const created = await privateRequest<components['schemas']['Venue']>('/admin/venues', {
      method: 'POST', body: JSON.stringify({ name: venueName }),
    });
    selectVenue({ ...created, seatCount: 0 });
  }

  async function createSeats() {
    if (!venue) return;
    const zone = section.trim();
    if (!zone || zone.length > 40 || !rowLabels.length || rowLabels.some(label => label.length > 24)) {
      setFailure('Nhập khu vực và ít nhất một tên hàng hợp lệ.');
      return;
    }
    if (!totalSeats || totalSeats > maxSeatsPerBatch || (mode === 'manual' && manualNumbers.some(label => label.length > 24))) {
      setFailure(`Nhập số ghế hợp lệ. Mỗi lần có thể thêm từ 1 đến ${maxSeatsPerBatch} ghế.`);
      return;
    }
    const seatNumbers = mode === 'manual'
      ? manualNumbers : Array.from({ length: seatsPerRow }, (_, index) => String(start + index));
    if (new Set(rowLabels).size !== rowLabels.length || new Set(seatNumbers).size !== seatNumbers.length) {
      setFailure('Tên hàng và số ghế trong danh sách cần khác nhau.');
      return;
    }
    const items = rowLabels.flatMap(rowLabel => seatNumbers.map(seatNumber => ({ section: zone, rowLabel, seatNumber })));
    await privateRequest(`/admin/venues/${venue.id}/seats`, { method: 'POST', body: JSON.stringify({ items }) });
    setVenue({ ...venue, seatCount: venue.seatCount + items.length });
    setMessage(`Đã lưu ${items.length} ghế trong ${rowLabels.length} hàng.`);
  }

  async function removeSeat(seat: Seat) {
    if (!venue) return;
    await privateRequest<void>(`/admin/venues/${venue.id}/seats/${seat.id}`, { method: 'DELETE' });
    setVenue({ ...venue, seatCount: Math.max(0, venue.seatCount - 1) });
    setSeatToRemove(null);
    setMessage(`Đã xóa ghế ${seat.seatNumber}, hàng ${seat.rowLabel}.`);
  }

  async function saveEvent() {
    if (!venue) return;
    if (draft?.status === 'PUBLISHED') {
      const saved = await privateRequest<Event>(`/admin/events/${draft.id}/promotion`, {
        method: 'PUT', body: JSON.stringify({ description, performers }),
      });
      editEvent(saved);
      onCatalogChange();
      setMessage('Đã cập nhật giới thiệu và ca sĩ tham gia.');
      return;
    }
    const { saleStartsAt, saleEndsAt, startsAt } = dates;
    if (!saleStartsAt || !saleEndsAt || !startsAt) {
      setFailure('Điền đủ giờ bắt đầu bán, kết thúc bán và giờ diễn.');
      return;
    }
    function eventDate(field: DateField, value: ISODateTimeString) {
      const previous = draft && new Date(draft[field]);
      return previous && localTime(previous) === value ? previous : new Date(value);
    }
    const saleStart = eventDate('saleStartsAt', saleStartsAt);
    const saleEnd = eventDate('saleEndsAt', saleEndsAt);
    const eventStart = eventDate('startsAt', startsAt);
    if (!(saleStart < saleEnd && saleEnd <= eventStart)) {
      setFailure('Giờ bắt đầu bán phải trước giờ kết thúc bán. Giờ diễn phải từ giờ kết thúc bán trở đi.');
      return;
    }
    const input: Draft = {
      title, description, performers, priceMinor, currency: 'VND',
      saleStartsAt: saleStart.toISOString(), saleEndsAt: saleEnd.toISOString(), startsAt: eventStart.toISOString(),
    };
    const saved = draft?.status === 'DRAFT'
      ? await privateRequest<Event>(`/admin/events/${draft.id}`, { method: 'PUT', body: JSON.stringify(input) })
      : await privateRequest<Event>('/admin/events', { method: 'POST', body: JSON.stringify({ ...input, venueId: venue.id }) });
    editEvent(saved);
    setMessage(draft ? 'Đã lưu thay đổi bản nháp.' : 'Đã tạo sự kiện nháp.');
  }

  async function uploadImages(files: File[]) {
    if (!draft) return;
    if (files.length > eventImageLimit || files.some(file => file.size > eventImageMaxBytes)) {
      setFailure('Chọn tối đa 5 ảnh, mỗi ảnh không quá 2 MB.');
      return;
    }
    const body = new FormData();
    for (const file of files) body.append('images', file);
    const { items } = await privateRequest<{ items: components['schemas']['EventImage'][] }>(
      `/admin/events/${draft.id}/images`, { method: 'POST', body },
    );
    setDraft({ ...draft, images: items });
    setMessage('Đã lưu ảnh sự kiện.');
  }

  async function removeImage(imageId: string) {
    if (!draft) return;
    await privateRequest(`/admin/events/${draft.id}/images/${imageId}`, { method: 'DELETE' });
    setDraft({ ...draft, images: draft.images?.filter(image => image.id !== imageId) });
    setMessage('Đã xóa ảnh sự kiện.');
  }

  function fillExampleSchedule() {
    const now = Date.now();
    setDates({
      saleStartsAt: localTime(new Date(now - 5 * 60_000)),
      saleEndsAt: localTime(new Date(now + 24 * 3_600_000)),
      startsAt: localTime(new Date(now + 25 * 3_600_000)),
    });
  }

  async function publish() {
    if (!draft || hasDraftEdits) return;
    setDraft(await privateRequest<Event>(`/admin/events/${draft.id}/publish`, { method: 'POST' }));
    setMessage('Đã công bố sự kiện.');
    onCatalogChange();
  }

  async function closeSales() {
    if (!draft || draft.status !== 'PUBLISHED') return;
    const closed = await privateRequest<Event>(`/admin/events/${draft.id}/close-sales`, { method: 'POST' });
    setDraft(closed);
    setConfirmCloseSales(false);
    onCatalogChange();
    setMessage('Đã đóng bán vé sự kiện.');
  }

  return (
    <Dialog isOpen onOpenChange={open => { if (!open && !busy) close(); }} width="min(44rem, 94vw)"
      maxHeight="90dvh" purpose="form">
      <Layout header={
        <VStack gap={2}>
          <DialogHeader title="Quản trị sự kiện" onOpenChange={open => { if (!open && !busy) close(); }} />
          <HStack role="group" aria-label="Các bước quản trị" gap={1} paddingInline={2} style={{ flexWrap: 'wrap' }}>
            {adminSteps.map(item => (
              <Button key={item.id} label={item.label} size="sm" variant={step === item.id ? 'secondary' : 'ghost'}
                aria-current={step === item.id ? 'step' : undefined}
                isDisabled={busy || (!venue && (item.id === 'event' || item.id === 'seats'))}
                onClick={() => goTo(item.id)} />
            ))}
          </HStack>
        </VStack>
      }>
        <LayoutContent key={`${step}-${step === 'event' && editing}`}>
          <VStack gap={3} paddingBlock={3}>
            {venue && step !== 'report' && <Text color="secondary">{venue.name} · {venue.seatCount} ghế đã lưu</Text>}
            {step === 'report' && <SalesReportPanel />}
            {step === 'venue' && (
              <VStack gap={4}>
                <VStack gap={2}>
                  <Heading level={3}>Địa điểm đã lưu</Heading>
                  <AdminList<Venue> path="/admin/venues" empty="Chưa có địa điểm." render={item => (
                    <ListItem key={item.id} label={item.name} description={`${item.seatCount} ghế · Mã ${item.id.slice(0, 8)}`}
                      endContent={<Button label={`Chọn ${item.name}`} size="sm" isDisabled={busy} onClick={() => selectVenue(item)} />} />
                  )} />
                </VStack>
                <VStack as="form" gap={3} onSubmit={event => void submit(event, createVenue)}>
                  <Heading level={3}>Tạo địa điểm</Heading>
                  <TextInput label="Tên địa điểm" value={venueName} onChange={setVenueName} isRequired />
                  <HStack justify="end">
                    <Button label="Tạo địa điểm" variant="primary" type="submit" isLoading={busy} />
                  </HStack>
                </VStack>
              </VStack>
            )}
            {step === 'seats' && venue && (
              <>
              <VStack as="form" gap={3} onSubmit={event => void submit(event, createSeats)}>
                <Heading level={3}>Thêm ghế</Heading>
                <TextInput label="Khu vực" value={section} onChange={setSection} isRequired />
                <TextInput label="Hàng ghế" value={rows} onChange={setRows}
                  description="Nhập một hoặc nhiều hàng, cách nhau bằng dấu phẩy. Ví dụ A, B, C." isRequired />
                <HStack role="group" aria-label="Cách đánh số ghế" gap={1} style={{ flexWrap: 'wrap' }}>
                  <ToggleButton label="Đánh số liên tiếp" isPressed={mode === 'sequence'}
                    onPressedChange={() => setMode('sequence')} />
                  <ToggleButton label="Nhập từng số" isPressed={mode === 'manual'} onPressedChange={() => setMode('manual')} />
                </HStack>
                {mode === 'sequence' ? (
                  <HStack gap={2} style={{ flexWrap: 'wrap' }}>
                    <TextInput label="Số bắt đầu" value={firstNumber} onChange={setFirstNumber} inputMode="numeric" isRequired />
                    <TextInput label="Số ghế mỗi hàng" value={rowSize} onChange={setRowSize} inputMode="numeric" isRequired />
                  </HStack>
                ) : (
                  <TextInput label="Danh sách số ghế" value={numbers} onChange={setNumbers}
                    description="Các số hoặc mã ghế cách nhau bằng dấu phẩy. Ví dụ 1, 3, VIP-1." isRequired />
                )}
                <Card padding={3}>
                  <VStack gap={1}>
                    <Text weight="semibold">{rowLabels.length} hàng × {seatsPerRow} ghế = {totalSeats} ghế</Text>
                    <Text color="secondary">{previewNote}</Text>
                  </VStack>
                </Card>
                <HStack justify="end" gap={2} style={{ flexWrap: 'wrap' }}>
                  {venue.seatCount > 0 && <Button label="Tiếp tục tạo sự kiện" isDisabled={busy} onClick={() => editEvent(null)} />}
                  <Button label="Thêm ghế" variant="primary" type="submit" isLoading={busy} />
                </HStack>
              </VStack>
              <VStack gap={2} align="start">
                <Button label={showSavedSeats ? 'Ẩn ghế đã lưu' : 'Xem ghế đã lưu'} variant="ghost"
                  aria-expanded={showSavedSeats} onClick={() => {
                    setSeatToRemove(null);
                    setShowSavedSeats(current => !current);
                  }} />
                {showSavedSeats && seatToRemove && <VStack gap={1} align="start">
                  <Text>Xóa ghế {seatToRemove.seatNumber}, hàng {seatToRemove.rowLabel}, khu vực {seatToRemove.section}?</Text>
                  <HStack gap={1} style={{ flexWrap: 'wrap' }}>
                    <Button label="Quay lại" size="sm" isDisabled={busy} onClick={() => setSeatToRemove(null)} />
                    <Button label="Xác nhận xóa" variant="destructive" size="sm" isLoading={busy}
                      onClick={() => void submit(null, () => removeSeat(seatToRemove))} />
                  </HStack>
                </VStack>}
                {showSavedSeats && <AdminList<Seat> key={`${venue.id}-${venue.seatCount}`}
                  path={`/admin/venues/${venue.id}/seats`} empty="Chưa có ghế tại địa điểm này." render={item => (
                    <ListItem key={item.id} label={`Hàng ${item.rowLabel} · Ghế ${item.seatNumber}`} description={item.section}
                      endContent={<Button label="Xóa ghế" aria-label={`Xóa ghế ${item.seatNumber}, hàng ${item.rowLabel}, ${item.section}`}
                        size="sm" isDisabled={busy} onClick={() => setSeatToRemove(item)} />} />
                  )} />}
              </VStack>
              </>
            )}
            {step === 'event' && venue && !editing && (
              <VStack gap={2}>
                <HStack justify="between" align="center" gap={2} style={{ flexWrap: 'wrap' }}>
                  <Heading level={3}>Sự kiện tại {venue.name}</Heading>
                  <Button label="Tạo sự kiện" variant="primary" onClick={() => editEvent(null)} />
                </HStack>
                <AdminList<Event> key={venue.id} path={`/admin/venues/${venue.id}/events`} empty="Chưa có sự kiện tại địa điểm này."
                  render={item => <ListItem key={item.id} label={item.title}
                    description={`${item.status === 'DRAFT' ? 'Bản nháp' : item.salesClosedAt ? 'Đã đóng bán vé' : 'Đã công bố'}
                      · ${formatDate(item.startsAt)} · ${formatPrice(item.priceMinor)}`}
                    endContent={item.status === 'DRAFT'
                      ? <Button label={`Chỉnh sửa ${item.title}`} size="sm" onClick={() => editEvent(item)} />
                      : <HStack gap={1} style={{ flexWrap: 'wrap' }}>
                          <Button label="Giới thiệu" aria-label={`Chỉnh sửa giới thiệu ${item.title}`} size="sm" onClick={() => editEvent(item)} />
                          <Button label="Check-in" aria-label={`Check-in ${item.title}`} size="sm" onClick={() => onCheckIn(item)} />
                        </HStack>} />} />
              </VStack>
            )}
            {step === 'event' && editing && (
              <VStack as="form" gap={3} onSubmit={event => void submit(event, saveEvent)}>
                <HStack justify="between" align="center" gap={2} style={{ flexWrap: 'wrap' }}>
                  <Heading level={3}>{draft?.status === 'DRAFT' ? 'Chỉnh sửa bản nháp' : 'Thông tin sự kiện'}</Heading>
                  <Button label="Danh sách sự kiện" variant="ghost" isDisabled={busy}
                    onClick={() => { goTo('event'); setEditing(false); }} />
                </HStack>
                {draft?.status === 'PUBLISHED' && <Text size="lg" weight="bold">{draft.title}</Text>}
                {draft?.status !== 'PUBLISHED' && <TextInput label="Tên sự kiện" value={title} onChange={setTitle} isRequired />}
                <TextArea label="Giới thiệu sự kiện" value={description} onChange={setDescription} rows={4} htmlMaxLength={2000}
                  placeholder="Giới thiệu chương trình và những điểm nổi bật." />
                <TextArea label="Ca sĩ tham gia" value={performers} onChange={setPerformers} rows={3} htmlMaxLength={1200}
                  description="Mỗi dòng ghi một tên ca sĩ và vài từ giới thiệu. Có thể để trống nếu chưa công bố." />
                {draft?.status === 'PUBLISHED' && <>
                  {draft.salesClosedAt && <Text weight="semibold">Đã đóng bán vé lúc {formatDate(draft.salesClosedAt)}</Text>}
                  <HStack justify="end" gap={2} style={{ flexWrap: 'wrap' }}>
                    {!draft.salesClosedAt && !confirmCloseSales && <Button label="Đóng bán vé" variant="destructive"
                      isDisabled={busy} onClick={() => setConfirmCloseSales(true)} />}
                    <Button label="Check-in" onClick={() => onCheckIn(draft)} />
                    <Button label="Lưu giới thiệu" type="submit" variant="primary" isDisabled={!hasPromotionEdits} isLoading={busy} />
                  </HStack>
                  {confirmCloseSales && <VStack gap={2}>
                    <Text>Khách sẽ dừng giữ ghế mới. Lượt giữ đang còn hạn vẫn có thể thanh toán.</Text>
                    <HStack justify="end" gap={2} style={{ flexWrap: 'wrap' }}>
                      <Button label="Quay lại" isDisabled={busy} onClick={() => setConfirmCloseSales(false)} />
                      <Button label="Xác nhận đóng bán vé" variant="destructive" isLoading={busy}
                        onClick={() => void submit(null, closeSales)} />
                    </HStack>
                  </VStack>}
                </>}
                {draft?.status !== 'PUBLISHED' && <>
                <TextInput label="Giá vé (VND)" value={priceMinor} onChange={setPrice} inputMode="numeric" isRequired />
                <HStack justify="between" align="center" gap={2} style={{ flexWrap: 'wrap' }}>
                  <Heading level={4}>Lịch mở bán</Heading>
                  <Button label="Điền lịch mẫu" size="sm" variant="ghost" onClick={fillExampleSchedule} />
                </HStack>
                {dateFields.map(field => (
                  <DateTimeInput key={field.name} label={field.label} value={dates[field.name]} presentation="native"
                    timeLabel={`Giờ ${field.label.toLowerCase()}`} hourFormat="24h"
                    onChange={value => setDates(current => ({ ...current, [field.name]: value }))} isRequired />
                ))}
                {draft?.status === 'DRAFT' ? <AdminEventImages eventId={draft.id} images={draft.images ?? []} busy={busy}
                  upload={files => void submit(null, () => uploadImages(files))}
                  remove={id => void submit(null, () => removeImage(id))} />
                  : <Text color="secondary" size="sm">Tạo bản nháp để thêm ảnh bìa và ảnh giới thiệu.</Text>}
                <HStack justify="end" gap={2} style={{ flexWrap: 'wrap' }}>
                  <Button label={draft?.status === 'DRAFT' ? 'Lưu thay đổi' : 'Tạo bản nháp'} type="submit"
                    variant={hasDraftEdits || !draft ? 'primary' : 'secondary'} isLoading={busy} />
                  {draft?.status === 'DRAFT' && <Button label={`Công bố ${draft.title}`} variant="primary"
                    isDisabled={busy || hasDraftEdits} onClick={() => void submit(null, publish)} />}
                </HStack>
                {hasDraftEdits && <Text color="secondary">Lưu thay đổi trước khi công bố.</Text>}
                </>}
              </VStack>
            )}
            {message && <Banner status="success" title={message} role="status" />}
            {failure && <Banner status="error" title={failure} role="alert" />}
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
