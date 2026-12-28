import * as checkIn from "./check-in.ts";
import * as plan from "./plan.ts";
import * as reading from "./reading.ts";
import * as terminals from "./terminals.ts";
import * as workspace from "./workspace.ts";

/** For each main flow, the states that a person meets, and the key tasks with
 * the most actions that each may take. */
export const flows = { workspace, terminals, reading, plan, checkIn };
