import { useEffect, useRef, useState } from "react";
import type { RestorePreview } from "../../core/ports/checkpointPort";
import {
  type ConversationRewind,
  type RewindScope,
  rewindScopes,
} from "../../core/usecases/rewind";

interface Props {
  title: string;
  /** The files to go back to; absent when none were ever saved. */
  checkpoint?: string;
  conversation: ConversationRewind;
  loadPreview: (checkpoint: string) => Promise<RestorePreview>;
  /** Resolves with what went wrong, or null. */
  onConfirm: (scope: RewindScope, snapshot?: string) => Promise<string | null>;
  onClose: () => void;
}

/** What is known about the files so far. */
type Files =
  | { readonly state: "loading" }
  | { readonly state: "none"; readonly why: string }
  | { readonly state: "known"; readonly preview: RestorePreview };

/** Long lists are cut: past this many names nobody is reading them. */
const SHOWN_FILES = 200;

/**
 * UI — going back, with the consequences on screen first: which files
 * would change, which would be left alone, and what the agent will and
 * will not remember. What is confirmed is exactly what was listed; the
 * backend refuses if the files have moved on since.
 */
export function RewindDialog({
  title,
  checkpoint,
  conversation,
  loadPreview,
  onConfirm,
  onClose,
}: Props) {
  const [files, setFiles] = useState<Files>(
    checkpoint ? { state: "loading" } : { state: "none", why: NO_CHECKPOINT },
  );
  const [picked, setPicked] = useState<RewindScope | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelButton.current?.focus();
  }, []);

  useEffect(() => {
    if (!checkpoint) return;
    let cancelled = false;
    loadPreview(checkpoint)
      .then((preview) => {
        if (!cancelled) setFiles({ state: "known", preview });
      })
      .catch((e: unknown) => {
        if (!cancelled) setFiles({ state: "none", why: String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [checkpoint, loadPreview]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || working) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, working]);

  const preview = files.state === "known" ? files.preview : undefined;
  const filesDiffer = preview
    ? preview.write.length > 0 || preview.delete.length > 0
    : false;
  const scopes = rewindScopes(filesDiffer, conversation);
  const scope = picked && scopes.includes(picked) ? picked : scopes[0];
  const touchesFiles = scope === "both" || scope === "files";

  const confirm = async () => {
    if (!scope) return;
    setWorking(true);
    const failure = await onConfirm(scope, preview?.snapshot);
    setWorking(false);
    if (failure === null) onClose();
    else setProblem(failure);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut for Cancel, which Escape and the button also reach
    <div
      className="modal-overlay modal-overlay--center"
      onMouseDown={working ? undefined : onClose}
    >
      <div
        className="confirm-dialog rewind-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="confirm-dialog__title">{title}</h2>

        {files.state === "loading" && (
          <p className="confirm-dialog__message">Comparing the files…</p>
        )}
        {files.state !== "loading" && scopes.length > 1 && (
          <div className="rewind-dialog__scopes">
            {scopes.map((option) => (
              <label key={option} className="rewind-dialog__scope">
                <input
                  type="radio"
                  name="rewind-scope"
                  checked={scope === option}
                  disabled={working}
                  onChange={() => setPicked(option)}
                />
                {SCOPE_LABELS[option]}
              </label>
            ))}
          </div>
        )}
        {files.state === "none" && <p className="confirm-dialog__message">{files.why}</p>}
        {preview && !filesDiffer && (
          <p className="confirm-dialog__message">No files have changed since.</p>
        )}
        {conversation === "unavailable" && (
          <p className="confirm-dialog__message">
            The agent cannot go back to this message, so the conversation stays.
          </p>
        )}

        {preview && touchesFiles && (
          <>
            <FileList title="Restored" paths={preview.write} />
            <FileList title="Removed, because they are new" paths={preview.delete} />
          </>
        )}
        {preview && (touchesFiles || !filesDiffer) && (
          <FileList
            title="Left as they are, because their contents were never saved"
            paths={preview.kept}
          />
        )}

        {scope === "files" && conversation !== "none" && (
          <p className="confirm-dialog__message">
            The agent still remembers making these changes. Tell it you took them back.
          </p>
        )}
        {scope && scope !== "files" && conversation === "startOver" && (
          <p className="confirm-dialog__message">
            This is the first message, so the chat starts over. This one stays in History.
          </p>
        )}
        {problem && (
          <p className="rewind-dialog__problem" role="alert">
            {problem}
          </p>
        )}

        <div className="confirm-dialog__actions">
          <button
            ref={cancelButton}
            type="button"
            className="confirm-dialog__cancel"
            disabled={working}
            onClick={onClose}
          >
            {problem ? "Close" : "Cancel"}
          </button>
          {/* After a failure the list above may no longer be true, so the
              way to try again is to open the dialog again. */}
          {!problem && scope && files.state !== "loading" && (
            <button
              type="button"
              className="confirm-dialog__confirm"
              disabled={working}
              onClick={() => void confirm()}
            >
              {working ? "Going back…" : CONFIRM_LABELS[scope]}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const NO_CHECKPOINT =
  "The files were not saved before this message. Mota can only do that in a git repository.";

const SCOPE_LABELS: Readonly<Record<RewindScope, string>> = {
  both: "Files and conversation",
  conversation: "Conversation only",
  files: "Files only",
};

const CONFIRM_LABELS: Readonly<Record<RewindScope, string>> = {
  both: "Rewind both",
  conversation: "Rewind conversation",
  files: "Restore files",
};

function FileList({ title, paths }: { title: string; paths: readonly string[] }) {
  if (paths.length === 0) return null;
  const hidden = paths.length - SHOWN_FILES;
  return (
    <section className="rewind-dialog__files">
      <h3 className="rewind-dialog__files-title">
        {title} ({paths.length})
      </h3>
      <ul className="confirm-dialog__detail">
        {paths.slice(0, SHOWN_FILES).map((path) => (
          <li key={path}>{path}</li>
        ))}
        {hidden > 0 && <li>and {hidden} more</li>}
      </ul>
    </section>
  );
}
