// Generated from src/board.rs
export type InputV1 = { name: string, source: number, output: string, };
export type ImageV1 = { 
/**
 * The number in the marker of the image, such as `[Image #1]`.
 */
number: number, path: string, };
export type DraftV1 = { title: string, instruction: string, images?: Array<ImageV1>, project: string, cwd: string, provider: string, 
/**
 * The model and the effort of the agent. Without them, the agent uses its
 * own settings.
 */
model?: string, effort?: string, mode: string, session: string, dependencies: Array<number>, inputs: Array<InputV1>, passOn?: string, 
/**
 * The tasks in `dependencies` whose result it does not get.
 */
ignores?: Array<number>, workspace: number | null, checks: Array<string>, retries: number, timeoutSeconds: number, };
export type CardV1 = { id: number, revision: number, draft: DraftV1, };
export type KeyV1 = { id: number, revision: number, };
export type BoardActionV1 = { "kind": "list" } | { "kind": "save", id: number | null, revision: number | null, draft: DraftV1, } | { "kind": "remove", id: number, } | { "kind": "order", ids: Array<number>, } | { "kind": "restore", id: number, draft: DraftV1, } | { "kind": "swap", task: KeyV1, with: KeyV1, };
export type SuggestionV1 = { 
/**
 * What replaces the word.
 */
text: string, detail: string, };
export type SuggestionsV1 = { 
/**
 * The end of the text that a suggestion replaces.
 */
word: string, items: Array<SuggestionV1>, };
export type ModelV1 = { id: string, name: string, 
/**
 * The agent lists it apart from the models that it recommends.
 */
other: boolean, 
/**
 * From the least to the most.
 */
efforts: Array<string>, };
export type ModelsV1 = { models: Array<ModelV1>, 
/**
 * One of the models. Empty when the agent does not say.
 */
model: string, 
/**
 * What the agent uses with that model. Empty when it does not say, or
 * when the model has no efforts.
 */
effort: string, };
