import { useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1 } from "./board-api";
import { currentPlatform } from "./commands";
import type { ProjectV1 } from "./projects";
import "./task-editor.css";

type Props = {
  localCodex?: boolean;
  card?: CardV1;
  restored?: DraftV1;
  checkpoint?: (draft: DraftV1 | null) => void;
  backupStatus?: string;
  initialText?: string;
  cards: CardV1[];
  projects: ProjectV1[];
  save: (draft: DraftV1) => Promise<void>;
  cancel: () => void;
};

export function TaskEditor({
  localCodex,
  card,
  restored,
  checkpoint,
  backupStatus,
  initialText,
  cards,
  projects,
  save,
  cancel,
}: Props) {
  const draft = restored ?? card?.draft;
  const [privateSelection, setPrivateSelection] = useState(
    !draft && Boolean(initialText),
  );
  const [edit, setEdit] = useState(0);
  const captured = useRef(0);
  const original = draft?.instruction ?? initialText ?? "";
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState(draft?.mode ?? "new");
  const [project, setProject] = useState(draft?.project ?? "");
  const [bindings, setBindings] = useState(() =>
    (draft?.inputs ?? []).map((input, key) => ({ input, key })),
  );
  const nextKey = useRef(bindings.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sources = cards.filter((other) => other.id !== card?.id);
  const options = sources.map(({ id, draft }) => (
    <option key={id} value={id}>
      #{id} {draft.title} · {draft.project}
    </option>
  ));
  const folders =
    projects.find((p) => p.name === project)?.folders ??
    projects.flatMap((p) => p.folders);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    title.current?.focus();
    return () => element.close();
  }, []);

  function readDraft(form: HTMLFormElement): DraftV1 {
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? "");
    // Textareas expose LF even when the original selection used CRLF.
    const instruction = get("instruction");
    return {
      title: get("title"),
      instruction:
        instruction === original.replace(/\r\n?/g, "\n")
          ? original
          : instruction,
      project: get("project"),
      cwd: get("cwd"),
      provider: get("provider"),
      mode,
      session: get("session"),
      dependencies: data.getAll("dependency").map(Number),
      inputs: bindings.map(({ key }) => ({
        name: get("name" + key),
        source: Number(get("source" + key)),
        output: get("output" + key),
      })),
      workspace: Number(get("workspace")) || null,
      checks: get("checks").split("\n"),
      retries: Number(get("retries")),
      timeoutSeconds: Number(get("timeoutSeconds")),
    };
  }

  function markEdited() {
    if (checkpoint && !busy) setEdit((count) => count + 1);
  }

  // Wait for React to mount new bindings and reset the session field on policy changes.
  useLayoutEffect(() => {
    if (captured.current === edit) return;
    captured.current = edit;
    const form = title.current?.form;
    if (!form || busy || !checkpoint) return;
    const snapshot = readDraft(form);
    if (privateSelection) snapshot.instruction = "";
    // Partial numeric input must still fit the unsigned wire fields.
    if (!form.querySelector('input[name="retries"]:valid'))
      snapshot.retries = 0;
    if (!form.querySelector('input[name="timeoutSeconds"]:valid'))
      snapshot.timeoutSeconds = 0;
    checkpoint(snapshot);
  });

  function discard() {
    if (busy) return;
    checkpoint?.(null);
    cancel();
  }

  async function submit(form: HTMLFormElement) {
    if (busy) return;
    const next = readDraft(form);
    if (!next.instruction.trim()) {
      setError("Enter an instruction.");
      form.querySelector("textarea")?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await save({
        ...next,
        checks: next.checks.filter((line) => line.trim()),
      });
      checkpoint?.(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="task-editor"
      aria-labelledby="task-heading"
      onCancel={(event) => {
        event.preventDefault();
        discard();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key === "Enter" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          title.current?.form?.requestSubmit();
        }
      }}
    >
      <form
        autoComplete="off"
        onChange={markEdited}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
      >
        <div className="te-bar dialog-header">
          <h2 id="task-heading" className="dialog-title">
            {card ? "Edit task" : "New task"}
          </h2>
          {card && (
            <span>
              #{card.id} · Revision {card.revision}
            </span>
          )}
        </div>
        <div className="te-scroll">
          <fieldset disabled={busy}>
            <div className="te-grid">
              {restored && (
                <span>
                  Recovered unsaved edits · Cancel discards these changes.
                </span>
              )}
              <label>
                Title
                <input
                  ref={title}
                  name="title"
                  defaultValue={draft?.title}
                  required
                  pattern=".*\S.*"
                />
              </label>
              <label>
                Instruction
                <textarea
                  required
                  name="instruction"
                  onChange={() => setPrivateSelection(false)}
                  spellCheck={false}
                  rows={4}
                  defaultValue={original}
                />
              </label>
              {checkpoint && privateSelection && (
                <div className="te-selection">
                  <span>
                    Terminal selection stays out of backups until you edit the
                    instruction or include it.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPrivateSelection(false);
                      markEdited();
                    }}
                  >
                    Include in backup
                  </button>
                </div>
              )}
              <div className="te-row">
                <label>
                  Project
                  <input
                    name="project"
                    list="te-projects"
                    value={project}
                    onChange={(e) => setProject(e.target.value)}
                  />
                </label>
                <datalist id="te-projects">
                  {projects.map((p) => (
                    <option key={p.id} value={p.name} />
                  ))}
                </datalist>
                <label>
                  Working directory
                  <input
                    name="cwd"
                    list="te-folders"
                    defaultValue={draft?.cwd}
                    spellCheck={false}
                  />
                </label>
                <datalist id="te-folders">
                  {[...new Set(folders)].map((path) => (
                    <option key={path} value={path} />
                  ))}
                </datalist>
              </div>
              <div className="te-row">
                <label>
                  Provider
                  <select
                    name="provider"
                    defaultValue={draft?.provider ?? "shell"}
                  >
                    <option value="shell">Shell</option>
                    <option value="codex">Codex</option>
                    <option value="claude">Claude Code</option>
                  </select>
                </label>
                <label>
                  Session policy
                  <select
                    name="mode"
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                  >
                    <option value="new">New</option>
                    <option value="existing">Existing</option>
                    <option value="continue">Continue predecessor</option>
                    <option value="resume">Resume by ID</option>
                  </select>
                </label>
                <label>
                  Session ID or predecessor
                  <input
                    key={mode}
                    name="session"
                    required={mode !== "new"}
                    disabled={mode === "new"}
                    defaultValue={mode === draft?.mode ? draft.session : ""}
                    list={mode === "continue" ? "te-predecessors" : undefined}
                  />
                </label>
                <datalist id="te-predecessors">{options}</datalist>
              </div>
              <h3>Dependencies</h3>
              {sources.length ? (
                <div className="te-links">
                  {sources.map(({ id, draft: other }) => (
                    <label key={id}>
                      <input
                        name="dependency"
                        type="checkbox"
                        value={id}
                        aria-label={`Dependency #${id} ${other.title}`}
                        defaultChecked={draft?.dependencies.includes(id)}
                      />
                      #{id} {other.title} · {other.project}
                    </label>
                  ))}
                </div>
              ) : (
                <span>No other tasks available.</span>
              )}
              <div className="te-between">
                <h3>Input bindings</h3>
                <button
                  type="button"
                  disabled={!sources.length}
                  onClick={() => {
                    markEdited();
                    setBindings([
                      ...bindings,
                      {
                        key: nextKey.current++,
                        input: { name: "", source: 0, output: "" },
                      },
                    ]);
                  }}
                >
                  Add input
                </button>
              </div>
              {bindings.map(({ key, input }) => (
                <div className="te-row" key={key}>
                  <label>
                    Input name
                    <input
                      required
                      name={"name" + key}
                      defaultValue={input.name}
                    />
                  </label>
                  <label>
                    Source task
                    <select
                      name={"source" + key}
                      required
                      defaultValue={input.source || ""}
                    >
                      <option value="">Choose task</option>
                      {options}
                    </select>
                  </label>
                  <label>
                    Named output
                    <input
                      required
                      name={"output" + key}
                      list="te-outputs"
                      defaultValue={input.output}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      markEdited();
                      setBindings(bindings.filter((row) => row.key !== key));
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <datalist id="te-outputs">
                {[
                  "output",
                  "diff",
                  "commit",
                  "stdout",
                  "stderr",
                  "validation",
                ].map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <label>
                Workspace source
                <select name="workspace" defaultValue={draft?.workspace ?? ""}>
                  <option value="">Use working directory</option>
                  {options}
                </select>
              </label>
              <div className="te-row">
                <label>
                  Success checks
                  <textarea
                    name="checks"
                    rows={2}
                    placeholder="One per line"
                    defaultValue={draft?.checks.join("\n")}
                  />
                </label>
                <label>
                  Retries
                  <input
                    name="retries"
                    type="number"
                    min={0}
                    max={255}
                    required
                    defaultValue={draft?.retries ?? 0}
                  />
                </label>
                <label>
                  Timeout (seconds)
                  <input
                    name="timeoutSeconds"
                    type="number"
                    min={1}
                    max={4294967295}
                    required
                    defaultValue={
                      restored?.timeoutSeconds === 0
                        ? ""
                        : (draft?.timeoutSeconds ?? 3600)
                    }
                  />
                </label>
              </div>
            </div>
          </fieldset>
        </div>
        {error && <div role="alert">{error}</div>}
        <div className="te-bar">
          <span role="status">
            {backupStatus ||
              (localCodex
                ? "Local Codex · New prompt or /goal objective"
                : currentPlatform() === "mac"
                  ? "Codex and Claude Code run in the working directory"
                  : "Draft only · Live agents unavailable")}
          </span>
          <button disabled={busy} type="button" onClick={discard}>
            Cancel
          </button>
          <button
            disabled={busy}
            type="submit"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            title={currentPlatform() === "mac" ? "⌘↩" : "Ctrl+Enter"}
          >
            Save draft
          </button>
        </div>
      </form>
    </dialog>
  );
}
