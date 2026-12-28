import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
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

/** The name of a folder, or the path itself for a root such as `/`. */
const lastPart = (path: string) =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) ?? path;

/** What the dialog says when a path does not start at `/`, `~` or a drive.
 * Canopy checks the rest when it saves the project. */
const notWhole = (paths: string[]) => {
  const part = paths.find((p) => !/^([\\/]|~([\\/]|$)|[a-z]:[\\/])/i.test(p));
  return part ? `Use the full path of “${part}”, such as ~/code/app.` : "";
};

/** Gives `target` the keyboard when a change ends and its dialog is still
 * open: the change failed, and `target` is where the person puts it right. */
function useFocusAfter(busy: boolean, target: RefObject<HTMLElement | null>) {
  const ran = useRef(busy);
  useEffect(() => {
    if (ran.current && !busy) target.current?.focus();
    ran.current = busy;
  }, [busy]);
}

/** The reasons of the runtime that are about the name. Each other reason that a
 * person can put right is about a folder. */
const aboutName = /^(a project named|(enter a )?project name) /i;

/** What a person typed in the dialog of a project and did not save. */
export type ProjectDraft = { name: string; folders: string[]; typed: string };

/** Asks for the name and folders of a project: a new one, or `project`. */
export function ProjectDialog({
  project,
  draft,
  busy,
  error,
  clear,
  choose,
  listFolders,
  close,
  save,
  remove,
}: {
  // The project as it was when the dialog opened.
  project?: ProjectV1;
  // What was typed the last time and not saved.
  draft?: ProjectDraft;
  busy: boolean;
  error: string;
  /** The person changes the text that the error is about. */
  clear: () => void;
  choose?: () => Promise<string[]>;
  listFolders?: ListFolders;
  /** Escape hands over what was typed, and Cancel drops it. */
  close: (draft?: ProjectDraft) => void;
  save: (name: string, folders: string[]) => void;
  remove: (draft?: ProjectDraft) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [folders, setFolders] = useState(
    draft?.folders ?? project?.folders ?? [],
  );
  // A path that the person types, until Enter or a save takes it.
  const [typed, setTyped] = useState(draft?.typed ?? "");
  const [picking, setPicking] = useState(false);
  const [failure, setFailure] = useState("");
  const waiting = busy || picking;
  /** What is typed, when it differs from what is saved. */
  const unsaved = (): ProjectDraft | undefined => {
    const name = nameField.current!.value;
    const same =
      name === (project?.name ?? "") &&
      !typed &&
      folders.join("\n") === (project?.folders ?? []).join("\n");
    return same ? undefined : { name, folders, typed };
  };
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // A project with no folder needs one before it is of use.
    if (project && !project.folders.length) field.current!.focus();
    return () => element.close();
  }, []);
  useFocusAfter(busy, aboutName.test(error) ? nameField : field);
  const list = useRef<HTMLUListElement>(null);
  /** Adds folders to the list, or says which one it cannot take. */
  const add = (paths: string[]) => {
    const wrong = notWhole(paths);
    setFailure(wrong);
    if (wrong) return false;
    flushSync(() =>
      setFolders((listed) => [...new Set([...listed, ...paths])]),
    );
    // The first folder names a project that has no name.
    if (paths.length && !nameField.current!.value.trim())
      nameField.current!.value = lastPart(paths[0]);
    // A long list scrolls to what was added.
    list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
    return true;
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
      aria-describedby={draft && "project-draft"}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!waiting) close(unsaved());
      }}
    >
      <form
        onInput={() => {
          setFailure("");
          clear();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const paths = [...new Set([...folders, ...lines(typed)])];
          // The name comes first, so a person can paste the folder there.
          const [path] = lines(nameField.current!.value);
          if (path && !paths.length && !notWhole([path])) {
            paths.push(path);
            setTyped(path);
            nameField.current!.value = lastPart(path);
          }
          const name =
            nameField.current!.value.trim() || lastPart(paths[0] ?? "");
          if (!name) {
            setFailure("Type a name or add a folder.");
            return nameField.current!.focus();
          }
          const wrong = notWhole(lines(typed));
          setFailure(wrong);
          if (wrong) return field.current!.focus();
          save(name, paths);
        }}
      >
        <h2 id="project-title" className="dialog-title">
          {project ? "Edit project" : "New project"}
        </h2>
        {draft && (
          <p id="project-draft">Not saved yet. Cancel discards the changes.</p>
        )}
        <label htmlFor="project-name">Name</label>
        <input
          id="project-name"
          ref={nameField}
          placeholder="Leave empty to use the folder name"
          readOnly={busy}
          defaultValue={draft?.name ?? project?.name}
        />
        <label htmlFor="project-folders">Folders</label>
        {folders.length > 0 && (
          <ul className="project-folders" ref={list}>
            {folders.map((path) => {
              const name = lastPart(path);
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
              if (add(lines(typed))) setTyped("");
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
              onClick={() => remove(unsaved())}
            >
              Delete project…
            </button>
          )}
          <button type="button" disabled={waiting} onClick={() => close()}>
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
  useFocusAfter(busy, answer);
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
        Its terminals keep running, with no project. The folders and their files
        stay on your computer.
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
