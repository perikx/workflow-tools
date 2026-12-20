# Forms and choice controls (Frontend rules, Section 10)

Read this topic file when building or editing forms, inputs, choice lists, pickers, dropdowns, or dialogs with fields.

- Every field has a visible label. A placeholder is not a label.
- Choose the control by the number of options:
  - 2 or 3 options: radio buttons or a segmented control.
  - A short fixed list (year, role, period): the list component of the app without search, or choice chips on a website.
  - A long list (more than about 12 entries) or a search by name: the searchable list component of the app.
- Never use a native browser control for a choice: no `<select>`, no `type="date"`, no `type="month"`, no `<datalist>`. They look generic and different in every browser. If the app or site has no component for the job yet, build one in its style first. Add a check to the repo that fails on these tags.
- Every dropdown, menu and list is in the style of the app: the app font, the menu radius and shadow of the brand file, no visible scrollbar. A list of suppliers, companies or people shows their logo or avatar in each entry and in the closed field, as the rows of the app do. A list that only works is not done: before you finish, open it and compare it with the other menus of the app.
- A searchable list opens with the focus in its search field. Typing filters, the arrow keys move the highlight, Enter chooses, Escape closes and puts the focus back on the trigger. The chosen entry is highlighted and in view when the list opens. The highlight stops at the last entry and does not jump to the first. When the list scrolls, one more entry stays visible past the highlight. Pointer and arrow keys move the same highlight.
- In a list with more than one choice, the chosen entries are at the top when the list opens. An entry does not move while the list is open, so the user can undo a wrong click in the same place. The list sorts again at the next open.
- No `<datalist>`. No `<details>`/`<summary>`, no ▶/▼ toggles, no "click the arrow to expand" lists. Show a short list directly, or open it in the app's dialog or sheet from a text button such as "8 ausgeblendet". Remove such a fold-out when you find one in code you touch.
- Dates and months: always the picker of the app (see `DESIGN.md`). Never a browser-native calendar.
- The field width follows the expected input length.
- Show a validation message next to its field. Say what is wrong and how to fix it. Keep the user's input. Do not mark a field as wrong while the user types.
- Use the correct `type`, `inputmode` and `autocomplete`. Never block paste.
- Label and control are one target. A click on the text of a checkbox or radio button, or on the row of a choice list, does the same as a click on the control. There is no dead zone between them.
- Enter in a one-line field does the primary action of the form or dialog. In a `textarea`, Ctrl+Enter does it. After a failed submit, the focus goes to the first field with an error.
- Remove spaces at the start and the end of a value. Accept a pasted IBAN, tax number or code with spaces and in any letter case, and format it when the user leaves the field. Set `spellcheck="false"` and `autocapitalize="off"` on e-mail, code and number fields.
- When the answers are predictable, offer them as choices first and a text field last.
- A field with a value is always visible, also when it is a rare field that opens from a text button.
- Warn before input is lost: when the user leaves the page, and when Escape or a click outside would close a dialog with changed fields.
- Put the focus in the main field of a dialog on desktop. Do not do it on a touch screen: the keyboard hides the dialog.
- A text field has at least 16 px font size on a touch screen. iOS zooms into a smaller field.
