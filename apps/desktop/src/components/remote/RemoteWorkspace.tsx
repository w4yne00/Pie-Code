import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { FsEntry, FsReadResult, SessionSummary, WorkspaceDiff } from "@pi-desktop/shared";
import { api } from "../../lib/api";
import { sessionAllows } from "../../lib/remote-session-safety";
import { useAppStore } from "../../stores/app-store";
import { Button, SegmentedControl } from "../ui";
import "../../styles/remote-mvp.css";

type RemoteWorkspaceProps = {
  session: SessionSummary; width: number; exiting?: boolean; onExitAnimationEnd?: () => void;
};

export function RemoteWorkspace(props: RemoteWorkspaceProps) {
  const { session } = props;
  // Never render the previous session's data or restore it after reauthorization.
  const readable = sessionAllows(session, "canReadWorkspace");
  return <WorkspacePanel key={JSON.stringify([session.id, readable])} {...props} />;
}

function WorkspacePanel({ session, width, exiting, onExitAnimationEnd }: RemoteWorkspaceProps) {
  const { t } = useTranslation("remote");
  const [tab, setTab] = useState<"files" | "review">("files");
  const [directory, setDirectory] = useState("");
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [file, setFile] = useState<{ path: string; read: FsReadResult } | null>(null);
  const [diff, setDiff] = useState<WorkspaceDiff | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [panelBusy, setPanelBusy] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const busy = panelBusy || fileBusy;
  const [revision, setRevision] = useState(0);
  const preview = useAppStore((state) => state.remoteFileRequest);
  const fileGeneration = useRef(0);
  const canRead = useCallback(() => {
    const state = useAppStore.getState();
    const owner = state.sessions.find((item) => item.id === session.id);
    return state.activeSessionId === session.id && !!owner && sessionAllows(owner, "canReadWorkspace");
  }, [session.id]);

  useEffect(() => {
    if (!sessionAllows(session, "canReadWorkspace") || !canRead()) return;
    let cancelled = false;
    setPanelBusy(true); setPanelError(null); setEntries([]); setDiff(null);
    setFile(null); setFileError(null); setFileBusy(false);
    const read = async () => {
      try {
        if (tab === "files") {
          const result = await api.remoteWorkspaceList(session.id, directory);
          if (!cancelled && canRead()) setEntries(result.entries);
        } else {
          const result = await api.remoteWorkspaceDiff(session.id);
          if (!cancelled && canRead()) setDiff(result);
        }
      } catch (caught) {
        if (!cancelled && canRead()) setPanelError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        if (!cancelled) setPanelBusy(false);
      }
    };
    void read();
    return () => { cancelled = true; fileGeneration.current++; };
  }, [session.id, session.capabilities?.canReadWorkspace, directory, tab, revision, canRead]);

  const readFile = useCallback(async (path: string) => {
    if (!canRead()) return;
    const request = ++fileGeneration.current;
    setFileBusy(true); setFileError(null); setFile(null);
    try {
      const read = await api.remoteWorkspaceRead(session.id, path);
      if (request === fileGeneration.current && canRead()) setFile({ path, read });
    } catch (caught) {
      if (request === fileGeneration.current && canRead()) setFileError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (request === fileGeneration.current) setFileBusy(false);
    }
  }, [session.id, canRead]);
  useEffect(() => {
    if (!preview || preview.sessionId !== session.id) return;
    if (!sessionAllows(session, "canReadWorkspace")) {
      if (useAppStore.getState().remoteFileRequest === preview) useAppStore.setState({ remoteFileRequest: null });
      return;
    }
    if (exiting) return;
    if (tab !== "files") { setTab("files"); return; }
    // Wait for the files tab's listing effect and consume this request once,
    // even if the panel remounts or the session changes before dispatch.
    let cancelled = false;
    queueMicrotask(() => {
      const state = useAppStore.getState();
      if (cancelled || state.remoteFileRequest !== preview) return;
      useAppStore.setState({ remoteFileRequest: null });
      void readFile(preview.path);
    });
    return () => { cancelled = true; };
  }, [preview, session.id, tab, exiting, readFile]);
  const open = async (entry: FsEntry) => {
    if (busy || !sessionAllows(session, "canReadWorkspace") || useAppStore.getState().activeSessionId !== session.id) return;
    if (!entry.name || /[/\\\0]/.test(entry.name) || entry.name === "." || entry.name === "..") return;
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.kind === "dir") { setDirectory(path); return; }
    await readFile(path);
  };
  return (
    <aside className={`work-panel remote-workspace${exiting ? " is-exiting" : ""}`}
      style={{ "--work-panel-width": `${width}px` } as CSSProperties}
      onAnimationEnd={(event) => { if (event.target === event.currentTarget && exiting) onExitAnimationEnd?.(); }}
      aria-label={t("workspace")}>
      <div className="remote-actions">
        <SegmentedControl value={tab} onChange={setTab} label={t("workspace")}
          options={[{ value: "files", label: t("files") }, { value: "review", label: t("review") }]} />
        <Button variant="ghost" disabled={busy} onClick={() => setRevision((value) => value + 1)}>{t("refresh")}</Button>
        <Button variant="ghost" onClick={() => useAppStore.getState().collapseWorkPanel()}>{t("close")}</Button>
      </div>
      <p className="remote-hint">{t("identity", { host: session.remoteHostLabel ?? session.remoteHostKey, workspace: session.remoteWorkspaceLabel ?? t("workspace") })}</p>
      <div className="remote-workspace-content" aria-busy={busy}>
        {!sessionAllows(session, "canReadWorkspace") && <p>{t("readOnly")}</p>}
        {busy && <p role="status">{t("loading")}</p>}
        {panelError && <p role="alert">{panelError}</p>}
        {fileError && <p role="alert">{fileError}</p>}
        {tab === "files" && sessionAllows(session, "canReadWorkspace") && <>
          <div className="remote-actions">
            <code>{directory || "/"}</code>
            <Button variant="ghost" disabled={busy || !directory} onClick={() => setDirectory(directory.split("/").slice(0, -1).join("/"))}>{t("parent")}</Button>
          </div>
          {!busy && !panelError && !fileError && !file && entries.length === 0 && <p>{t("emptyFiles")}</p>}
          <div className="settings-stack">{entries.map((entry) => <Button variant="ghost" key={entry.name} disabled={busy}
            onClick={() => void open(entry)}>{entry.name}{entry.kind === "dir" ? "/" : ""}</Button>)}</div>
          {file && <section><h3>{file.path}</h3>{file.read.kind === "text"
            ? <pre>{file.read.content}</pre>
            : <p>{t(file.read.kind === "tooLarge" ? "truncated" : "binary")}</p>}</section>}
        </>}
        {tab === "review" && diff && <>
          {diff.files.length === 0 && <p>{t("noChanges")}</p>}
          {diff.truncated && <p>{t("truncated")}</p>}
          {diff.files.map((item) => <section key={item.path}>
            <h3>{item.path} (+{item.additions} / -{item.deletions})</h3>
            {item.binary && <p>{t("binary")}</p>}{item.tooLarge && <p>{t("truncated")}</p>}
            <pre>{item.hunks.map((hunk) => `${hunk.header}\n${hunk.lines.map((line) => `${line.type === "add" ? "+" : line.type === "del" ? "-" : " "}${line.text}`).join("\n")}`).join("\n")}</pre>
          </section>)}
        </>}
      </div>
    </aside>
  );
}
