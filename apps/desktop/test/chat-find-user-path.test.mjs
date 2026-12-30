import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const desktop = join(root, "apps/desktop");
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { SearchDialog } from "./src/components/SearchDialog";
import { SessionPane } from "./src/components/SessionPane";
import { TRANSCRIPT_SETTLE_STABLE_FRAMES } from "./src/lib/transcript-settle";
import { installAppShortcuts } from "./src/features/app/app-shortcuts";
import { useAppStore } from "./src/stores/app-store";
import "./src/styles/tokens.css";
import "./src/styles/base.css";
import "./src/styles/chrome.css";
import "./src/styles/chat-shell.css";
import "./src/styles/messages.css";
import "./src/styles/prose.css";
import "./src/styles/ui-kit.css";
import "./src/styles/overlays.css";
import "./src/styles/session-search.css";
import "./src/styles/composer.css";

await i18n.use(initReactI18next).init({
  lng: "en",
  keySeparator: false,
  resources: { en: { translation: flattenCatalog(catalogs.en) } },
  interpolation: { escapeValue: false },
});
window.piDesktop = { platform: "darwin", on() { return () => {}; },
  invoke() { throw new Error("Unexpected IPC in chat find test"); } };
document.documentElement.dataset.platform = "darwin";
const root = createRoot(document.getElementById("root"));
const frame = () => new Promise(requestAnimationFrame);
async function frames(count) { for (let index = 0; index < count; index += 1) await frame(); }
async function until(predicate, reason, attempts = 300) {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) return;
    await frame();
  }
  throw new Error(reason);
}
function check(condition, reason) { if (!condition) throw new Error(reason); }

let removeShortcuts = installAppShortcuts("darwin", { findInChat: "Mod+G" }, () => {});

const at = (index) => new Date(Date.UTC(2026, 8, 13, 0, 0, index)).toISOString();
const originalLoadTranscriptPage = useAppStore.getState().loadTranscriptPage;
const baseState = {
  sessions: [], workspace: null, page: "chat", activeSessionId: null, messages: [],
  retainedSessionIds: [], retainedTranscripts: {}, transcriptViews: {},
  sessionHistory: {}, runningSessions: {}, pendingPermissions: {}, pendingAsks: {},
  planningStates: {}, sessionCompactions: {}, latestTurnResults: {}, pendingPlans: {},
  agentStatuses: {}, settings: null,
};
function render(panes, visible) {
  flushSync(() => root.render(
    <section className="main-pane" style={{ height: "100vh" }}>
      <header className="conversation-topbar" />
      <div className="chat-surface">
        <div className="session-panes">
          {panes.map((id) => (
            <SessionPane key={id} sessionId={id} visible={id === visible} />
          ))}
        </div>
        <textarea className="composer-input" defaultValue="draft input" />
      </div>
    </section>,
  ));
}
const active = () => document.activeElement;
const press = (key, options = {}) => flushSync(() => active().dispatchEvent(
  new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
));
const field = () => document.querySelector(".chat-find input");
const type = (text) => flushSync(() => {
  const input = field();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const count = () => document.querySelector('.chat-find [role="status"]')?.textContent ?? "";
const highlightRanges = () => [...(CSS.highlights.get("transcript-search") ?? [])];
const highlight = () => highlightRanges()[0]?.toString();

async function probeLongConversation() {
  const messages = [];
  for (let index = 0; index < 70; index += 1) {
    messages.push({
      id: "long-user-" + index,
      role: "user",
      content: index === 10 ? "早期关键词：保留这个决定" : "问题 " + index,
      createdAt: at(messages.length),
    });
    messages.push({
      id: "long-assistant-" + index,
      role: "assistant",
      content: index === 10 ? "EarlyNeedle decision" : "回答 " + index,
      createdAt: at(messages.length),
    });
  }
  messages.push({
    id: "latest-user", role: "user", content: "latest NEEDLE marker", createdAt: at(messages.length),
  });
  useAppStore.setState({
    ...baseState,
    activeSessionId: "long",
    messages,
    retainedSessionIds: ["long"],
  });
  render(["long"], "long");
  const composer = document.querySelector("textarea");
  composer.focus();
  await until(() => document.querySelector('[data-message-id="latest-user"]'), "long transcript did not render");
  await frames(3);
  check(!document.querySelector('[data-message-id="long-user-10"]'), "early message mounted before find");
  check(!document.querySelector('[data-message-id="long-assistant-10"]'), "early assistant mounted before find");
  const wrap = document.querySelector(".thread-wrap");
  const thread = document.querySelector(".thread-scroll");
  const before = wrap.getBoundingClientRect();
  const shortcutDialog = document.createElement("dialog");
  document.body.append(shortcutDialog);
  shortcutDialog.showModal();
  press("f", { metaKey: true });
  check(!field(), "find shortcut opened inside a modal dialog");
  shortcutDialog.close();
  shortcutDialog.remove();
  composer.focus();
  press("f", { metaKey: true });
  await until(() => field(), "find field did not open");
  check(active() === field(), "find did not take focus");
  check(document.querySelector(".chat-find").querySelectorAll("button").length === 1,
    "empty find exposed match navigation");
  const afterOpen = wrap.getBoundingClientRect();
  check(before.top === afterOpen.top && before.height === afterOpen.height,
    "find displaced the transcript");
  const surface = field().closest(".chat-find");
  check(getComputedStyle(field()).boxShadow === "none", "find input gained a second focus ring");
  const focusedBorder = getComputedStyle(surface).borderColor;
  field().blur();
  check(getComputedStyle(surface).borderColor === focusedBorder, "find border changed on focus");
  field().focus();
  check(getComputedStyle(field()).boxShadow === "none", "find ring returned on refocus");
  const pane = document.querySelector(".main-pane");
  pane.style.width = "600px";
  const bar = surface.getBoundingClientRect();
  const bounds = pane.getBoundingClientRect();
  check(bar.left >= bounds.left && bar.right < bounds.right && bounds.right - bar.right < 32,
    "find did not follow the conversation edge");
  const box = field().getBoundingClientRect();
  const toolbar = document.querySelector(".conversation-topbar").getBoundingClientRect();
  check(toolbar.height > 0 && box.top >= toolbar.bottom,
    "find hidden behind titlebar: " + box.top + "/" + toolbar.bottom);
  check(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === field(),
    "find not clickable");
  pane.style.width = "";
  type(" needle ");
  await until(() => count() === "1/1" && highlight() === " NEEDLE ", "literal spaces lost");
  type(" ");
  check(count() && highlight() === " ", "space-only query was discarded");
  type("早期关键词");
  await until(() => count() === "1/1" && highlight() === "早期关键词",
    "early Chinese hit did not highlight: " + count() + "/" + highlight());
  await until(() => document.querySelector('[data-message-id="long-user-10"]'), "early hit was not mounted");
  const target = document.querySelector(".transcript-search-target");
  check(target && target.contains(document.querySelector('[data-message-id="long-user-10"]')),
    "early hit row is not the search target");
  const targetRect = target.getBoundingClientRect();
  const viewportRect = thread.getBoundingClientRect();
  check(targetRect.height > 0 && targetRect.bottom > viewportRect.top && targetRect.top < viewportRect.bottom,
    "early hit is outside the viewport: " + targetRect.top + "/" + viewportRect.top);
  type("needle");
  await until(() => count() === "2/2" && highlight() === "NEEDLE",
    "newest English hit did not highlight: " + count() + "/" + highlight());
  press("Enter");
  await until(() => count() === "1/2" && highlight() === "Needle",
    "previous hit did not wrap to the early assistant: " + count() + "/" + highlight());
  press("Enter", { shiftKey: true });
  await until(() => count() === "2/2" && highlight() === "NEEDLE", "next hit did not return to newest");
  const next = document.querySelector('.chat-find [aria-label="Next matching message"]');
  const previous = document.querySelector('.chat-find [aria-label="Previous matching message"]');
  check(next && previous, "match navigation buttons missing");
  flushSync(() => next.click());
  await until(() => count() === "1/2" && highlight() === "Needle", "next button did not move");
  flushSync(() => previous.click());
  await until(() => count() === "2/2" && highlight() === "NEEDLE", "previous button did not move");
  press("Enter", { isComposing: true });
  check(count() === "2/2" && highlight() === "NEEDLE", "IME Enter advanced find");
  type("missing-z");
  await until(() => count() === "0/0" && !highlight(),
    "empty result left a stale highlight: " + count() + "/" + highlight());
  check(!document.querySelector(".transcript-search-target"), "empty result left a target row");
  check(!document.querySelector('.chat-find [aria-label="Next matching message"]'),
    "empty result exposed navigation");
  type("needle");
  await until(() => highlight() === "NEEDLE", "reopened query did not highlight");
  field().blur();
  press("f", { metaKey: true });
  check(field() && active() === field() && field().selectionEnd - field().selectionStart === 6,
    "repeat find did not focus and select the query");
  press("Escape");
  await until(() => !field() && !highlight(), "Escape did not close find");
  check(active() === composer, "Escape did not restore composer focus");
  check(composer.value === "draft input", "find changed the composer draft");
  check(!document.querySelector(".transcript-search-target"), "closed find left a target class");
  const beforeScroll = thread.scrollTop;
  const afterScroll = Math.max(0, beforeScroll - 40);
  flushSync(() => {
    thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    thread.scrollTop = afterScroll;
    thread.dispatchEvent(new Event("scroll"));
  });
  check(Math.abs(thread.scrollTop - afterScroll) < 1, "scrolling was blocked after closing find");
  composer.focus();
  press("f", { metaKey: true });
  check(field() && field().value === "", "closed find did not discard the previous query");
  type("needle");
  await until(() => highlight() === "NEEDLE", "query after reopen did not highlight");
  field().blur();
  const modal = document.createElement("dialog");
  document.body.append(modal);
  modal.showModal();
  press("Escape");
  check(field() && highlight(), "modal dismissal closed find");
  modal.close();
  modal.remove();
  press("Escape", { isComposing: true });
  check(field() && highlight(), "IME dismissal closed find");
  composer.focus();
  press("Escape");
  check(!field() && !highlight(), "Escape from the composer did not close find");
  check(active() === composer, "Escape from the composer lost composer focus");
  press("f", { metaKey: true });
  check(field() && active() === field(), "find did not reopen from the composer");
  flushSync(() => document.querySelector('.chat-find [aria-label="Close"]').click());
  check(!field() && active() === composer, "close button did not restore composer focus");
}

async function probeFoldedProcess() {
  const commentary = "折叠过程里的中文提示 checker";
  const answer = "Folded answer English." + " More detail.".repeat(650);
  const signature = (phase) => JSON.stringify({ v: 1, id: "msg_" + phase, phase });
  const messages = [
    { id: "folded-user", role: "user", content: "请检查折叠内容", createdAt: at(0) },
    {
      id: "folded-assistant",
      role: "assistant",
      content: commentary + answer,
      createdAt: at(1),
      providerReplay: {
        version: 1,
        blocks: [
          { type: "text", length: commentary.length, signature: signature("commentary") },
          { type: "text", length: answer.length, signature: signature("final_answer") },
        ],
      },
    },
  ];
  useAppStore.setState({
    ...baseState,
    activeSessionId: "folded",
    messages,
    retainedSessionIds: ["folded"],
  });
  render(["folded"], "folded");
  const composer = document.querySelector("textarea");
  composer.focus();
  await until(() => document.querySelector('[data-message-id="folded-assistant"]'),
    "folded reply did not render");
  const header = () => document.querySelector(".turn-process .tool-activity-header");
  await until(() => header(), "turn process header missing");
  check(header().getAttribute("aria-expanded") === "false", "settled process started open");
  const commentaryBubble = () =>
    document.querySelector('[data-message-id="folded-assistant:commentary:0"]');
  const folded = () => header()?.getAttribute("aria-expanded") === "false" &&
    document.getElementById(header().getAttribute("aria-controls"))?.hidden && !commentaryBubble();
  check(folded(), "settled process retained its folded commentary");
  flushSync(() => header().click());
  await until(() => commentaryBubble() && !commentaryBubble().closest("[hidden]"),
    "manual expansion did not restore commentary");
  flushSync(() => header().click());
  await until(folded, "manual collapse did not release commentary");
  async function findCommentary() {
    const thread = document.querySelector(".thread-scroll");
    thread.scrollTop = thread.scrollHeight;
    await until(() => header().getBoundingClientRect().bottom < thread.getBoundingClientRect().top,
      "folded process did not start outside the viewport");
    document.querySelector("textarea").focus({ preventScroll: true });
    press("f", { metaKey: true });
    await until(() => field() && !field().value, "expected a fresh find field");
    type("折叠过程");
    await until(
      () => header()?.getAttribute("aria-expanded") === "true" && highlight() === "折叠过程",
      "folded Chinese hit did not expand/highlight: " + header()?.getAttribute("aria-expanded") + "/" + highlight(),
    );
    const foldedRange = highlightRanges()[0];
    check(foldedRange && foldedRange.startContainer.parentElement?.closest(
      '[data-message-id="folded-assistant:commentary:0"]'),
      "folded hit did not highlight its commentary part");
    check(document.querySelector(".transcript-search-target")?.contains(commentaryBubble()),
      "folded target is outside the process row");
    await until(() => {
      const rect = highlightRanges()[0]?.getBoundingClientRect();
      const viewport = thread.getBoundingClientRect();
      return rect && rect.height > 0 && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    }, "first search did not scroll the folded match into view");
  }
  async function collapseCurrentHit() {
    flushSync(() => header().click());
    await until(folded, "manual collapse lost to the current search request");
    check(field()?.value === "折叠过程", "collapse dismissed or changed the current search");
  }

  await findCommentary();
  await collapseCurrentHit();
  // Evict the actual pane while keeping its session and disclosure choices.
  const previousPane = header().closest("[data-session-pane]");
  render([], null);
  check(!previousPane.isConnected && !field() && !highlight(), "old pane or search survived eviction");
  render(["folded"], "folded");
  await until(folded, "remounted process did not preserve the manual collapse");
  await findCommentary();
  await collapseCurrentHit();
  field().focus();
  press("Enter");
  await until(() => commentaryBubble() && highlight() === "折叠过程",
    "a fresh navigation request did not reopen the manually collapsed hit");
  type("Folded answer");
  await until(() => highlight() === "Folded answer", "reply hit did not highlight: " + highlight());
  const replyRange = highlightRanges()[0];
  check(replyRange && replyRange.startContainer.parentElement?.closest(
    '[data-message-id="folded-assistant"]'),
    "reply hit did not highlight the reply part");
  press("Escape");
  await until(() => !field() && !highlight(), "Escape did not close folded find");
  check(active() === composer, "folded close did not restore composer focus");
  check(commentaryBubble() && header().getAttribute("aria-expanded") === "true",
    "closing find discarded the revealed process");
  flushSync(() => header().click());
  await until(folded, "revealed process could not be collapsed again");
}

async function probeSessionIsolation() {
  const messagesA = [{ id: "a-user", role: "user", content: "iso SharedTerm A", createdAt: at(0) }];
  const messagesB = [{ id: "b-user", role: "user", content: "iso sharedterm B", createdAt: at(1) }];
  const seed = (activeSessionId, messages) => ({
    ...baseState,
    activeSessionId,
    messages,
    retainedSessionIds: ["iso-a", "iso-b"],
    retainedTranscripts: { "iso-a": messagesA, "iso-b": messagesB },
  });
  useAppStore.setState(seed("iso-a", messagesA));
  render(["iso-a", "iso-b"], "iso-a");
  const composer = document.querySelector("textarea");
  composer.focus();
  await until(() => document.querySelector('[data-message-id="a-user"]'), "session A did not render");
  press("f", { metaKey: true });
  type("sharedterm");
  await until(() => count() === "1/1" && highlight() === "SharedTerm",
    "session A hit wrong: " + count() + "/" + highlight());
  check(document.querySelector('[data-session-pane="iso-a"] .transcript-search-target')
    ?.contains(document.querySelector('[data-message-id="a-user"]')), "session A target not in A");

  useAppStore.setState(seed("iso-b", messagesB));
  render(["iso-a", "iso-b"], "iso-b");
  await until(() => document.querySelector('[data-session-pane="iso-b"] [data-message-id="b-user"]'),
    "session B did not render");
  await frames(2);
  check(!field(), "find bar leaked into session B");
  check(!highlight(), "highlight leaked across the session switch");
  check(!document.querySelector(".transcript-search-target"), "target class leaked across the session switch");
  composer.focus();
  press("f", { metaKey: true });
  await until(() => field(), "find did not open on session B");
  type("sharedterm");
  await until(() => count() === "1/1" && highlight() === "sharedterm",
    "session B hit leaked or did not highlight: " + count() + "/" + highlight());
  const bTarget = document.querySelector('[data-session-pane="iso-b"] .transcript-search-target');
  check(bTarget && bTarget.contains(document.querySelector('[data-message-id="b-user"]')),
    "session B target not in B");

  useAppStore.setState(seed("iso-a", messagesA));
  render(["iso-a", "iso-b"], "iso-a");
  await until(() => document.querySelector('[data-session-pane="iso-a"] [data-message-id="a-user"]'),
    "session A did not return");
  await frames(2);
  check(!field() && !highlight(), "find state was preserved for session A");
  composer.focus();
  press("f", { metaKey: true });
  type("sharedterm");
  await until(() => count() === "1/1" && highlight() === "SharedTerm",
    "session A hit wrong after returning: " + count() + "/" + highlight());
}

async function probePaging() {
  const calls = [];
  useAppStore.setState({
    ...baseState,
    activeSessionId: "paging",
    messages: [{ id: "paging-current", role: "user", content: "current only", createdAt: at(0) }],
    retainedSessionIds: ["paging"],
    sessionHistory: { paging: { messageStart: 10, hasMoreBefore: true } },
    loadTranscriptPage: async (sessionId, direction) => {
      calls.push([sessionId, direction]);
      const older = {
        id: "paging-old", role: "user", content: "earlierpage target", createdAt: at(-1),
      };
      useAppStore.setState((state) => ({
        messages: [older, ...state.messages],
        sessionHistory: {
          ...state.sessionHistory,
          paging: { ...state.sessionHistory.paging, hasMoreBefore: false },
        },
      }));
    },
  });
  render(["paging"], "paging");
  const composer = document.querySelector("textarea");
  composer.focus();
  await until(() => document.querySelector('[data-message-id="paging-current"]'),
    "paging session did not render");
  press("f", { metaKey: true });
  type("earlierpage");
  await until(() => count() === "0/0", "page query should start empty: " + count());
  const earlier = document.querySelector('.chat-find [aria-label="Show earlier messages"]');
  check(earlier, "earlier page control missing");
  flushSync(() => earlier.click());
  await until(() => calls.length === 1 && calls[0][0] === "paging" && calls[0][1] === "before",
    "earlier page control did not request history: " + JSON.stringify(calls));
  await until(() => count() === "1/1" && highlight() === "earlierpage",
    "loaded page hit did not appear: " + count() + "/" + highlight());
  check(!document.querySelector('.chat-find [aria-label="Show earlier messages"]'),
    "earlier page control stayed after history exhausted");
  press("Escape");
  await until(() => !field() && !highlight(), "paging find did not close");

  const laterCalls = [];
  const snapshot = {
    id: "later-current", role: "user", content: "snapshot only", createdAt: at(0),
  };
  useAppStore.setState({
    ...baseState,
    activeSessionId: "later",
    messages: [],
    retainedSessionIds: ["later"],
    transcriptViews: {
      later: {
        messages: [snapshot],
        messageStart: 0,
        messageEnd: 5,
        hasMoreBefore: false,
        hasMoreAfter: true,
        focus: null,
        loading: null,
      },
    },
    loadTranscriptPage: async (sessionId, direction) => {
      laterCalls.push([sessionId, direction]);
      const newer = {
        id: "later-new", role: "user", content: "laterpage target", createdAt: at(1),
      };
      useAppStore.setState((state) => ({
        transcriptViews: {
          later: {
            ...state.transcriptViews.later,
            messages: [...state.transcriptViews.later.messages, newer],
            hasMoreAfter: false,
            loading: null,
          },
        },
      }));
    },
  });
  render(["later"], "later");
  composer.focus();
  await until(() => document.querySelector('[data-message-id="later-current"]'),
    "later snapshot did not render");
  press("f", { metaKey: true });
  type("laterpage");
  await until(() => count() === "0/0", "later query should start empty: " + count());
  const later = document.querySelector('.chat-find [aria-label="Load later messages"]');
  check(later, "later page control missing");
  flushSync(() => later.click());
  await until(
    () => laterCalls.length === 1 && laterCalls[0][0] === "later" && laterCalls[0][1] === "after",
    "later page control did not request history: " + JSON.stringify(laterCalls),
  );
  await until(() => count() === "1/1" && highlight() === "laterpage",
    "loaded later hit did not appear: " + count() + "/" + highlight());
  check(!document.querySelector('.chat-find [aria-label="Load later messages"]'),
    "later page control stayed after history exhausted");
  press("Escape");
  await until(() => !field() && !highlight(), "later find did not close");
  useAppStore.setState({ loadTranscriptPage: originalLoadTranscriptPage });
}

async function probeGlobalFocus() {
  const messages = Array.from({ length: 50 }, (_, index) => ({
    id: "global-" + index, role: "user", content: "row " + index, createdAt: at(index),
  }));
  const focus = { sessionId: "global", messageId: "global-0", query: "row 0", requestId: 101 };
  useAppStore.setState({
    ...baseState, activeSessionId: "global", retainedSessionIds: ["global"],
    transcriptViews: { global: { messages, focus, messageStart: 0, messageEnd: 50,
      hasMoreBefore: false, hasMoreAfter: false, loading: null } },
  });
  render(["global"], "global");
  await until(() => highlight() === "row 0", "global focus missing");
  document.querySelector("textarea").focus();
  press("f", { metaKey: true });
  check(!field(), "default shortcut still active after rebinding");
  press("g", { metaKey: true, isComposing: true });
  check(!field(), "find opened during composition");
  press("g", { metaKey: true });
  check(field() && highlight() === "row 0", "opening find discarded global focus");
  const row = document.querySelector('[data-message-id="global-49"]');
  for (const end of ["missing", "", null]) {
    type("row 49");
    await until(() => highlight() === "row 49", "local match missing");
    await frames(2);
    // Offscreen rows can change scrollHeight while the visible row stays put.
    const top = row.getBoundingClientRect().top;
    if (end === null) press("Escape");
    else type(end);
    await frames(2);
    check(!highlight() && !document.querySelector(".transcript-search-target"), "stale global highlight");
    check(Math.abs(row.getBoundingClientRect().top - top) < 1, "global result moved the viewport");
  }
  useAppStore.setState((state) => ({
    transcriptViews: { global: { ...state.transcriptViews.global, focus: { ...focus, requestId: 102 } } },
  }));
  await until(() => highlight() === "row 0", "new global request was suppressed");
}

async function probeRetainedProse() {
  const history = Array.from({ length: 32 }, (_, i) => ({
    id: "history-" + i, role: i % 2 ? "assistant" : "user",
    content: "History row " + i + " with plain text.", createdAt: at(i),
  }));
  const panes = ["history", "other"];
  const show = (id) => {
    useAppStore.setState({
      ...baseState, activeSessionId: id, retainedSessionIds: panes,
      retainedTranscripts: { history, other: [] }, messages: id === "history" ? history : [],
    });
    render(panes, id);
  };
  show("history");
  const thread = document.querySelector('[data-session-pane="history"] .thread-scroll');
  const above = () => [...thread.querySelectorAll('[data-transcript-content="mounted"]')]
    .find((row) => {
      const distance = thread.getBoundingClientRect().top - row.getBoundingClientRect().bottom;
      return distance > 0 && distance < thread.clientHeight && row.offsetHeight > 0;
    });
  await until(above, "no measured overscan row");
  await frames(3);
  // During cold hydration the pinned bottom can move as Chromium replaces
  // intrinsic row estimates. Exercise that early switch as well as stable
  // absolute offsets, including a reader who has scrolled away from the tail.
  const bottomGap = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  async function switchBack() {
    const row = above();
    check(row && row.textContent, "missing offscreen text before switching");
    const text = row.textContent;
    const height = row.offsetHeight;
    const offset = thread.scrollTop;
    show("other");
    await until(() => row.isConnected && row.dataset.transcriptContent === "placeholder",
      "hidden pane retained offscreen prose");
    check(!row.textContent && row.offsetHeight === height, "hidden placeholder changed height");
    show("history");
    check(Math.abs(thread.scrollTop - offset) < 2, "returning moved the reading position before paint");
    await until(() => row.isConnected && row.dataset.transcriptContent === "mounted" &&
      row.textContent === text, "returning did not restore the measured prose");
  }
  check(Math.abs(bottomGap()) < 2, "initial transcript was not pinned");
  await switchBack();
  check(Math.abs(bottomGap()) < 2, "early switch lost the pinned bottom");

  async function settle() {
    let previous;
    let stable = 0;
    await until(() => {
      const geometry = [thread.scrollHeight, thread.clientHeight, thread.scrollTop].join("/");
      stable = geometry === previous ? stable + 1 : 0;
      previous = geometry;
      return stable >= TRANSCRIPT_SETTLE_STABLE_FRAMES && above();
    }, "retained transcript did not reach a stable reading position");
  }
  async function checkOffset() {
    await settle();
    const offset = thread.scrollTop;
    await switchBack();
    check(Math.abs(thread.scrollTop - offset) < 2, "returning moved the reading position");
    await settle();
    check(Math.abs(thread.scrollTop - offset) < 2, "restored reading position drifted");
  }
  await checkOffset();
  flushSync(() => {
    thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
    thread.scrollTop -= 240;
    thread.dispatchEvent(new Event("scroll"));
  });
  await until(() => bottomGap() > 200 && thread.closest(".thread-wrap").querySelector(".jump-latest-btn"),
    "did not scroll away from the tail");
  await checkOffset();
  check(bottomGap() > 200, "returning unexpectedly followed the tail");
}

async function probeClosedSearch() {
  flushSync(() => root.render(null));
  const refreshSessions = useAppStore.getState().refreshSessions;
  useAppStore.setState({ ...baseState, refreshSessions: async () => {} });
  const input = () => document.querySelector(".search-input");
  const show = (open) => root.render(<SearchDialog open={open} onClose={() => show(false)} />);
  const schedule = window.setTimeout;
  const cancel = window.clearTimeout;
  const pending = new Set();
  // Hold both debounces until close, without relying on elapsed wall time.
  let nextId = 0;
  window.setTimeout = () => {
    const id = --nextId;
    pending.add(id);
    return id;
  };
  window.clearTimeout = (id) => { if (!pending.delete(id)) cancel(id); };
  try {
    flushSync(() => show(true));
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input(), "retained");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    check(pending.size >= 2, "search debounces never started");
    press("Escape");
    await until(() => !input() && !pending.size, "closed search kept pending work");
    let reads = 0;
    const state = useAppStore.getState();
    const sessions = [];
    flushSync(() => useAppStore.setState({
      ...state, get sessions() { reads++; return sessions; },
    }, true));
    check(reads === 0, "closed search still read session updates");
    flushSync(() => show(true));
    check(reads > 0 && input()?.value === "retained", "search did not resume with its query");
    press("Escape");
    await until(() => !input() && !pending.size, "reopened search leaked pending work");
  } finally {
    window.setTimeout = schedule;
    window.clearTimeout = cancel;
    useAppStore.setState({ sessions: [], refreshSessions });
  }
}

window.chatFindProbe = async () => {
  await probeGlobalFocus();
  removeShortcuts();
  removeShortcuts = installAppShortcuts("darwin", undefined, () => {});
  await probeLongConversation();
  await probeFoldedProcess();
  await probeSessionIsolation();
  await probePaging();
  await probeRetainedProse();
  await probeClosedSearch();
  removeShortcuts();
  flushSync(() => root.unmount());
  return { passed: true };
};
`;

test("chat find covers unmounted history, folded process, session isolation, and input/scroll recovery", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(desktop, ".chat-find-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: desktop, loader: "tsx" },
      outfile: join(temp, "renderer.js"),
      bundle: true,
      platform: "browser",
      format: "esm",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
      alias: {
        "@pi-desktop/shared": join(root, "packages/shared/src"),
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        react: join(desktop, "node_modules/react"),
        "react-dom": join(desktop, "node_modules/react-dom"),
        i18next: join(desktop, "node_modules/i18next"),
        "react-i18next": join(desktop, "node_modules/react-i18next"),
      },
      nodePaths: [join(desktop, "node_modules")],
      plugins: [{
        name: "theme",
        setup(context) {
          context.onLoad({ filter: /tokens\.css$/ }, async ({ path }) => ({
            contents: (await readFile(path, "utf8")).replace("@theme {", ":root {"),
            loader: "css",
          }));
        },
      }],
      loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
    });
    await writeFile(join(temp, "index.html"), `<!doctype html><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'">
      <link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>`);
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 760, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, offscreen: process.platform === "win32" } });
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    const result = await win.webContents.executeJavaScript("window.chatFindProbe()");
    console.log("CHAT_FIND_PROBE " + JSON.stringify(result));
    app.exit(0);
  } catch (error) {
    console.error(error?.stack ?? error);
    app.exit(1);
  }
});`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => { output += chunk; });
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    let code;
    try {
      code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(code, 0, output.slice(-8000));
    const line = output.split(/\r?\n/).find((item) => item.startsWith("CHAT_FIND_PROBE "));
    assert.ok(line, output.slice(-8000));
    assert.deepEqual(JSON.parse(line.slice("CHAT_FIND_PROBE ".length)), { passed: true });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
