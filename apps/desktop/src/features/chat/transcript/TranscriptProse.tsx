import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../../../components/Markdown";
import { observeTranscriptContent } from "../../../lib/transcript-content-observer";
import {
  type TranscriptContentGeometry,
  hasStatefulTranscriptContent,
  shouldMountTranscriptContent,
} from "../../../lib/transcript-content-window";
import { ScopeContext } from "./disclosure-scope";

export const TranscriptPaneVisible = createContext(true);

/** Keep the existing prose shell and message anchors while releasing its renderer. */
export const TranscriptProse = memo(function TranscriptProse({ source, streaming }: {
  source: string;
  streaming: boolean;
}) {
  const elementRef = useRef<HTMLDivElement>(null);
  const { visible } = useContext(ScopeContext);
  const [window, setWindow] = useState({ source, mounted: true, height: 0 });
  const paneVisible = useContext(TranscriptPaneVisible);
  const measurement = useRef<{ source: string; geometry: TranscriptContentGeometry } | null>(null);
  const canWindow = useMemo(
    () => !streaming && !hasStatefulTranscriptContent(source),
    [source, streaming],
  );
  const mounted = visible && (streaming || window.source !== source || window.mounted);
  const mountedRef = useRef(mounted);
  useLayoutEffect(() => { mountedRef.current = mounted; });
  useLayoutEffect(() => {
    const element = elementRef.current;
    const viewport = element?.closest<HTMLElement>(".thread-scroll");
    if (!element || !viewport || !visible || !canWindow) return;
    const last = measurement.current?.source === source ? measurement.current.geometry : null;
    const isProtected = () => {
      const selection = element.ownerDocument.getSelection();
      return element.contains(element.ownerDocument.activeElement) ||
        Boolean(selection && !selection.isCollapsed && selection.containsNode(element, true)) ||
        Boolean(element.closest(".transcript-search-target"));
    };
    if (!paneVisible) {
      // Hidden panes skip layout. Use the last visible geometry, then stop observing.
      if (last && mountedRef.current && !shouldMountTranscriptContent({
        ...last, paneHidden: true, protected: isProtected(),
      })) {
        setWindow({ source, mounted: false, height: last.measuredHeight ?? 0 });
      }
      return;
    }
    let measuredHeight = last?.measuredHeight ?? null;
    let measuredWidth = last?.measuredWidth ?? null;
    return observeTranscriptContent(element, () => {
      if (!element.isConnected || viewport.clientHeight === 0) return;
      const rect = element.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (mountedRef.current && rect.height > 0) {
        measuredHeight = rect.height;
        measuredWidth = rect.width;
      }
      const geometry = {
        top: rect.top - viewportRect.top,
        bottom: rect.bottom - viewportRect.top,
        viewportHeight: viewport.clientHeight,
        width: rect.width,
        measuredHeight,
        measuredWidth,
        mounted: mountedRef.current,
        protected: isProtected(),
      };
      measurement.current = { source, geometry };
      const next = shouldMountTranscriptContent(geometry);
      if (next !== mountedRef.current) {
        setWindow({ source, mounted: next, height: measuredHeight ?? 0 });
      }
    });
  }, [source, canWindow, visible, paneVisible]);
  return <div
    ref={elementRef}
    className="prose-chat"
    data-transcript-content={mounted ? "mounted" : "placeholder"}
    style={mounted ? undefined : { height: window.height }}
  >
    {mounted ? <Markdown source={source} streaming={streaming} /> : null}
  </div>;
});
