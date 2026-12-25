import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useRef, useState } from 'react';
import type { components } from './generated/catalog';
import { privateRequest } from './session';

type EventImage = components['schemas']['EventImage'];
export const eventImageLimit = 5;
export const eventImageMaxBytes = 2 * 1024 * 1024;

function DraftImage({ path, label }: { path: string; label: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    void privateRequest(path, { signal, headers: { Accept: 'image/*' } }, response => response.blob()).then(blob => {
      if (signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (failed) return <Text color="secondary">Không tải được ảnh.</Text>;
  if (!src) return <Text role="status" color="secondary">Đang tải ảnh…</Text>;
  return <img src={src} alt={label} width={160} height={90}
    style={{ width: '100%', aspectRatio: '16 / 9', objectFit: 'cover', borderRadius: 'var(--radius-element)' }}
    onError={() => setFailed(true)} />;
}

export function AdminEventImages({ eventId, images, busy, upload, remove }: {
  eventId: string; images: EventImage[]; busy: boolean; upload: (files: File[]) => void; remove: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const path = `/admin/events/${eventId}/images`;
  return <VStack as="section" gap={2} aria-label="Thư viện ảnh sự kiện">
    <HStack justify="between" align="center" gap={2} style={{ flexWrap: 'wrap' }}>
      <Heading level={4}>Ảnh sự kiện ({images.length}/{eventImageLimit})</Heading>
      <Button label="Chọn ảnh sự kiện" size="sm" isDisabled={busy || images.length >= eventImageLimit}
        onClick={() => input.current?.click()} />
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden aria-label="Chọn tệp ảnh sự kiện"
        onChange={event => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) upload(files);
        }} />
    </HStack>
    <Text color="secondary" size="sm">JPEG, PNG hoặc WebP, tối đa 2 MB mỗi ảnh. Ảnh đầu tiên là ảnh bìa.</Text>
    {images.length > 0 && <HStack gap={2} align="start" style={{ flexWrap: 'wrap' }}>
      {images.map((image, index) => {
        const label = index === 0 ? 'Ảnh bìa sự kiện' : `Ảnh sự kiện ${index + 1}`;
        return <VStack key={image.id} gap={1} style={{ flex: '0 1 10rem', minWidth: 0 }}>
          <DraftImage path={`${path}/${image.id}`} label={label} />
          <HStack justify="between" align="center" gap={1}>
            <Text size="sm">{index === 0 ? 'Ảnh bìa' : `Ảnh ${index + 1}`}</Text>
            <Button label={`Xóa ảnh ${index + 1}`} size="sm" variant="ghost" isDisabled={busy} onClick={() => remove(image.id)} />
          </HStack>
        </VStack>;
      })}
    </HStack>}
  </VStack>;
}
