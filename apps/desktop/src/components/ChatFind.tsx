import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { TranscriptSearchTarget } from "../lib/transcript-reading";
import type { useTranscriptView } from "../hooks/use-transcript-view";
import { conversationFindMatches, moveConversationFindIndex } from "../lib/conversation-find";
import { IconArrowDown, IconArrowUp, IconChevronDown, IconChevronUp, IconClose, IconSearch } from "./icons";
import { Input, TooltipButton } from "./ui";

type FindState = { text: string; messageId?: string; requestId: number };

const CHAT_FIND_EVENT = "find-in-chat";

// Disclosure choices outlive pane mounts. Keep local IDs unique for the
// renderer lifetime and separate from positive global search IDs.
let localRequestId = 0;

function blockingDialogOpen() {
  return Boolean(document.querySelector('[aria-modal="true"]:not([hidden]), dialog[open]'));
}

export function openChatFind(event: KeyboardEvent) {
  if (event.defaultPrevented || blockingDialogOpen()) return;
  if (event.target instanceof Element &&
      event.target.closest('.work-panel, [role="dialog"], .monaco-editor, .cm-editor')) return;
  const pane = document.querySelector('.chat-surface:not(.session-switching) [data-session-pane][data-visible="true"]');
  if (!pane) return;
  event.preventDefault();
  pane.dispatchEvent(new Event(CHAT_FIND_EVENT));
}

export function useChatFind(
  pane: RefObject<HTMLDivElement | null>,
  visible: boolean,
  sessionId: string,
  transcript: ReturnType<typeof useTranscriptView>,
  globalTarget: TranscriptSearchTarget | null,
  loadOlder: () => Promise<void>,
  loadNewer: () => Promise<void>,
) {
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [findState, setFindState] = useState<FindState | null>(null);
  const [supersededRequest, setSupersededRequest] = useState<number>();
  useLayoutEffect(() => {
    const node = pane.current;
    if (!visible || !node) {
      setFindState(null);
      return;
    }
    const open = () => {
      if (input.current) {
        input.current.focus();
        input.current.select();
        return;
      }
      restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setFindState({ text: "", requestId: --localRequestId });
    };
    node.addEventListener(CHAT_FIND_EVENT, open);
    return () => {
      node.removeEventListener(CHAT_FIND_EVENT, open);
      restore.current = null;
    };
  }, [pane, visible, sessionId]);

  const query = findState?.text ?? "";
  const matches = useMemo(
    () => conversationFindMatches(transcript.messages, query),
    [query, transcript.messages],
  );
  const selected = matches.findIndex((message) => message.id === findState?.messageId);
  const index = selected < 0 ? matches.length - 1 : selected;
  const messageId = matches[index]?.id;
  const requestId = findState?.requestId;
  const target = useMemo(
    () =>
      messageId && requestId !== undefined
        ? { sessionId, messageId, requestId, query }
        : null,
    [sessionId, messageId, requestId, query],
  );
  const close = useCallback(() => {
    setFindState(null);
    if (document.activeElement === document.body ||
        input.current?.parentElement?.contains(document.activeElement)) {
      restore.current?.focus({ preventScroll: true });
    }
    restore.current = null;
  }, []);
  const open = visible && findState !== null;
  useLayoutEffect(() => {
    if (!open) return;
    // Let the focused control consume Escape before the app's window shortcuts.
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (blockingDialogOpen()) return;
      if (event.target instanceof Element && event.target !== document.body &&
          !event.target.closest('.chat-surface') && event.target !== document.documentElement) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [close, open]);

  // Opening the empty field preserves global navigation until the first edit.
  const fallback = globalTarget?.requestId === supersededRequest ? null : globalTarget;
  if (!visible || !findState) return { bar: null, target: fallback };

  const move = (delta: number) => {
    if (!matches.length) return;
    const messageId = matches[moveConversationFindIndex(index, matches.length, delta)].id;
    setFindState({ text: findState.text, messageId, requestId: --localRequestId });
    input.current?.focus();
  };
  const bar = (
    <ChatFindBar
      text={findState.text}
      index={index}
      count={matches.length}
      input={input}
      move={move}
      close={close}
      onChange={(text) => {
        setSupersededRequest(globalTarget?.requestId);
        setFindState({ text, requestId: --localRequestId });
      }}
      loading={transcript.loading}
      earlier={transcript.hasMoreBefore ? loadOlder : undefined}
      later={transcript.hasMoreAfter ? loadNewer : undefined}
    />
  );
  return { bar, target: target ?? fallback };
}

export function ChatFindBar({
  text,
  index,
  count,
  input,
  onChange,
  move,
  close,
  loading,
  earlier,
  later,
}: {
  text: string;
  index: number;
  count: number;
  input: RefObject<HTMLInputElement | null>;
  onChange: (text: string) => void;
  move: (delta: number) => void;
  close: () => void;
  loading: boolean;
  earlier?: () => void;
  later?: () => void;
}) {
  const { t } = useTranslation();
  const label = t("settings.shortcutAction.findInChat");
  const action = (title: string, Icon: typeof IconClose, run: () => void, disabled = false) => (
    <TooltipButton className="icon-btn" ariaLabel={title} tooltip={title} disabled={disabled} onClick={run}>
      <Icon size={15} aria-hidden />
    </TooltipButton>
  );
  return (
    <div
      className="chat-find"
      role="search"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key !== "Enter" || event.target !== input.current) return;
        move(event.shiftKey ? -1 : 1);
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <IconSearch size={14} aria-hidden />
      <Input
        ref={input}
        autoFocus
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      <span role="status">{text && `${index + 1}/${count}`}</span>
      {count > 1 && (
        <>
          {action(t("chat.previousMatch"), IconChevronUp, () => move(-1))}
          {action(t("chat.nextMatch"), IconChevronDown, () => move(1))}
        </>
      )}
      {text && earlier && action(t("chat.showEarlierMessages"), IconArrowUp, earlier, loading)}
      {text && later && action(t("chat.loadLaterMessages"), IconArrowDown, later, loading)}
      {action(t("common.close"), IconClose, close)}
    </div>
  );
}
