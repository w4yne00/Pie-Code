import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { formatHistorySize } from "../../file-history";
import { useBlockingOverlay } from "../lib/blocking-overlay";
import { portalToBody } from "../lib/portal-visibility";
import { useTranslation } from "react-i18next";
import { ErrorCodes } from "@pi-desktop/shared";
import { useAppStore } from "../stores/app-store";
import { OverlayBackdrop, Button, TooltipButton } from "./ui";
import { IconCircleAlert, IconClose, IconStop, IconTrash } from "./icons";

/**
 * Second confirmation for deleting a project. The store action removes the
 * project record and its stored sessions; the main folder stays, isolated worktrees do not.
 */
export function ProjectDeleteDialog({
  project,
  runningSessionIds,
  onClose,
  onDeleted,
  onError,
}: {
  project: { name: string; path: string; sessionCount: number };
  /** Advisory only. Host preflight owns the decision to remove a project. */
  runningSessionIds: string[];
  onClose: () => void;
  onDeleted: () => void | Promise<void>;
  onError: (error: unknown) => void;
}) {
  useBlockingOverlay();
  const { t, i18n } = useTranslation();
  const [review, setReview] = useState<(Awaited<ReturnType<typeof api.projectRemovalImpact>> & { path: string }) | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const impact = review?.path === project.path ? review : null;
  useEffect(() => {
    let active = true;
    setFailed(false);
    api.projectRemovalImpact(project.path).then(result => {
      if (active) setReview({ ...result, path: project.path });
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [project.path, refresh]);
  const deleteProject = useAppStore((s) => s.deleteProject);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // The surfaces that own this dialog subscribe to `runningSessions`, so a turn
  // that starts or finishes while the dialog is open is reflected here before
  // the user confirms.
  const runningCount = runningSessionIds.length;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => dialogRef.current?.focus());

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!busyRef.current) onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled])",
      );
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [onClose]);

  const confirm = async () => {
    if (busyRef.current || !impact) return;
    busyRef.current = true;
    setBusy(true);
    try {
      // A scheduled run can be active before the renderer sees any turn.
      // Never stop work to make the Host preflight pass.
      await deleteProject(project.path, impact.revision);
      await onDeleted();
    } catch (error) {
      const failure = error as { code?: string; errorCode?: string } | null;
      if ((failure?.code ?? failure?.errorCode) === ErrorCodes.PROJECT_HISTORY_CHANGED) {
        setReview(null);
        setRefresh(n => n + 1);
        return;
      }
      if ((failure?.code ?? failure?.errorCode) === ErrorCodes.CONFLICT) {
        onError(new Error(t("project.deleteRunningBlocked")));
        return;
      }
      onError(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const dialog = (
    <OverlayBackdrop
      className="overlay project-instructions-dialog-overlay"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busyRef.current) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog project-instructions-dialog project-delete-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-delete-dialog-title"
        aria-describedby={`project-delete-dialog-description project-delete-dialog-sessions project-delete-dialog-history project-delete-dialog-folder-kept${
          runningCount > 0 ? " project-delete-dialog-running" : ""
        }`}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="project-instructions-dialog-head">
          <div>
            <h2 id="project-delete-dialog-title" className="project-instructions-dialog-title">
              <IconCircleAlert size={17} aria-hidden />
              {t("project.deleteTitle")}
            </h2>
            <div className="project-instructions-dialog-project">{project.name}</div>
          </div>
          <TooltipButton
            type="button"
            className="project-instructions-dialog-close"
            tooltip={t("project.deleteCancel")}
            ariaLabel={t("project.deleteCancel")}
            disabled={busy}
            onClick={onClose}
          >
            <IconClose size={16} />
          </TooltipButton>
        </div>
        <div className="project-delete-dialog-body">
          <p id="project-delete-dialog-description" className="project-memory-dialog-description">
            {t("project.deleteDescription", { name: project.name })}
          </p>
          <p id="project-delete-dialog-sessions" className="project-delete-dialog-warning">
            <IconTrash size={14} aria-hidden />
            <span>{impact ? t("project.deleteSessions", { count: impact.sessionCount })
              : t(failed ? "project.deleteReviewFailed" : "common.loading")}</span>
          </p>
          <div id="project-delete-dialog-history" aria-live="polite">
            {refresh > 0 && <p>{t("project.deleteReviewChanged")}</p>}
            {impact && impact.count > 0 && (
              <p className="project-delete-dialog-warning">
                {t("project.deleteHistory", { versions: impact.count, size: formatHistorySize(impact.bytes, i18n.language) })}
              </p>
            )}
          </div>
          {runningCount > 0 ? (
            <p id="project-delete-dialog-running" className="project-delete-dialog-running">
              <IconStop size={14} aria-hidden />
              <span>{t("project.deleteRunning", { count: runningCount })}</span>
            </p>
          ) : null}
          <p id="project-delete-dialog-folder-kept" className="project-memory-dialog-hint">
            {impact && impact.worktreeCount > 0 ? t("project.deleteWorktrees") : t("project.deleteFolderKept")}
            {impact && impact.worktreeCount === 0 && impact.count > 0 && <> {t("project.deleteCopiesKept")}</>}
          </p>
        </div>
        <div className="project-instructions-dialog-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t("project.deleteCancel")}
          </Button>
          <Button
            type="button"
            variant="primary"
            className="project-delete-dialog-confirm"
            disabled={busy || !impact}
            onClick={() => void confirm()}
          >
            {busy ? t("project.deleting") : t("project.deleteConfirm")}
          </Button>
        </div>
      </div>
    </OverlayBackdrop>
  );

  return typeof document === "undefined" ? dialog : portalToBody(dialog);
}
