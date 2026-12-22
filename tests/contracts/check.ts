import type { WindowStateV1, ActionV1 } from "../../src/layout";
import type { ProjectsV1, ProjectActionV1 } from "../../src/projects";
import type * as Current from "../../src/api";
import type { ManagedActionV1 } from "../../src/managed-api";
import type * as Frozen from "./v1";
import type { CatalogV1 } from "../../src/catalog";

import type { BoardActionV1, CardV1 } from "../../src/board-api";
import type { QueueActionV1, QueueV1, LimitsV1 } from "../../src/queue-api";
import type { ProgressActionV1, ProgressV1 } from "../../src/progress-api";
import type { ControlActionV1, ControlV1 } from "../../src/control-api";
// Check both directions so old and new peers can exchange messages.
type Accepts<Expected, Actual extends Expected> = Actual;
export type Compatibility = [
  Accepts<Frozen.ManagedActionV1, ManagedActionV1>,
  Accepts<ManagedActionV1, Frozen.ManagedActionV1>,
  Accepts<Frozen.ControlActionV1, ControlActionV1>,
  Accepts<ControlActionV1, Frozen.ControlActionV1>,
  Accepts<ControlV1, Frozen.ControlV1>,
  Accepts<Frozen.ControlV1, ControlV1>,
  Accepts<Frozen.LimitsV1, LimitsV1>,
  Accepts<LimitsV1, Frozen.LimitsV1>,
  Accepts<Frozen.ProgressActionV1, ProgressActionV1>,
  Accepts<ProgressActionV1, Frozen.ProgressActionV1>,
  Accepts<ProgressV1, Frozen.ProgressV1>,
  Accepts<Frozen.ProgressV1, ProgressV1>,
  Accepts<Frozen.QueueActionV1, QueueActionV1>,
  Accepts<QueueActionV1, Frozen.QueueActionV1>,
  Accepts<QueueV1, Frozen.QueueV1>,
  Accepts<Frozen.QueueV1, QueueV1>,
  Accepts<Frozen.BoardActionV1, BoardActionV1>,
  Accepts<BoardActionV1, Frozen.BoardActionV1>,
  Accepts<CardV1, Frozen.CardV1>,
  Accepts<Frozen.CardV1, CardV1>,
  Accepts<Frozen.ProjectsV1, ProjectsV1>,
  Accepts<ProjectsV1, Frozen.ProjectsV1>,
  Accepts<Frozen.ProjectActionV1, ProjectActionV1>,
  Accepts<ProjectActionV1, Frozen.ProjectActionV1>,
  Accepts<Frozen.WindowStateV1, WindowStateV1>,
  Accepts<WindowStateV1, Frozen.WindowStateV1>,
  Accepts<Frozen.ActionV1, ActionV1>,
  Accepts<ActionV1, Frozen.ActionV1>,
  Accepts<Frozen.CatalogV1, CatalogV1>,
  Accepts<CatalogV1, Frozen.CatalogV1>,
  Accepts<Frozen.RequestV1, Current.RequestV1>,
  Accepts<Current.RequestV1, Frozen.RequestV1>,
  Accepts<Frozen.ReplyV1, Current.ReplyV1>,
  Accepts<Current.ReplyV1, Frozen.ReplyV1>,
];
