import { useEffect, useState } from "react";
import type { ModelV1 } from "./board-api";
import { taskFailed } from "./task-failures";

/** The models of an agent, for a task in this folder. The first one stands for
 * the settings of the agent. */
export type ListModels = (provider: string, cwd: string) => Promise<ModelV1[]>;

/** The words of the agent. Without one, its own settings hold. */
export type ModelChoice = { model?: string; effort?: string };

export const effortName = (effort: string) =>
  effort === "xhigh"
    ? "Extra high"
    : effort.charAt(0).toUpperCase() + effort.slice(1);

/** What the agent can do with a model. One that it does not list anymore has
 * the efforts of the default. */
const effortsOf = (models: ModelV1[], id = "") =>
  (models.find((model) => model.id === id) ?? models[0])?.efforts ?? [];

/** An effort that the new model does not have goes. Codex would then use the one
 * in its settings, which the model can also not have, so there the model comes
 * with its own. Without a list, nobody knows what the model has. */
export function withModel(
  { effort }: ModelChoice,
  model: string,
  models: ModelV1[],
): ModelChoice {
  const keeps =
    !models.length || (effort && effortsOf(models, model).includes(effort));
  const own = models.find(({ id }) => id === model)?.effort;
  return { model: model || undefined, effort: keeps ? effort : own };
}

const arrow = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="m4 6 4 4 4-4" />
  </svg>
);

/** The model and the effort of an agent. It asks the agent for them once, so
 * another agent needs another `key`. */
export function ModelFields({
  choice,
  list,
  choose,
}: {
  choice: ModelChoice;
  list: () => Promise<ModelV1[]>;
  choose: (next: ModelChoice) => void;
}) {
  const { model = "", effort = "" } = choice;
  const [models, setModels] = useState<ModelV1[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    list().then(
      (models) => {
        if (!live) return;
        setModels(models);
        setLoading(false);
      },
      (reason) => {
        if (!live) return;
        setError(taskFailed("Could not load the models", reason));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const option = ({ id, name }: ModelV1) => (
    <option key={id} value={id}>
      {name}
    </option>
  );
  const others = models.filter(({ other }) => other);
  const efforts = effortsOf(models, model);
  const none = models.length > 0 && !efforts.length && !effort;
  const more = loading && (
    <option disabled value="loading">
      Loading…
    </option>
  );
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
          {!models.length && <option value="">Default</option>}
          {models.filter(({ other }) => !other).map(option)}
          {model && !models.some(({ id }) => id === model) && (
            <option value={model}>{model}</option>
          )}
          {others.length > 0 && (
            <optgroup label="More models">{others.map(option)}</optgroup>
          )}
          {more}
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
          <option value="">Default</option>
          {effort && !efforts.includes(effort) && (
            <option value={effort}>{effortName(effort)}</option>
          )}
          {efforts.map((name) => (
            <option key={name} value={name}>
              {effortName(name)}
            </option>
          ))}
          {more}
        </select>
        {arrow}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
