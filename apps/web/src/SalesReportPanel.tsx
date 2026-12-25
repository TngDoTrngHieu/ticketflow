import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { List, ListItem } from '@astryxdesign/core/List';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useRef, useState } from 'react';
import { formatDate, formatPrice } from './catalog';
import type { components } from './generated/payments';
import { privateRequest } from './session';
import { downloadSalesCsv } from './sales-csv';

type Report = components['schemas']['SalesReport'];
const integer = new Intl.NumberFormat('vi-VN');

function ExportSales({ search }: { search: string }) {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle');
  useEffect(() => () => active.current?.abort(), []);

  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState('busy');
    try {
      await downloadSalesCsv(search, controller.signal);
      setState('idle');
    } catch {
      if (!controller.signal.aborted) setState('error');
    } finally {
      active.current = null;
    }
  }

  return <>
    <Button label={state === 'busy' ? 'Đang xuất CSV…' : 'Xuất CSV'} isDisabled={state === 'busy'} onClick={download} />
    {state === 'error' && <Banner role="alert" status="error" title="Không thể xuất đủ dữ liệu. Vui lòng thử xuất lại." />}
  </>;
}

export function SalesReportPanel() {
  const [search, setSearch] = useState('');
  const [request, setRequest] = useState<{ search: string; cursor: string | null }>({ search: '', cursor: null });
  const [report, setReport] = useState<Report>();
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ search: request.search });
    if (request.cursor) params.set('cursor', request.cursor);
    void privateRequest<Report>(`/admin/sales-reports?${params}`, { signal }).then(next => {
      if (signal.aborted) return;
      setReport(previous => request.cursor && previous ? { ...next, items: [...previous.items, ...next.items] } : next);
      setState('ready');
    }).catch(() => { if (!signal.aborted) setState('error'); });
    return () => controller.abort();
  }, [request]);

  function load(term: string, cursor: string | null) {
    if (!cursor) setReport(undefined);
    setState('loading');
    setRequest({ search: term.trim(), cursor });
  }

  const summary = report?.summary;
  const metrics = summary ? [
    { label: 'Vé đã bán', value: integer.format(summary.soldTickets) },
    { label: 'Tổng số ghế', value: integer.format(summary.seatCapacity) },
    { label: 'Đã check-in', value: integer.format(summary.checkedInTickets) },
    { label: 'Doanh thu ghi nhận', value: formatPrice(summary.revenueMinor) },
  ] : [];

  return <VStack gap={3} aria-busy={state === 'loading'}>
    <Heading level={3}>Báo cáo bán vé</Heading>
    <VStack as="form" gap={2} onSubmit={event => { event.preventDefault(); load(search, null); }}>
      <TextInput label="Tìm sự kiện hoặc địa điểm" type="search" value={search} onChange={setSearch} hasClear />
      <HStack gap={2} style={{ flexWrap: 'wrap' }}>
        <Button label="Tìm kiếm" variant="primary" type="submit" isDisabled={state === 'loading'} />
        <Button label="Tải lại báo cáo" isDisabled={state === 'loading'}
          onClick={() => { setSearch(request.search); load(request.search, null); }} />
      </HStack>
    </VStack>
    {report && summary && <>
      <Card padding={3}>
        <VStack gap={2}>
          <Heading level={4}>Tổng hợp {integer.format(summary.events)} sự kiện</Heading>
          <HStack gap={3} style={{ flexWrap: 'wrap' }}>
            {metrics.map(({ label, value }) => <VStack key={label} gap={1} style={{ flex: '1 1 8rem' }}>
              <Text color="secondary" size="sm">{label}</Text>
              <Text weight="bold" size="lg">{value}</Text>
            </VStack>)}
          </HStack>
          <Text color="secondary" size="sm">Doanh thu đã trừ tiền hoàn và bao gồm thanh toán giả lập.</Text>
          {state === 'ready' && summary.events > 0 && <HStack gap={2} style={{ flexWrap: 'wrap' }}>
            <ExportSales search={request.search} />
            <Text color="secondary" size="sm">Tất cả sự kiện{request.search ? ` khớp với “${request.search}”` : ''}, kể cả các trang chưa tải.</Text>
          </HStack>}
        </VStack>
      </Card>
      {report.items.length > 0 && <List hasDividers edge="flush">
        {report.items.map(event => <ListItem key={event.id} label={event.title} description={
          <VStack gap={1}>
            <Text color="secondary" size="sm">{event.venueName} · {formatDate(event.startsAt)}</Text>
            <Text size="sm">{integer.format(event.soldTickets)}/{integer.format(event.seatCapacity)} vé · {integer.format(event.checkedInTickets)} check-in</Text>
            <Text weight="semibold">{formatPrice(event.revenueMinor)}</Text>
            <ProgressBar label={`Tỷ lệ lấp đầy ${event.title}`} value={event.soldTickets} max={Math.max(1, event.seatCapacity)}
              isLabelHidden hasValueLabel />
          </VStack>
        } />)}
      </List>}
      {state === 'ready' && report.items.length === 0 && <Text color="secondary">Không có sự kiện đã công bố phù hợp.</Text>}
      {state === 'ready' && report.nextCursor && <Button label="Tải thêm sự kiện" onClick={() => load(request.search, report.nextCursor)} />}
    </>}
    {state === 'loading' && <Text role="status">Đang tải báo cáo…</Text>}
    {state === 'error' && <>
      <Banner role="alert" status="error" title="Không tải được báo cáo." />
      <Button label="Thử lại" onClick={() => load(request.search, request.cursor)} />
    </>}
  </VStack>;
}
