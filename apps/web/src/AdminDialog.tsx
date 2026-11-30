import { Button } from '@astryxdesign/core/Button';
import { DateTimeInput } from '@astryxdesign/core/DateTimeInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Heading } from '@astryxdesign/core/Heading';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { useState, type ComponentProps, type FormEvent } from 'react';
import type { components, paths } from './generated/catalog';
import { ApiError, privateRequest } from './session';

type Event = components['schemas']['Event'];
type Venue = components['schemas']['Venue'];
type NewEvent = paths['/admin/events']['post']['requestBody']['content']['application/json'];

const dateFields = [
  { name: 'saleStartsAt', label: 'Bắt đầu bán' },
  { name: 'saleEndsAt', label: 'Kết thúc bán' },
  { name: 'startsAt', label: 'Giờ diễn' },
] as const;
type DateField = (typeof dateFields)[number]['name'];
type LocalTime = ComponentProps<typeof DateTimeInput>['value'];

export function AdminDialog({ close, onPublish }: { close: () => void; onPublish: () => void }) {
  const [venueName, setVenueName] = useState('');
  const [venue, setVenue] = useState<Venue | null>(null);
  const [section, setSection] = useState('Khu chính');
  const [row, setRow] = useState('A');
  const [numbers, setNumbers] = useState('');
  const [title, setTitle] = useState('');
  const [priceMinor, setPrice] = useState('');
  const [dates, setDates] = useState<Partial<Record<DateField, LocalTime>>>({});
  const [draft, setDraft] = useState<Event | null>(null);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLElement> | null, request: () => Promise<void>) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure('');
    setMessage('');
    try { await request(); }
    catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setFailure(code === 'DUPLICATE_SEAT' ? 'Ghế này đã có trong địa điểm.'
        : code === 'EVENT_NOT_PUBLISHABLE' ? 'Thêm từ 1 đến 2.000 ghế trước khi mở bán.'
        : code === 'FORBIDDEN' ? 'Tài khoản này không có quyền quản trị.'
        : 'Kiểm tra thông tin và thử lại.');
    } finally { setBusy(false); }
  }

  async function createVenue() {
    const created = await privateRequest<Venue>('/admin/venues', {
      method: 'POST', body: JSON.stringify({ name: venueName }),
    });
    setVenue(created);
    setDraft(null);
    setMessage(`Đã tạo địa điểm ${created.name}.`);
  }

  async function createSeats() {
    if (!venue) return;
    const items = numbers.split(',').map(number => ({ section, rowLabel: row, seatNumber: number.trim() }));
    await privateRequest(`/admin/venues/${venue.id}/seats`, { method: 'POST', body: JSON.stringify({ items }) });
    setNumbers('');
    setMessage(`Đã thêm ${items.length} ghế.`);
  }

  async function createEvent() {
    if (!venue) return;
    const { saleStartsAt, saleEndsAt, startsAt } = dates;
    if (!saleStartsAt || !saleEndsAt || !startsAt) throw new Error('Date fields required');
    const input: NewEvent = {
      title, priceMinor, venueId: venue.id, currency: 'VND',
      saleStartsAt: new Date(saleStartsAt).toISOString(),
      saleEndsAt: new Date(saleEndsAt).toISOString(),
      startsAt: new Date(startsAt).toISOString(),
    };
    setDraft(await privateRequest<Event>('/admin/events', { method: 'POST', body: JSON.stringify(input) }));
    setMessage('Đã tạo sự kiện nháp.');
  }

  async function publish() {
    if (!draft) return;
    setDraft(await privateRequest<Event>(`/admin/events/${draft.id}/publish`, { method: 'POST' }));
    setMessage('Đã công bố sự kiện.');
    onPublish();
  }

  return (
    <Dialog isOpen onOpenChange={open => { if (!open) close(); }} width="min(38rem, 94vw)" purpose="form">
      <Layout height="auto" header={<DialogHeader title="Quản trị sự kiện" onOpenChange={open => { if (!open) close(); }} />}>
        <LayoutContent>
          <VStack gap={4} paddingBlockEnd={4}>
            {message && <Text role="status">{message}</Text>}
            {failure && <Text role="alert">{failure}</Text>}
            <VStack as="form" gap={2} onSubmit={event => void submit(event, createVenue)}>
              <Heading level={3}>Địa điểm</Heading>
              <TextInput label="Tên địa điểm" value={venueName} onChange={setVenueName} isRequired />
              <Button label="Tạo địa điểm" type="submit" isDisabled={busy} />
            </VStack>
            {venue && (
              <>
                <VStack as="form" gap={2} onSubmit={event => void submit(event, createSeats)}>
                  <Heading level={3}>Ghế tại {venue.name}</Heading>
                  <TextInput label="Khu vực" value={section} onChange={setSection} isRequired />
                  <TextInput label="Hàng ghế" value={row} onChange={setRow} isRequired />
                  <TextInput label="Số ghế, cách nhau bằng dấu phẩy" value={numbers} onChange={setNumbers} isRequired />
                  <Button label="Thêm ghế" type="submit" isDisabled={busy} />
                </VStack>
                <VStack as="form" gap={2} onSubmit={event => void submit(event, createEvent)}>
                  <Heading level={3}>Sự kiện</Heading>
                  <TextInput label="Tên sự kiện" value={title} onChange={setTitle} isRequired />
                  {dateFields.map(field => (
                    <DateTimeInput key={field.name} label={field.label} value={dates[field.name]} presentation="native"
                      timeLabel={`Giờ ${field.label.toLowerCase()}`} hourFormat="24h"
                      onChange={value => setDates(current => ({ ...current, [field.name]: value }))} isRequired />
                  ))}
                  <TextInput label="Giá vé (VND)" value={priceMinor} onChange={setPrice} isRequired />
                  <Button label="Tạo bản nháp" type="submit" isDisabled={busy} />
                </VStack>
                {draft?.status === 'DRAFT' && <Button label={`Công bố ${draft.title}`} variant="primary"
                  isDisabled={busy} onClick={() => void submit(null, publish)} />}
              </>
            )}
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
