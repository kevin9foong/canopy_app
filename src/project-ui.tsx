import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { FolderField, type ListFolders } from "./folder-field";
import type { ProjectV1 } from "./projects";

/** The name of a folder in a list, and the folders around it that tell it from
 * another of the same name. */
export function folderLabel(
  paths: string[],
  index: number,
): { name: string; parent?: string } {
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
        ? { name }
        : { name, parent: selected.slice(-depth, -1).join("/") };
  }
  return { name: paths[index] };
}

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    // A completed path ends with a separator. `/` and `C:\` keep theirs.
    .map((line) => line.trim().replace(/([^\\/:])[\\/]+$/, "$1"))
    .filter(Boolean);

/** Asks for the name and folders of a project: a new one, or `project`. */
export function ProjectDialog({
  project,
  busy,
  error,
  choose,
  listFolders,
  close,
  save,
  remove,
}: {
  // The project as it was when the dialog opened.
  project?: ProjectV1;
  busy: boolean;
  error: string;
  choose?: () => Promise<string[]>;
  listFolders?: ListFolders;
  close: () => void;
  save: (name: string, folders: string[]) => void;
  remove: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [folders, setFolders] = useState(project?.folders ?? []);
  // A path that the person types, until Enter or a save takes it.
  const [typed, setTyped] = useState("");
  const [picking, setPicking] = useState(false);
  const [failure, setFailure] = useState("");
  const waiting = busy || picking;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const list = useRef<HTMLUListElement>(null);
  const add = (paths: string[]) => {
    flushSync(() =>
      setFolders((listed) => [...new Set([...listed, ...paths])]),
    );
    // A long list scrolls to what was added.
    list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
  };
  const pick = async () => {
    setPicking(true);
    setFailure("");
    try {
      add(await choose!());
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
          save(String(values.get("name")).trim(), [
            ...new Set([...folders, ...lines(typed)]),
          ]);
        }}
      >
        <h2 id="project-title" className="dialog-title">
          {project ? "Edit project" : "New project"}
        </h2>
        <label htmlFor="project-name">Name</label>
        <input
          id="project-name"
          name="name"
          required
          readOnly={busy}
          defaultValue={project?.name}
        />
        <label htmlFor="project-folders">Folders</label>
        {folders.length > 0 && (
          <ul className="project-folders" ref={list}>
            {folders.map((path) => {
              const name =
                path
                  .split(/[\\/]+/)
                  .filter(Boolean)
                  .at(-1) ?? path;
              const parent = path.slice(0, path.lastIndexOf(name));
              return (
                <li key={path} title={path}>
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="M1.5 3h5l2 2h6v8h-13z" />
                  </svg>
                  <span>{name}</span>
                  {/* The end of a long location is the part that differs. */}
                  <small dir="rtl">
                    <bdi dir="ltr">{parent}</bdi>
                  </small>
                  <button
                    type="button"
                    className="plain"
                    aria-label={"Remove " + path}
                    title="Remove from project"
                    disabled={waiting}
                    onClick={() => {
                      setFolders(folders.filter((other) => other !== path));
                      field.current?.focus();
                    }}
                  >
                    <svg aria-hidden="true" viewBox="0 0 16 16">
                      <path d="m4.5 4.5 7 7m0-7-7 7" />
                    </svg>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="add-folder">
          <FolderField
            id="project-folders"
            field={field}
            folders={listFolders}
            placeholder="Type or paste a folder path"
            readOnly={busy}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing)
                return;
              // With no path to add, Enter saves, as in the name.
              if (busy || !typed.trim()) return;
              event.preventDefault();
              add(lines(typed));
              setTyped("");
            }}
            onPaste={(event) => {
              // A list of paths goes in at once. A field of one line would
              // join them.
              const paths = lines(event.clipboardData.getData("text"));
              if (busy || paths.length < 2) return;
              event.preventDefault();
              add(paths);
            }}
          />
          {choose && (
            <button
              type="button"
              disabled={waiting}
              onClick={() => void pick()}
            >
              Choose folders…
            </button>
          )}
        </div>
        {(failure || error) && <p role="alert">{failure || error}</p>}
        <div>
          {project && (
            <button
              type="button"
              className="plain delete-project"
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
            {project ? "Save" : "Create"}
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
