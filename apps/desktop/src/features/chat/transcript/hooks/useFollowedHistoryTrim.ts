import { useEffectEvent, useLayoutEffect, type RefObject } from "react";
import { isBlockingOverlayActive } from "../../../../lib/blocking-overlay";
import { TRANSCRIPT_WINDOW_MIN } from "../../../../lib/transcript-window";
import { canReleaseFollowedHistoryPrefix } from "../followed-history-trim";

/** Retire expanded DOM only after follow has actually reached the newest row. */
export function useFollowedHistoryTrim({
  scrollRef,
  contentRef,
  mounted,
  enabled,
  isFollowing,
  setWindowSize,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  mounted: number;
  enabled: boolean;
  isFollowing: () => boolean;
  setWindowSize: (size: number) => void;
}) {
  const check = useEffectEvent(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content || !isFollowing() || isBlockingOverlayActive() || scroller.clientHeight <= 0) return;
    if (Math.abs(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) > 1) return;
    if (canReleaseFollowedHistoryPrefix(scroller, content, mounted)) setWindowSize(TRANSCRIPT_WINDOW_MIN);
  });

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!enabled || mounted <= TRANSCRIPT_WINDOW_MIN || !scroller) return;
    // Follow can become true before the native animation finishes. Scrollend
    // owns that path. Also cover an instant return with no native movement.
    let frame = 0;
    const schedule = (event?: Event) => {
      if (event && event.target !== scroller) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(check); });
    };
    schedule();
    scroller.addEventListener("scrollend", schedule);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scrollend", schedule);
    };
  }, [enabled, mounted, scrollRef]);
}
