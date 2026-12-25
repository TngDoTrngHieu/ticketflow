import { Button } from '@astryxdesign/core/Button';
import { ChatMessage, ChatMessageBubble } from '@astryxdesign/core/Chat';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { useEffect, useRef, useState } from 'react';
import { formatDate, type DisplayEvent } from './catalog';
import type { operations } from './generated/support';
import { ApiError, apiRequest } from './session';
import { answerSupport, type SupportAction, type SupportAnswer, type SupportCatalog } from './support-chat';

type Turn = SupportAnswer & { id: number; sender: 'user' | 'assistant'; mode?: ChatRequest['mode']; sources?: ChatReply['sources'] };
const initial: Turn = {
  id: 0, sender: 'assistant', text: 'Chào bạn! Bạn muốn tìm sự kiện, kiểm tra ghế trống hay xem vé đã mua?',
};
const quickQuestions = ['Sự kiện sắp tới', 'Cách chọn ghế', 'Mã QR ở đâu?'];
const actionLabels: Record<SupportAction, string> = { events: 'Xem danh sách sự kiện', tickets: 'Mở Vé của tôi' };
type ChatRequest = operations['askSupportChat']['requestBody']['content']['application/json'];
type ChatReply = operations['askSupportChat']['responses'][200]['content']['application/json'];
type ChatStatus = operations['getSupportChatStatus']['responses'][200]['content']['application/json'];

function RetrievedSources({ sources }: { sources: ChatReply['sources'] }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button size="sm" label={`${open ? 'Ẩn' : 'Xem'} nguồn tra cứu (${sources.length})`}
      aria-expanded={open} onClick={() => setOpen(!open)} />
    {open && sources.map((source, index) => <VStack gap={1} key={index} style={{ overflowWrap: 'anywhere' }}>
      <Text size="sm" weight="semibold">{source.kind === 'event' ? 'Sự kiện' : 'Hướng dẫn'} · {source.title}</Text>
      <Text size="sm" color="secondary">{source.detail}</Text>
    </VStack>)}
  </>;
}

export default function SupportChat({ open, close, catalog, onNavigate, onEvent }: {
  open: boolean;
  close: () => void;
  catalog: SupportCatalog;
  onNavigate: (action: SupportAction) => void;
  onEvent: (event: DisplayEvent) => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([initial]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [availability, setAvailability] = useState<ChatStatus>();
  const [mode, setMode] = useState<ChatRequest['mode']>();
  const nextId = useRef(1);
  const request = useRef<AbortController | null>(null);
  const lastEvent = useRef<DisplayEvent | undefined>(undefined);
  const scrollEnd = useRef<HTMLSpanElement>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<ChatStatus>('/support/chat', { signal })
      .then(status => {
        if (signal.aborted) return;
        setAvailability(status);
        setMode(current => {
          if (current === 'local') return status.localEnabled ? current : undefined;
          return (current === 'gemini' ? status.enabled : status.retrievalEnabled) ? current : undefined;
        });
      })
      .catch(() => {
        if (signal.aborted) return;
        setAvailability(undefined);
        setMode(undefined);
      });
    return () => controller.abort();
  }, [open]);
  useEffect(() => {
    if (open) scrollEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [turns, busy, open]);

  function append(turn: Omit<Turn, 'id'>) {
    const id = nextId.current++;
    setTurns(current => [...current.slice(-23), { ...turn, id }]);
  }

  async function ask(value: string) {
    const text = value.trim().slice(0, 240);
    if (!text || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setDraft('');
    append({ sender: 'user', text, mode });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
      let answer: SupportAnswer & Pick<Turn, 'sources'> = await answerSupport(text, catalog, lastEvent.current, signal);
      if (mode) {
        const payload: ChatRequest = {
          message: text, mode,
          history: turns.filter(turn => turn.mode === mode).slice(-4)
            .map(turn => ({ role: turn.sender, text: turn.text.slice(0, 600) })),
          eventIds: answer.events?.filter(event => !event.preview).map(event => event.id).slice(0, 4),
        };
        try {
          const reply = await apiRequest<ChatReply>('/support/chat', {
            method: 'POST', body: JSON.stringify(payload),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(mode === 'local' ? 85_000 : 16_000)]),
          });
          answer = { ...answer, text: reply.answer, sources: reply.sources };
        } catch (error) {
          controller.signal.throwIfAborted();
          answer = error instanceof ApiError && error.code === 'PRIVATE_CHAT_CONTENT'
            ? { text: 'Hãy bỏ thông tin cá nhân, mật khẩu, OTP hoặc mã vé khỏi câu hỏi rồi gửi lại.' }
            : { ...answer, text: `${mode === 'gemini' ? 'Gemini' : mode === 'local' ? 'AI cục bộ' : 'Tra cứu nguồn'} tạm thời không phản hồi. ${answer.text}` };
        }
      }
      if (answer.events?.length === 1) lastEvent.current = answer.events[0];
      if (!controller.signal.aborted) append({ ...answer, sender: 'assistant', mode });
    } catch {
      if (!controller.signal.aborted) append({ sender: 'assistant', text: 'Chưa trả lời được câu hỏi này. Bạn thử gửi lại nhé.' });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Dialog isOpen={open} onOpenChange={value => { if (!value) close(); }} width="min(28rem, 94vw)" maxHeight="86dvh" purpose="info">
    <Layout header={<DialogHeader title="Hỗ trợ TicketFlow" onOpenChange={value => { if (!value) close(); }} />}
      footer={<LayoutFooter>
        <VStack as="form" gap={2} padding={2} onSubmit={event => { event.preventDefault(); void ask(draft); }}>
          <HStack gap={1} role="group" aria-label="Chế độ hỗ trợ" style={{ flexWrap: 'wrap' }}>
            <ToggleButton label="Tra cứu nhanh" size="sm" isPressed={!mode} isDisabled={busy} onPressedChange={() => setMode(undefined)} />
            {availability?.retrievalEnabled && <ToggleButton label="Tra cứu nguồn" size="sm" isPressed={mode === 'retrieval'}
              isDisabled={busy} onPressedChange={() => setMode('retrieval')} />}
            {availability?.localEnabled && <ToggleButton label="AI cục bộ" size="sm" isPressed={mode === 'local'}
              isDisabled={busy} onPressedChange={() => setMode('local')} />}
            <ToggleButton label="Gemini" size="sm" isPressed={mode === 'gemini'} isDisabled={busy || !availability?.enabled}
              onPressedChange={() => setMode('gemini')} />
            {availability?.enabled === false && <Text size="sm" color="secondary">Gemini chưa được cấu hình</Text>}
          </HStack>
          {mode === 'retrieval' && <Text size="sm" color="secondary">Tra cứu hướng dẫn và sự kiện trên máy chủ TicketFlow. Không gửi tới Google.</Text>}
          {mode === 'local' && <Text size="sm" color="secondary">Qwen trả lời từ nguồn TicketFlow trên máy chủ nội bộ. Mở nguồn để kiểm tra thông tin.</Text>}
          {mode === 'gemini' && <Text size="sm" color="secondary">Câu hỏi trong chế độ Gemini được gửi tới Google. Vui lòng giữ thông tin tài khoản và thanh toán riêng tư.</Text>}
          <HStack gap={1} aria-label="Câu hỏi gợi ý" role="group" style={{ flexWrap: 'wrap' }}>
            {quickQuestions.map(question => <Button key={question} label={question} size="sm" isDisabled={busy}
              onClick={() => void ask(question)} />)}
          </HStack>
          <HStack gap={1} align="end">
            <VStack style={{ flex: '1 1 auto', minWidth: 0 }}>
              <TextInput label="Tin nhắn" isLabelHidden placeholder="Nhập câu hỏi…" value={draft}
                onChange={value => setDraft(value.slice(0, 240))} width="100%" />
            </VStack>
            <Button label="Gửi" type="submit" variant="primary" isDisabled={!draft.trim() || busy} style={{ flexShrink: 0 }} />
          </HStack>
        </VStack>
      </LayoutFooter>}>
      <LayoutContent>
        <VStack role="log" aria-label="Hội thoại hỗ trợ" gap={2} padding={2}
          style={{ maxHeight: 'min(48dvh, 25rem)', overflowY: 'auto' }}>
          {turns.map(turn => <ChatMessage key={turn.id} sender={turn.sender} density="compact">
            <ChatMessageBubble variant={turn.sender === 'assistant' ? 'ghost' : 'filled'}>
              <VStack gap={1} align="start">
                <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{turn.text}</Text>
                {turn.sources && turn.sources.length > 0 && <RetrievedSources sources={turn.sources} />}
                {turn.events?.map(event => <Button key={event.id}
                  label={turn.events?.length === 1 ? 'Xem chi tiết' : `${event.title} · ${formatDate(event.startsAt)}`}
                  aria-label={`Xem sự kiện ${event.title}`} size="sm" onClick={() => onEvent(event)} />)}
                {turn.action && <Button label={actionLabels[turn.action]} size="sm"
                  onClick={() => { if (turn.action) onNavigate(turn.action); }} />}
              </VStack>
            </ChatMessageBubble>
          </ChatMessage>)}
          {busy && <Text role="status" color="secondary">Đang trả lời…</Text>}
          <span ref={scrollEnd} aria-hidden="true" />
        </VStack>
      </LayoutContent>
    </Layout>
  </Dialog>;
}
