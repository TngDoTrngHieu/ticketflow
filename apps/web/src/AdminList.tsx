import { Button } from '@astryxdesign/core/Button';
import { List } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useState, type ReactNode } from 'react';
import { privateRequest } from './session';

type Page<T> = { items: T[]; nextCursor: string | null };

export function AdminList<T>({ path, empty, render }: {
  path: string; empty: string; render: (item: T) => ReactNode;
}) {
  const [page, setPage] = useState<Page<T>>({ items: [], nextCursor: null });
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const suffix = request.cursor ? `?cursor=${encodeURIComponent(request.cursor)}` : '';
    void privateRequest<Page<T>>(`${path}${suffix}`, { signal: controller.signal }).then(next => {
      if (controller.signal.aborted) return;
      setPage(previous => request.cursor ? { items: [...previous.items, ...next.items], nextCursor: next.nextCursor } : next);
      setStatus('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('error');
    });
    return () => controller.abort();
  }, [path, request]);

  function load(cursor: string | null) {
    setStatus('loading');
    setRequest({ cursor });
  }

  return <VStack gap={2}>
    {page.items.length > 0 && <List hasDividers edge="flush" density="compact">{page.items.map(render)}</List>}
    {status === 'ready' && page.items.length === 0 && <Text color="secondary">{empty}</Text>}
    {status === 'ready' && page.nextCursor && <Button label="Tải thêm" onClick={() => load(page.nextCursor)} />}
    {status === 'loading' && <Text role="status">Đang tải…</Text>}
    {status === 'error' && <>
      <Text role="alert">Không tải được danh sách.</Text>
      <Button label="Thử lại" onClick={() => load(request.cursor)} />
    </>}
  </VStack>;
}
