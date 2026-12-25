import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { TopNav } from '@astryxdesign/core/TopNav';
import { VStack } from '@astryxdesign/core/VStack';
import { lazy, Suspense, useEffect, useState } from 'react';
import { demoEvents, fetchEvent, fetchEvents, formatDate, formatPrice, searchable, type DisplayEvent, type EventKind } from './catalog';
import { useSession } from './session';
import type { SupportAction } from './support-chat';

type Catalog = { items: DisplayEvent[]; mode: 'loading' | 'live' | 'preview'; cursor: string | null };
const initialCatalog: Catalog = { items: [], mode: 'loading', cursor: null };
const pageWidth = '78rem';
const kinds: EventKind[] = ['Âm nhạc', 'Hội thảo', 'Nghệ thuật'];
const EventDialog = lazy(() => import('./EventDialog').then(module => ({ default: module.EventDialog })));
const AccountDialog = lazy(() => import('./AccountDialog').then(module => ({ default: module.AccountDialog })));
const AdminDialog = lazy(() => import('./AdminDialog').then(module => ({ default: module.AdminDialog })));
const TicketsDialog = lazy(() => import('./TicketsDialog').then(module => ({ default: module.TicketsDialog })));
const CheckInDialog = lazy(() => import('./CheckInDialog').then(module => ({ default: module.CheckInDialog })));
const SupportChat = lazy(() => import('./SupportChat'));

function Brand() {
  return (
    <HStack gap={1.5} align="center">
      <HStack aria-hidden="true" align="center" justify="center" width="2.25rem" height="2.25rem"
        style={{ borderRadius: 'var(--radius-element)', background: 'var(--tf-hero-ink)', color: 'var(--tf-hero-action)' }}>
        <Icon icon="calendar" color="inherit" size="sm" />
      </HStack>
      <Text size="xl" weight="bold" style={{ color: 'var(--tf-ink)', letterSpacing: '-0.045em' }}>TicketFlow</Text>
    </HStack>
  );
}

function EventCard({ event, onOpen }: { event: DisplayEvent; onOpen: () => void }) {
  return (
    <Card padding={0} width="100%" style={{
      overflow: 'hidden', background: 'var(--tf-card-surface)', borderColor: 'var(--tf-line)', height: '100%',
    }}>
      <VStack as="article" height="100%">
        <img src={event.artwork} width={760} height={430} alt="" loading="lazy"
          style={{ width: '100%', aspectRatio: '16 / 9', height: 'auto', objectFit: 'cover', display: 'block' }} />
        <VStack padding={4} gap={2} style={{ flex: 1 }}>
          <HStack gap={1.5} align="center" style={{ flexWrap: 'wrap', color: 'var(--color-text-accent)' }}>
            <Icon icon="calendar" size="sm" color="inherit" />
            <time dateTime={event.startsAt}>
              <Text color="inherit" size="sm" weight="semibold">{formatDate(event.startsAt)}</Text>
            </time>
          </HStack>
          <Heading level={3} weight="bold" style={{ letterSpacing: '-0.035em' }}>{event.title}</Heading>
          {(event.kind || event.location) && <Text as="p" color="secondary">{[event.kind, event.location].filter(Boolean).join(' · ')}</Text>}
          {event.salesClosedAt && <Text size="sm" color="secondary">Đã đóng bán vé</Text>}
          {event.description && <Text as="p" color="secondary" style={{ display: '-webkit-box', WebkitLineClamp: 3,
            WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>{event.description}</Text>}
          <HStack justify="between" align="center" gap={2} paddingBlockStart={2}
            style={{ borderTop: 'thin solid var(--tf-line)', marginBlockStart: 'auto', flexWrap: 'wrap' }}>
            <Text weight="bold">{formatPrice(event.priceMinor)}</Text>
            <Button label="Chi tiết" variant="ghost" endContent={<Icon icon="chevronRight" color="inherit" size="sm" />}
              aria-label={`Chi tiết ${event.title}`} onClick={onOpen} />
          </HStack>
        </VStack>
      </VStack>
    </Card>
  );
}

export function App() {
  const narrow = useMediaQuery('(max-width: 42rem)');
  const [catalog, setCatalog] = useState(initialCatalog);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<EventKind | null>(null);
  const [event, setEvent] = useState<DisplayEvent | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const user = useSession()?.user ?? null;
  const [adminOpen, setAdminOpen] = useState(false);
  const [ticketsOpen, setTicketsOpen] = useState(false);
  const [support, setSupport] = useState<'idle' | 'open' | 'closed'>('idle');
  const [checkInEvent, setCheckInEvent] = useState<{ id: string; title: string } | null>(null);
  const [refreshCatalog, setRefreshCatalog] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);

  function openEvent(value: DisplayEvent | null) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set('event', value.id);
    else url.searchParams.delete('event');
    window.history.replaceState(null, '', url);
    setEvent(value);
  }

  function navigateSupport(action: SupportAction) {
    setSupport('closed');
    if (action === 'tickets') {
      if (user?.role === 'BUYER') setTicketsOpen(true);
      else setAccountOpen(true);
      return;
    }
    setQuery('');
    setKind(null);
    requestAnimationFrame(() => document.getElementById('su-kien')?.scrollIntoView({ block: 'start' }));
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    const selection = url.searchParams.get('event');
    if (!selection) return;
    // Keep the event deep link, discard gateway data before navigation or sharing.
    if (url.searchParams.has('orderId') || [...url.searchParams.keys()].some(key => key.startsWith('vnp_'))) {
      url.search = '';
      url.searchParams.set('event', selection);
      window.history.replaceState(null, '', url);
    }
    const controller = new AbortController();
    void fetchEvent(selection, controller.signal).then(value => {
      if (!controller.signal.aborted) setEvent(value);
    }).catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const fallback = () => setCatalog({ mode: 'preview', items: demoEvents, cursor: null });
    void fetchEvents(undefined, controller.signal)
      .then(page => { if (page.items.length) setCatalog({ mode: 'live', items: page.items, cursor: page.nextCursor }); else fallback(); })
      .catch(() => { if (!controller.signal.aborted) fallback(); });
    return () => controller.abort();
  }, [refreshCatalog]);

  async function loadMore() {
    if (!catalog.cursor || loadingMore) return;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const page = await fetchEvents(catalog.cursor);
      setCatalog(previous => ({ ...previous, items: [...previous.items, ...page.items], cursor: page.nextCursor }));
    } catch {
      setMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  const visible = catalog.items.filter(item => (!kind || item.kind === kind)
    && searchable(`${item.title} ${item.kind ?? ''} ${item.location ?? ''} ${item.description ?? ''}`).includes(searchable(query.trim())));

  return (
    <AppShell variant="surface" height="auto" contentPadding={0}
      topNav={<TopNav label="Điều hướng TicketFlow" heading={<Brand />}
        endContent={<HStack gap={1}>
          {user?.role === 'BUYER' && <Button label="Vé của tôi" onClick={() => setTicketsOpen(true)} />}
          {user?.role === 'ADMIN' && <Button label="Quản trị" onClick={() => setAdminOpen(true)} />}
          <Button label={user ? 'Tài khoản' : 'Đăng nhập'} variant="secondary" onClick={() => setAccountOpen(true)} />
        </HStack>}
        style={{ maxWidth: pageWidth, marginInline: 'auto', width: '100%' }} />}>
      <VStack width="100%" maxWidth={pageWidth} gap={8} paddingInline={4} paddingBlockStart={5} paddingBlockEnd={10}
        style={{ marginInline: 'auto' }}>
        <VStack as="section" aria-labelledby="hero-title" minHeight="clamp(23rem, 36vw, 28rem)"
          justify="center" align="start" gap={4}
          style={{
            borderRadius: 'var(--radius-container)', padding: 'clamp(1.5rem, 5vw, 4rem)',
            backgroundColor: 'var(--tf-hero-surface)',
            backgroundImage: narrow
              ? 'linear-gradient(90deg, var(--tf-hero-ink), color-mix(in srgb, var(--tf-hero-ink) 56%, transparent)), url(/event-art/hero.webp)'
              : 'linear-gradient(90deg, var(--tf-hero-ink) 5%, color-mix(in srgb, var(--tf-hero-ink) 92%, transparent) 33%, transparent 80%), url(/event-art/hero.webp)',
            backgroundSize: 'cover', backgroundPosition: narrow ? 'center, 72% center' : 'center, right center',
            color: 'var(--tf-hero-text)',
          }}>
          <Heading id="hero-title" level={1} color="inherit" weight="bold"
            style={{ fontSize: 'clamp(2.6rem, 5.5vw, 5rem)', lineHeight: 1.02, letterSpacing: '-0.05em', maxWidth: '10.5ch' }}>
            Những đêm đáng nhớ.
          </Heading>
          <Text as="p" color="inherit" size="lg" style={{ color: 'var(--tf-hero-muted)', maxWidth: '32ch', lineHeight: 1.55 }}>
            Tìm sự kiện bạn thích và khám phá chỗ ngồi trước khi đặt vé.
          </Text>
          <Button label="Khám phá sự kiện" href="#su-kien" variant="primary" size="lg"
            endContent={<Icon icon="chevronRight" color="inherit" size="sm" />}
            style={{ backgroundColor: 'var(--tf-hero-action)', color: 'var(--tf-hero-ink)', minHeight: '2.75rem' }} />
        </VStack>

        <VStack as="section" id="su-kien" aria-labelledby="catalog-title" gap={4} style={{ scrollMarginTop: '5rem' }}>
          <HStack justify="between" align="end" gap={2} style={{ flexWrap: 'wrap' }}>
            <VStack gap={1}>
              <Heading id="catalog-title" level={2} weight="bold" style={{ fontSize: 'clamp(1.8rem, 3vw, 2.5rem)', letterSpacing: '-0.055em' }}>
                Sự kiện sắp tới
              </Heading>
              {catalog.mode === 'preview' && <Text size="sm" color="secondary">Đang hiển thị 3 sự kiện mẫu</Text>}
            </VStack>
            <TextInput label="Tìm sự kiện" type="search" isLabelHidden size="lg" hasClear
              placeholder="Tìm tên sự kiện…" startIcon={<Icon icon="search" size="sm" />} value={query} onChange={setQuery}
              width="min(100%, 19rem)" />
          </HStack>
          {catalog.mode === 'preview' && (
            <HStack role="group" aria-label="Lọc thể loại" gap={1.5} style={{ flexWrap: 'wrap' }}>
              <ToggleButton label="Tất cả" isPressed={kind === null} onPressedChange={() => setKind(null)} />
              {kinds.map(option => (
                <ToggleButton key={option} label={option} isPressed={kind === option} onPressedChange={() => setKind(option)} />
              ))}
            </HStack>
          )}
          {catalog.mode === 'loading' ? <Text role="status">Đang tải sự kiện…</Text> : visible.length ? (
            <Grid columns={{ minWidth: 258, max: 3 }} gap={4}>
              {visible.map(item => <EventCard key={item.id} event={item} onOpen={() => openEvent(item)} />)}
            </Grid>
          ) : (
            <EmptyState title="Không tìm thấy sự kiện" description="Hãy thử một từ khóa khác hoặc bỏ bộ lọc."
              icon={<Icon icon="search" />} />
          )}
          {catalog.cursor && (
            <HStack justify="center">
              <Button label={moreFailed ? 'Thử tải lại' : 'Tải thêm sự kiện'} isLoading={loadingMore} onClick={() => void loadMore()} />
            </HStack>
          )}
        </VStack>
      </VStack>
      <HStack style={{ position: 'fixed', zIndex: 10, insetInlineEnd: 'max(1rem, env(safe-area-inset-right))',
        insetBlockEnd: 'max(1rem, env(safe-area-inset-bottom))' }}>
        <Button label="Chat hỗ trợ" variant="primary" elevation="low" aria-haspopup="dialog"
          aria-expanded={support === 'open'} onClick={() => setSupport('open')} />
      </HStack>
      <Suspense fallback={null}>
        {support !== 'idle' && <SupportChat open={support === 'open'} close={() => setSupport('closed')} catalog={catalog}
          onNavigate={navigateSupport} onEvent={selected => { setSupport('closed'); openEvent(selected); }} />}
        {event && <EventDialog key={event.id} event={event} user={user} close={() => openEvent(null)}
          signIn={() => { openEvent(null); setAccountOpen(true); }} />}
        {accountOpen && <AccountDialog user={user} close={() => setAccountOpen(false)} />}
        {adminOpen && user?.role === 'ADMIN' && <AdminDialog close={() => setAdminOpen(false)}
          onCatalogChange={() => setRefreshCatalog(count => count + 1)}
          onCheckIn={selected => { setAdminOpen(false); setCheckInEvent(selected); }} />}
        {ticketsOpen && user?.role === 'BUYER' && <TicketsDialog close={() => setTicketsOpen(false)} />}
        {checkInEvent && user?.role === 'ADMIN' && <CheckInDialog event={checkInEvent} close={() => setCheckInEvent(null)} />}
      </Suspense>
    </AppShell>
  );
}
