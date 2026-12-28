import * as checkIn from "./check-in.mjs";
import * as plan from "./plan.mjs";
import * as reading from "./reading.mjs";
import * as terminals from "./terminals.mjs";
import * as workspace from "./workspace.mjs";

/** For each main flow, the states that a person meets, and the key tasks with
 * the most actions that each may take. */
export const flows = { workspace, terminals, reading, plan, checkIn };
