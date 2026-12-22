import type { CardV1, DraftV1 } from "./board-api";

export type Link = {
  id: number;
  card: CardV1 | undefined;
  labels: string[];
};

export function dependencyEdges(draft: DraftV1): Map<number, string[]> {
  const edges = new Map<number, Set<string>>();
  function add(id: number, label: string) {
    const labels = edges.get(id);
    if (labels) labels.add(label);
    else edges.set(id, new Set([label]));
  }

  for (const id of draft.dependencies) add(id, "Prerequisite");
  for (const input of draft.inputs)
    add(input.source, `Input ${input.name} from ${input.output}`);
  if (draft.workspace !== null) add(draft.workspace, "Workspace");
  if (draft.mode === "continue") add(Number(draft.session), "Continue session");
  return new Map(Array.from(edges, ([id, labels]) => [id, [...labels]]));
}

export function neighborhood(cards: CardV1[], id: number) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const incoming: Link[] = [];
  const outgoing: Link[] = [];
  for (const card of cards) {
    const edges = dependencyEdges(card.draft);
    if (card.id === id) {
      for (const [source, labels] of edges)
        incoming.push({ id: source, card: byId.get(source), labels });
    }
    const labels = edges.get(id);
    if (labels) outgoing.push({ id: card.id, card, labels });
  }
  return { incoming, outgoing };
}
