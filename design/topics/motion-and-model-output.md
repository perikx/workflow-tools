# Motion and model output (Frontend rules, Sections 11 and 12)

Read this topic file when adding transitions, animations, hover/press effects, or UI for AI/model output.

## Output from a model

- Mark each value that a model filled in, and show its source next to it (the place in the receipt, the mail). One click corrects it. A later model run never overwrites a value that a person set.
- Show model text as it arrives. Do not hold a finished text back, and do not add a delay or a typing effect.
- For a result that the user must trust, list what was checked: "3 receipts read, 2 entries matched, 1 open".
- A model job has three states for the user: "Running", "Waiting for you", "Done". "Waiting for you" sorts first and is the only one that counts in a badge. A running job says what it works on and has "Cancel".
- Put the model action at the item (the invoice, the receipt, the selected rows) and offer two or three named actions before a free text field.

## Motion

- Animate only to show a state change or to give feedback. Decide by how often the user sees it. An action that a user does about 100 times a day, or starts from the keyboard (shortcut, command list, tab switch, filter, sort), has no motion. An occasional layer (dialog, sheet, toast, a menu opened with the pointer) has a short transition.
- No motion as a reward: no confetti, bounce, pop, streak or sound for a finished task. A short vibration (about 12 ms) only confirms a commit on a touch screen, such as an accepted stamp.
- Use 100 to 160 ms for a press, 125 to 200 ms for a tooltip, 150 to 250 ms for a menu, max. 300 ms for a dialog or a sheet. An exit is shorter than its entry. Animate only `transform` and `opacity`. Never `transition: all`.
- Easing: `ease-out` for what enters or leaves, `ease-in-out` for what moves on the screen, `linear` for a spinner. Never `ease-in`. No curve that overshoots (a `cubic-bezier` value above 1 or below 0).
- A layer never grows from nothing: start at `scale(0.95)` or more with `opacity: 0`. A dialog grows from its center, a menu from its trigger (section 8). A layer leaves the way it came.
- Use a CSS transition with `@starting-style`, not a keyframe animation, for a layer that the user can open and close fast. A transition can turn around; a keyframe animation starts again.
- Put every `:hover` style inside `@media (hover: hover) and (pointer: fine)`. On a touch screen a hover style stays stuck after a tap.
- Respect `prefers-reduced-motion`: remove movement and scale, keep a short fade, and keep the spinner and the progress bar alive.
