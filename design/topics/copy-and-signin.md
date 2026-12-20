# Copy and sign-in pages (Frontend rules, Sections 14 and 15)

Read this topic file when writing UI copy or building sign-in, password reset, invitation, or device-connect pages.

## Text in the UI

- The core file, Section 2 step 9, says which text to show at all. It applies to every screen.
- Before you design, learn the product, the user, the task and how often the user repeats it. Choose details from that. Name the two ends: the person who does the task every day and the person who does it once a year. Both must finish. Do not design for the average of them.
- Give each feature, element, animation and abstraction a clear purpose. Remove each one that does not improve the interface. Check how a removal affects the rest of the screen.
- Use simple, predictable layouts that reduce effort. Build quality from many small, careful decisions, not from one standout feature.
- Count the cumulative cost of small delays in repeated use.
- One word for one thing in labels, buttons, headings and messages. Use the words of the users.
- Use the typography of the UI language: its quotation marks, its letters with diacritics and a real ellipsis (`…`).

## Sign-in pages

All apps of one owner use the same sign-in. Each page without a session follows it: sign in, forgot password, new password, invitation, connect a device.

- Layout: the logo top left. The card is in the left half, centered. A picture is in the right half, 4:5, with the dialog radius, centered on the height of the window. Below 900 px width there is no picture, and the browser does not load it.
- Text: only the heading of the card, one or two words ("Sign in", "Forgot password", "New password"). No claim, no tagline, no sentence that says what the product does. A line under the heading only when the user cannot go on without it, for example where to find a code.
- Order in the card: first the other ways as secondary buttons (Google, Microsoft, passkey, in this order, only the ones the app has), then the divider "or", then email and password, then the primary button "Sign in", then the link "Forgot password?". Without other ways the card starts with the fields.
- Every app has "Forgot password?". It sends a link by email and never says whether an account exists.
- Below the card: the privacy page and, if the app has them, the legal notice and a public page about the app. The root address of the app goes to the sign-in. A page about the app for visitors lives at its own path and is linked there.
- Color: light or dark, as the system of the user is set (`prefers-color-scheme`). The logo has a light and a dark version.
- Picture: only colors from the brand file. No people, no product screens, no text. Write its source and rights next to the file.
