# Frontend rules

Read this core file before you change UI code: HTML, CSS, templates, or JavaScript that builds UI. Read it in full before the first UI edit in the current session, and again after each compaction. This is an instruction; no blocking hook is installed.

Read a topic file in `design/topics/` only when your task touches that area:

| Topic file | Read when touching |
| --- | --- |
| `design/topics/forms-and-controls.md` | Forms, inputs, pickers, choice lists, dropdowns, dialogs with fields (full Section 10) |
| `design/topics/motion-and-model-output.md` | Animations, transitions, hover/press effects, AI/model output UI (Sections 11b and 12) |
| `design/topics/copy-and-signin.md` | UI copy, sign-in, password reset, invite, or connect-device pages (Sections 14 and 15) |
| `design/topics/patterns-to-avoid.md` | Any new or restyled page or component, including landing pages, marketing screens, pricing tables and sources (Section 17) |

## 1. Read order and precedence

1. This file: rules for every project.
2. The brand file of the project, if it has one. It gives the tokens: font, colors, spacing, radius, heights. For a new app without tokens, define a coherent token set before implementing components.
3. The `DESIGN.md` of the repository, if there is one. It lists the building blocks of this app and where they are.

When two rules conflict, the more specific file wins: `DESIGN.md`, then the brand file, then this file. The accessibility minimums in section 13 always apply.

## 2. Before you write code

Do these steps for every UI change, also for a single button.

1. Find the existing building block. Search the code for what you need (`picker`, `calendar`, `month`, `combo`, `dialog`, `status`, `chip`, `table`, `button`, `empty`). Use it as it is.
2. Find one page in the same app that does the same job. Copy its structure: page head, toolbar, spacing, table, empty state.
3. Use only the tokens of the app: its CSS custom properties and the scales in the brand file. Do not type a new hex color, font size, font weight, radius, shadow or spacing value.
4. If no building block exists, build it once as a reusable component. Use it everywhere it applies. Add it to `DESIGN.md`.
5. Do not use a component library or a CDN (shadcn, Tailwind UI, Bootstrap, Material UI, icon CDNs). The apps have their own components.
6. Name what the user must recognize and decide on this screen. Show that: the logo and name of a supplier, the amount, the date, a preview of the document. A file name, an ID or a domain is not a label for a person.
7. Design the screen for the task, not for the data model. When the user picks from one list for another list, show both side by side with the chosen item visible, and put the likely match first. Two stacked scrolling lists are not a design.
8. Merge what is the same for the user: one supplier has one name and one logo everywhere ("klarna", "Klarna Bank AB" → Klarna).
9. Show only the text the user needs. No taglines, helper texts, counters or subtitles that nobody asked for, and no sentence that explains the product, an app or a page, also not on a start, hub or demo page. A name and a heading are enough. If a screen needs extra text to make sense, fix the layout instead.

The same thing looks and works the same on every page: the same date picker, the same search list, the same button, the same number format, the same font.

## 3. Layout and grid

- Use one spacing scale with a 4 px base: 4, 8, 12, 16, 24, 32, 48, 64. Use no other values for margin, padding or gap.
- Small gaps inside a group, larger gaps between groups. A heading sits closer to its content than to the content above. A label sits closer to its field than to the next field.
- Group with space first. Add a border or a background only when space is not enough. Do not put a card inside a card.
- Let the parent set the spacing with `gap`. Do not give children outer margins that fight the gap.
- Align elements to a few shared edges. All pages of an app use the same page width, page padding and section gap.
- Use a simple, predictable order: page head (title left, at most one action right), then filters, then content.

## 4. Layout stability: the page never jumps

- A change of data, selection, hover, focus, tab or loading state does not move other elements.
- Give every number `font-variant-numeric: tabular-nums`, so that its width stays the same when it changes.
- Reserve the space for content that loads later: a fixed `min-height` for KPI tiles, charts and tables, or a skeleton with the size of the final content.
- Keep column widths when the rows change. Use `table-layout: fixed` or set widths on columns with variable content.
- Hover, focus and selected states change only color, background, outline or shadow. They do not change border width, padding, font weight or font size. If the selected state has a border, give the other states a transparent border of the same width.
- Do not insert messages above existing content. Put them in a reserved place or below the content.
- Use `scrollbar-gutter: stable` on panels that can get a scrollbar.
- Give images and embeds `width` and `height` or `aspect-ratio`.
- An empty result keeps its space and shows a short text. The area does not collapse.
- Test each view with the worst-case data of the app (`DESIGN.md` names the fixture): a 40-character name without a space, a 60-character e-mail address, an empty value, 0, 1, a seven-digit amount, a negative amount, no rows and one row more than a page. All fit at 390 px.
- A control keeps its width when its state changes. A busy button is as wide as the idle button.

## 5. Typography

- User preference: use Manrope, Geist or Inter when the project has no required brand font. Do not use Segoe UI, Arial or a generic system font as the primary design choice. Keep them only as fallbacks. Host font files locally.
- One font family per app (the brand file names it). Use only the weights of the brand file.
- Use only the type scale of the brand file. One h1 per page. Do not skip heading levels.
- Line height: 1.4 to 1.6 for body text, 1.1 to 1.3 for headings. Use unitless values.
- Line length: max. 75 characters for running text.
- Sentence case for headings, labels and buttons. All caps only for very short labels, with extra letter spacing. No eyebrow labels.
- No period at the end of a heading, headline, subheadline, button, label or tab. A period is only for running text. A question mark or an exclamation mark stays if the heading is a real question or exclamation.
- To de-emphasize text, use a smaller size or the muted text color. Do not go below the contrast minimum.

## 6. Numbers and tables

- Right-align numbers and their column headers. Left-align text. Never center numbers. IDs and postcodes are text.
- Use `tabular-nums` for every number in a table, KPI or chart label.
- Format with the locale (`Intl.NumberFormat('de-DE')`): `1.234,56 €`, `12 %`, `24.10.2026`. Put a non-breaking space between number and unit. Use the formatter functions of the app; do not write new ones.
- One format per column: the same decimals and the same unit. Put the unit in the header when all cells share it.
- Do not show more precision than the decision needs. Do not mix whole amounts and amounts with cents in one view.
- The first column names the row in words of the user, not with an internal ID.
- Use light row separators, not a grid of boxes. Add padding before you add lines.
- Keep the header row visible when a long table scrolls.
- Show a missing value the way the app already does. Do not invent a new placeholder.
- A total row sits at the end, set apart by weight or a line, with the same alignment as the column.
- Never cut an amount, a date or a status. Cut a name at its end. Cut a file name, an IBAN or an e-mail address in the middle, or let it wrap. A text that is cut shows in full in the tooltip of the app and on keyboard focus.
- A count follows the plural rule: "No invoices", "1 invoice", "2 invoices". Never "1 invoices" or "invoice(s)". Use the plural helper of the app.
- Show a relative time ("yesterday", "3 days ago") only for an event of the last 7 days. After that, and for every date with a legal meaning (invoice date, due date, time of a stamp), show the date.
- Show a value that the user compares or types (IBAN, code, number) in groups of four, in a font and size where l, I and 1, O and 0, rn and m differ. Show the real address of a sender, not only its display name.
- A badge shows the number that the user must act on (open, overdue, waiting), not a total.
- A table with more than 100 rows gets its rows in pages from the server, with real rows (browser search, print and screen readers keep working). A list with thousands of entries filters on the server.

## 7. Color

- Use semantic tokens: brand, text, muted, line, surface, positive, negative, warning. No raw hex in a component.
- One accent color for interaction. Everything else is neutral. Status colors only for status.
- Never show information by color alone. Add text, an icon or a shape.
- A status is colored text, for example "Running" in the positive color. Never put a dot, a circle or a bullet in front of a status, a badge or a list item. It looks like generated UI. This rule wins over a brand file that shows a status dot.
- Contrast: text at least 4.5:1. Large text, input borders, icons and focus rings at least 3:1.
- No gradients, glow or glass effects in app UI unless the brand file allows them.

## 8. Shape and elevation

- Use the radius scale of the brand file. The same component has the same radius on every page.
- A nested element has a radius equal to or smaller than its parent.
- Check inherited CSS. Example: inside a table with `border-collapse: collapse`, an element with `display: table` inherits the collapse and loses its radius.
- Flat content (cards, tables, panels) has a 1 px border and no shadow. Only floating UI (menu, popover, dialog, toast) has a shadow.
- Floating UI (calendar, menu, suggestion list) opens in the top layer (`popover`, `<dialog>`, `::picker(select)`) and stays inside the window. A dialog or a scrolling container never cuts it off. Open it once inside a dialog and near the right edge before you finish.
- A menu or popover grows out of its trigger. Set `transform-origin` to the corner next to the trigger: a menu that opens below and to the right of its button grows from its top left corner. When the menu flips to fit the window, the origin flips with it.
- A submenu stays open while the pointer moves diagonally toward it. Use a safe triangle from the pointer to the submenu edges, so the pointer can cross other items on the way.
- No lift or scale on hover. On a touch screen a press scales the control to 0.97 for 120 ms. On a desktop a press darkens the background only, with no movement.
- A control that shows on hover (row actions) stays while the pointer moves toward it and for 200 ms after the pointer leaves. On a touch screen and on keyboard focus it is always visible.

## 9. Buttons and links

- One primary button per page area. Other actions are secondary or text buttons. A destructive action uses the danger style.
- An action that can be put back (archive, mark as paid, delete a draft, remove a line) runs at once and offers "Undo" (section 11), on the phone the same as on the desktop. Only an action that cannot be put back asks first: send, sign, close a month, new PIN, disconnect a device, delete for good. The question names the item and the consequence in visible text, and its button repeats the verb ("Remove access"), never "OK" or "Yes". Do not ask when an undo exists.
- A button does an action. A link goes to a place. Do not swap them. A link is an `<a href>`: Ctrl click and middle click open it in a new tab. A table row that opens an item has a real link on its name.
- Label: verb plus object, sentence case, short ("Monat wählen", "Als CSV laden"). Do not use "OK" or "Absenden" when a specific verb exists.
- All buttons in one group have the same height. A recurring action is in the same place on every page.
- Every control has visible hover, focus, active and disabled states.
- An action that sends, pays, signs, imports or deletes waits for the server: keep the label and the width, show a spinner in the button, set `aria-busy` and block a second click. The busy state is visible without a pointer; a cursor change is not enough. The server accepts the same submit twice with one effect: a repeated request returns the first result. A frequent small action shows its result at once (section 11). Do not disable a submit button in advance; show what is missing when the user tries.
- A control answers on press: show the pressed state at pointer-down and do the action on release. Only the keys of a keypad act at pointer-down.
- A button or menu entry that opens a dialog for more input ends with `…` ("Rename…"). One that acts at once does not.
- An icon-only button has an `aria-label` and a tooltip with the same name, plus its shortcut if it has one.

### Tooltips

- Use the tooltip block of the app, not the `title` attribute. A `title` text does not show on keyboard focus or touch, cannot open the next tooltip at once, and does not look like the app. Add a check (lint rule or test) that fails on `title` on a button.
- The tooltip opens on hover and on keyboard focus. The first one opens after 700 ms. While a tooltip is open, or for 300 ms after it closes, the next one opens at once: the user is scanning a row of icons. A tooltip that opens at once opens with no animation.
- A tooltip on an icon whose meaning the user needs at once (a status or a warning sign) opens after 200 ms.
- Escape closes the tooltip. The tooltip opens in the top layer and stays inside the window. It never holds the only copy of information that the user needs to act; it names or explains.

## 10. Forms and choice controls (summary)

- Never use native browser choice controls (`<select>`, `type="date"`, `type="month"`, `<datalist>`), and never build `<details>`/`<summary>` or ▶/▼ disclosure toggles. Read `design/topics/forms-and-controls.md` in full when building or editing forms, pickers, or choice lists.

## 11. States and feedback

- Every data view has four states: loading, empty, error and content. Design all four before you finish.
- Loading: the control that started it answers at once (pressed, busy or selected). Keep the old content for the first 300 ms. After that, show a skeleton in the final shape (table, cards) or a spinner (one action), and keep it for at least 400 ms, so it does not flash. Never a blank area.
- A job that takes more than 10 s (import, export, mailbox sync, reading documents) runs in the background. Show real steps and real counts ("7 of 12 receipts read"). The user can go on and can leave the page. Never show an invented step or a percentage without a real number. A progress bar does not go backwards.
- Empty: say what is missing and why. Give one next action if there is one. On first use, give up to three real ways to start (import, connect, first entry). No sample rows. "No results for these filters" is not the same as "no data yet".
- Error: put it next to its cause, in plain words, with a way forward. Not in a toast. Never `alert()`.
- Success: a short confirmation. Use a toast only for passive information. The one exception is the undo: a toast with "Undo" stays at least 6 s and while the pointer or the focus is on it, and Ctrl+Z does the same. The undo puts back the item, its place and the selection.
- An action that leaves the system (send, pay, sign, submit, close a month) ends in a result state that stays on the item: what, to whom, when ("Sent to billing@example.com, 14:32"). The progress shows only as long as the server works. Never add a wait on purpose to look thorough.
- Say only what is true about an action that leaves the system: "Sending" until the mail server confirms, then "Sent". If it fails, say what happened to the user's work: "Not sent. The draft is saved."
- The current filter, sort and selection are always visible, and filter, sort, page, tab and the open item are in the address. Reload, Back and a copied link show the same view. Back restores the scroll position.
- Each view sets the page title, most specific part first: "INV-2026-0412 · Invoices · Books".
- Only the user clears a selection of several rows. It stays through sort, filter, paging and a failed bulk action. Shift click selects a range.
- A new, imported or duplicated item appears in view and marked, also when the current filter would hide it.
- A frequent small action (tick as done, assign, mark as paid, change one field, move an item) shows its result at once, before the server answers. Save in the background. If the save fails, put the old state back, show the error next to the item and give a way to retry. If the user typed text, keep the text and retry; do not throw it away. Do not reload the page or the list for a change of one item.
- Save the changed field, not the whole form, so two people in one record do not remove each other's work. When two people change the same field, the later change wins and the item shows one line: "Lisa changed the amount at 14:02".
- Give each frequent action a time budget from click to visible result: 100 ms feels instant, 1 s keeps the flow. Measure it in the running app with realistic data and a throttled network, and write the result in the PR. Name the five most frequent actions of the app in `DESIGN.md` and keep a browser test that fails when one of them is over its budget. A navigation marks the new item as active within 100 ms, before the content loads. A write has a server budget of 500 ms.
- For AI/model output and animation rules (Sections 11b and 12), read `design/topics/motion-and-model-output.md`.

## 13. Accessibility minimums

- Show focus with `:focus-visible` at 3:1 contrast against what is behind it. All apps use the same ring: 2 px ink with 2 px offset. It shows for keyboard focus and in text fields, not after a mouse click on a button. Never set `outline: none` without a replacement; a border that changes by 1 px is not a replacement.
- Click targets are at least 24 × 24 px, and 44 × 44 px for touch. If the visible control is smaller, extend its hit area with a pseudo element.
- Everything works with the keyboard. Use semantic elements: `button`, `a`, `label`, `table` with `th scope`, `dialog`.
- Announce asynchronous updates with `aria-live`.
- The page works at 390 px width without horizontal page scroll. A wide table scrolls inside its own container.
- A dialog takes the focus when it opens, keeps it inside, and gives it back to its trigger when it closes. Escape closes only the top layer: tooltip, then submenu, then menu, then dialog. When a row goes away, the focus moves to the next row.
- A one-key shortcut never fires while the focus is in a field. A shortcut does not need AltGr or Shift on the keyboard layouts of your users. Show the key names of the user's system ("Ctrl", "⌘").
- Every gesture (swipe, drag, long press) has a visible control that does the same. A drag follows the finger 1:1, captures the pointer and ignores a second finger.
- Touch screens: `touch-action: manipulation` on controls, `overscroll-behavior: contain` on dialogs and sheets, safe area insets on bars at the screen edge. Do not turn off zoom on a page that people read. The one exception is the page of a shared kiosk tablet: it also blocks pinch zoom.

## 16. Check before you finish

Do this check once, at the end. Do not take many screenshots: use `read_page`, computed styles and one screenshot of the result.

- [ ] I used the existing building blocks. Nothing duplicates a component that exists.
- [ ] Only tokens: no new color, font size, weight, radius, shadow or spacing value.
- [ ] Spacing is on the scale, and groups read as groups.
- [ ] Nothing moves when data, hover, focus, selection or loading state change.
- [ ] Numbers: right-aligned, tabular figures, the number format of the user's locale, one format per column.
- [ ] Loading, empty, error and long-text states are correct.
- [ ] Keyboard and focus work. 390 px width works.
- [ ] Icon buttons have tooltips (no `title`). Menus grow from their trigger. Searchable lists open with focus in the search. Frequent actions show their result at once.
- [ ] The component looks the same as on the other pages of the app.
- [ ] The user can decide with what is on the screen: names, logos, amounts, a preview. No file names or IDs as labels.
- [ ] I used it in the browser with realistic data, like the user does, and fixed what looked generic.
- [ ] A busy button keeps label and width. A double click, a reload and a retry do the action once.
- [ ] Reload and Back show the same view. The page title names it. Names that open an item are links.
- [ ] Enter saves, Escape closes one layer, the focus returns to the trigger.
- [ ] No motion on keyboard actions, no overshoot, no hover style on touch, the spinner lives with reduced motion.
- [ ] The view holds with the worst-case data of the app.
- [ ] The UI uses no pattern from `design/topics/patterns-to-avoid.md`.
