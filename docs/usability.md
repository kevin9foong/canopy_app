# Usability of the main flows

Canopy is for a person who runs several coding agents at once and is often doing something else. It is usable when that person can do these things with no manual:

1. **See** what needs them, from any view, in one look.
2. **Do** the next step in few actions, by pointer or by keyboard.
3. **Know** what happened after each action, and why something failed.
4. **Recover** from a slip with no lost work.
5. **Read** everything on the screen, at any window size, in the dark and the light theme.

## Metrics

Run `node tests/usability.mjs`. It opens each state of each flow in the browser test page, in both themes and three window sizes, and does each key task with real clicks and keys. It needs a local Chrome.

| Metric                                                                                    | Target                             | Name in the report |
| ----------------------------------------------------------------------------------------- | ---------------------------------- | ------------------ |
| Actions for a key task. A click, a key chord and a text typed in one go each count as one | At or under the budget of the task | `actions`          |
| Time until the page shows something after an action                                       | 100 ms or less                     | `response`         |
| Controls that show where the keyboard is                                                  | All                                | `focus mark`       |
| Keyboard focus on a control that something covers                                         | None                               | `focus hidden`     |
| Keyboard focus on nothing after a key task                                                | None                               | `focus lost`       |
| Contrast of text: 4.5 to 1, or 3 to 1 for large text                                      | No miss                            | `contrast`         |
| Size of a control: 24 by 24 pixels, or that much room around it                           | No miss                            | `target`           |
| Text that is cut, with no tooltip that has all of it                                      | None                               | `cut`              |
| Controls with no name for a screen reader                                                 | None                               | `unnamed`          |
| Controls that something covers in part                                                    | None                               | `covered`          |
| Sideways scroll of the page                                                               | None                               | `sideways`         |

The states and the budgets are in [`tests/usability/flows.mjs`](../tests/usability/flows.mjs). When you add a state to a main flow, add it there.

The script does not judge words. Check these by hand:

- A failure says what failed and what to do next.
- An action that destroys work asks first or can be undone. Escape, a closed page and a reload keep typed text.
- One thing has one name in the app, the guide and the shortcut list.
