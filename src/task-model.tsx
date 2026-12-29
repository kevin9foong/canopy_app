import { useEffect, useState } from "react";
import type { ModelV1, ModelsV1 } from "./board-api";
import { taskFailed } from "./task-failures";

/** The models of an agent, and what it uses in this folder for a task that
 * says only this model, or nothing. */
export type ListModels = (
  provider: string,
  cwd: string,
  model: string,
) => Promise<ModelsV1>;

/** The words of the agent. Without one, its own settings hold. */
export type ModelChoice = { model?: string; effort?: string };

export const effortName = (effort: string) =>
  effort === "xhigh"
    ? "Extra high"
    : effort.charAt(0).toUpperCase() + effort.slice(1);

/** What a person chose, and for the rest what the agent uses. */
export const withOwn = (
  { model, effort }: ModelChoice,
  own?: ModelChoice,
): ModelChoice => ({
  model: model || own?.model || undefined,
  effort: effort || own?.effort || undefined,
});

/** An effort that the new model does not have goes. Without a list, nobody
 * knows what the model has. */
export function withModel(
  { effort }: ModelChoice,
  model: string,
  models: ModelV1[],
): ModelChoice {
  const has = models.find(({ id }) => id === model)?.efforts;
  const keeps = !has || (effort && has.includes(effort));
  return { model, effort: keeps ? effort : undefined };
}

export type AgentModels = {
  models: ModelV1[];
  /** What the agent uses without the rest of the choice. */
  own?: ModelChoice;
  loading: boolean;
  error: string;
};

/** Asks the agent again for another folder or model, because each of them can
 * have its own settings. An answer to an earlier question does not count. */
export function useModels(
  list: ListModels | undefined,
  provider: string,
  cwd: string,
  model = "",
): AgentModels {
  const question = JSON.stringify([provider, cwd, model]);
  const [told, setTold] = useState<{
    question: string;
    provider: string;
    answer?: ModelsV1;
    error?: string;
  }>();
  useEffect(() => {
    if (!list) return;
    let live = true;
    const tell = (rest: { answer?: ModelsV1; error?: string }) =>
      live && setTold({ question, provider, ...rest });
    list(provider, cwd, model).then(
      (answer) => tell({ answer }),
      (reason) =>
        tell({ error: taskFailed("Could not load the models", reason) }),
    );
    return () => {
      live = false;
    };
  }, [question, !list]);
  const now = told?.question === question ? told : undefined;
  return {
    models: (told?.provider === provider && told.answer?.models) || [],
    own: now?.answer,
    loading: !!list && !now,
    error: now?.error ?? "",
  };
}

const arrow = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="m4 6 4 4 4-4" />
  </svg>
);

/** The model and the effort of an agent. They show what the agent uses until a
 * person chooses another one. */
export function ModelFields({
  choice,
  from: { models, own, loading, error },
  choose,
}: {
  choice: ModelChoice;
  from: AgentModels;
  choose: (next: ModelChoice) => void;
}) {
  const { model = "", effort = "" } = withOwn(choice, own);
  const option = ({ id, name }: ModelV1) => (
    <option key={id} value={id}>
      {name}
    </option>
  );
  const others = models.filter(({ other }) => other);
  const known = models.find(({ id }) => id === model);
  const efforts = known?.efforts ?? [];
  const none = !!known && !efforts.length && !effort;
  // An agent that does not say what it uses still uses its settings.
  const unknown = loading ? "Loading…" : "Default";
  return (
    <div className="task-model">
      <div>
        <label htmlFor="task-model">Model</label>
        <select
          id="task-model"
          value={model}
          onChange={(event) =>
            choose(withModel(choice, event.target.value, models))
          }
        >
          {!model && <option value="">{unknown}</option>}
          {models.filter(({ other }) => !other).map(option)}
          {model && !known && <option value={model}>{model}</option>}
          {others.length > 0 && (
            <optgroup label="More models">{others.map(option)}</optgroup>
          )}
        </select>
        {arrow}
      </div>
      <div>
        <label htmlFor="task-effort">Effort</label>
        <select
          id="task-effort"
          value={effort}
          disabled={none}
          title={none ? "This model has no choice of effort" : undefined}
          onChange={(event) =>
            choose({ ...choice, effort: event.target.value || undefined })
          }
        >
          {!effort && <option value="">{none ? "None" : unknown}</option>}
          {effort && !efforts.includes(effort) && (
            <option value={effort}>{effortName(effort)}</option>
          )}
          {efforts.map((name) => (
            <option key={name} value={name}>
              {effortName(name)}
            </option>
          ))}
        </select>
        {arrow}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
