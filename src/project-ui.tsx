import { useLayoutEffect, useRef, useState } from "react";
import type { ProjectV1 } from "./projects";

export function folderLabel(paths: string[], index: number) {
  const parts = paths.map((path) => path.split(/[\\/]+/).filter(Boolean));
  const selected = parts[index];
  const name = selected.at(-1) ?? paths[index];
  for (let depth = 1; depth <= selected.length; depth++) {
    const suffix = selected.slice(-depth).join("/").toLowerCase();
    if (
      !parts.some(
        (other, i) =>
          i !== index && other.slice(-depth).join("/").toLowerCase() === suffix,
      )
    )
      return depth === 1
        ? name
        : name + " · " + selected.slice(-depth, -1).join("/");
  }
  return paths[index];
}

/** Asks for the name and folders of a project: a new one, or `project`. */
export function ProjectDialog({
  project,
  busy,
  error,
  choose,
  close,
  save,
  remove,
}: {
  // The project as it was when the dialog opened.
  project?: ProjectV1;
  busy: boolean;
  error: string;
  choose?: () => Promise<string[]>;
  close: () => void;
  save: (name: string, folders: string[]) => void;
  remove: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Paths that are taken as they are. A folder name can end in a space,
  // which a typed line loses.
  const exact = useRef(new Set(project?.folders));
  const [picking, setPicking] = useState(false);
  const [failure, setFailure] = useState("");
  const waiting = busy || picking;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const pick = async () => {
    setPicking(true);
    setFailure("");
    try {
      const chosen = await choose!();
      const text = field.current?.value;
      if (text === undefined) return;
      const listed = new Set(
        text.split(/\r?\n/).flatMap((line) => [line, line.trim()]),
      );
      const added = chosen.filter((path) => !listed.has(path));
      if (!added.length) return;
      for (const path of added) exact.current.add(path);
      field.current!.value = [text.replace(/\n+$/, ""), ...added]
        .filter(Boolean)
        .join("\n");
    } catch (reason) {
      setFailure(String(reason));
    } finally {
      setPicking(false);
      field.current?.focus();
    }
  };
  return (
    <dialog
      className="pane-confirm project-dialog"
      aria-labelledby="project-title"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!waiting) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          setFailure("");
          save(
            String(values.get("name")).trim(),
            String(values.get("folders"))
              .split(/\r?\n/)
              .map((line) => (exact.current.has(line) ? line : line.trim()))
              .filter(Boolean),
          );
        }}
      >
        <h2 id="project-title" className="dialog-title">
          {project ? "Edit project" : "New project"}
        </h2>
        <label htmlFor="project-name">Project name</label>
        <input
          id="project-name"
          name="name"
          required
          readOnly={busy}
          defaultValue={project?.name}
        />
        <label htmlFor="project-folders">Repository folders</label>
        <small id="folder-hint">
          Choose folders, or enter one full path per line.
        </small>
        <textarea
          id="project-folders"
          name="folders"
          ref={field}
          rows={5}
          spellCheck={false}
          readOnly={busy}
          defaultValue={project?.folders.join("\n")}
          aria-describedby="folder-hint"
        />
        {choose && (
          <button
            type="button"
            className="choose-folders"
            disabled={waiting}
            onClick={() => void pick()}
          >
            Choose folders…
          </button>
        )}
        {(failure || error) && <p role="alert">{failure || error}</p>}
        <div>
          {project && (
            <button
              type="button"
              className="delete-project"
              disabled={waiting}
              onClick={remove}
            >
              Delete project…
            </button>
          )}
          <button type="button" disabled={waiting} onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={waiting}>
            {project ? "Save project" : "Create project"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** The question before a project is deleted. */
export function DeleteProject({
  name,
  busy,
  error,
  close,
  confirm,
}: {
  name: string;
  busy: boolean;
  error: string;
  close: () => void;
  confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const answer = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // The person asked to delete, so Enter confirms and Escape backs out.
    answer.current!.focus();
    return () => element.close();
  }, []);
  return (
    <dialog
      className="pane-confirm"
      ref={dialog}
      aria-labelledby="delete-title"
      aria-describedby="delete-note"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2 id="delete-title" className="dialog-title">
        Delete “{name}”?
      </h2>
      <p id="delete-note">
        Its terminals keep running and move to Scratch. The folders and their
        files stay on your computer.
      </p>
      {error && <p role="alert">{error}</p>}
      <div>
        <button disabled={busy} onClick={close}>
          Cancel
        </button>
        <button ref={answer} disabled={busy} onClick={confirm}>
          Delete project
        </button>
      </div>
    </dialog>
  );
}
