import { useLayoutEffect, useRef } from "react";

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

export function ProjectDialog({
  busy,
  error,
  close,
  create,
}: {
  busy: boolean;
  error: string;
  close: () => void;
  create: (name: string, folders: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      className="pane-confirm project-dialog"
      aria-labelledby="project-title"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          create(
            String(values.get("name")).trim(),
            String(values.get("folders"))
              .split(/\r?\n/)
              .map((path) => path.trim())
              .filter(Boolean),
          );
        }}
      >
        <h2 id="project-title" className="dialog-title">
          New project
        </h2>
        <label htmlFor="project-name">Project name</label>
        <input id="project-name" name="name" required readOnly={busy} />
        <label htmlFor="project-folders">Repository folders</label>
        <small id="folder-hint">Enter one absolute path per line.</small>
        <textarea
          id="project-folders"
          name="folders"
          rows={5}
          spellCheck={false}
          readOnly={busy}
          aria-describedby="folder-hint"
        />
        {error && <p role="alert">{error}</p>}
        <div>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" disabled={busy}>
            Create project
          </button>
        </div>
      </form>
    </dialog>
  );
}
