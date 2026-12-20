# Patterns to avoid and sources (Frontend rules, Section 17)

Read this topic file before you build or restyle any page or component, including landing pages, marketing screens and pricing tables.

## Visual style

- Do not use purple, blue or pink gradients. Do not use a purple glow.
- Do not use gradients that move, pulse or "breathe".
- Do not use gradient or textured page backgrounds for atmosphere. Use the surface color of the brand file.
- Do not use gradient text on headings.
- Do not use glass effects, background blur panels or blur blobs.
- Do not use grain or noise overlays.
- Do not use glowing buttons or soft blur halos.
- Do not use Roboto or a generic system font as the default. Follow the font preference in section 5 and the project brand file.
- Do not switch to a cream background with a serif font as a reaction against purple. Use the brand file.
- Do not make dark mode the default. Use the mode of the brand file.
- Do not use gray text on a colored background with low contrast.
- Do not use sparkle icons or emoji as icons or in headings.
- Do not add decorative checkmarks or favorite stars. Use the existing selection state, clear text, or numbers.
- Do not use abstract symbols where a literal icon shows the object.
- Do not use shadcn or Lucide defaults without changes.
- Do not round every element. Do not use pill-shaped buttons unless the brand file sets them. Use the radius scale.
- Do not use a colored left border on a card.
- Do not put a colored dot in front of a status, a badge or a list item (section 7).
- Do not show three icon boxes side by side as a feature row.

## Layout and components

- Do not use a Bento grid.
- Do not use a centered hero with three feature cards below it, for any industry.
- Do not place floating cards that do not align to the grid.
- Do not use a navigation bar that turns translucent on scroll.
- Do not stack the desktop layout for mobile. Design the mobile layout for the task.
- Do not use more whitespace than the content needs.
- Do not add tiny helper text under every element. See `copy-and-signin.md`.
- Do not add "made with love" or a similar line to a footer.
- Do not show a footer with more detail than the main content.
- Do not show a product screenshot inside a glowing frame.
- Do not show product screens in tilted 3D space.
- Do not use device mockups with soft shadows or reflections.

## Motion and interaction

- Do not use parallax scrolling.
- Do not animate content on scroll. No fade-in, slide-up or blur-out triggered by scroll.
- Do not use a typing effect in headings or text. Text that a model sends piece by piece is not a typing effect: show it as it arrives.
- Do not reward a finished task with confetti, a popping check, a sound or a streak.
- Do not use a curve that overshoots or bounces.
- Do not show a label only on hover.
- Do not fake progress: no invented steps, no percentage without a real number, no delay to look thorough.
- Do not make a swipe or a long press the only way to do something.
- Do not scale buttons on hover. Do not lift cards on hover.
- Do not animate link underlines.
- Do not use cursor effects or cursor transformations.
- Do not use expressive hover states. Change only color, as in section 4.
- Do not use a looping decorative video as the product demo. Show a real walkthrough of the task.

## Copy

- Do not add an eyebrow label, badge, "new" tag, "beta" badge or "early access" badge above a heading.
- Do not write a vague headline such as "Build faster than ever" or "Unlock your potential".
- Do not use the words "effortless", "seamless", "powerful", "intuitive", "supercharge", "reimagined", "reinvented" or "the future of".
- Do not write poetic copy. Write plain words for the user's task.
- Do not use many em dashes.
- Do not address broad groups such as "creators, founders, builders" without a real reason.
- Do not use "Get started" or "Try it free" as the call to action. Name the action, for example "Upload first invoice".
- Do not write a "How it works" section.
- Do not show a waitlist when the user can sign up.

## Proof and claims

- Do not show "trusted by" logos unless the customers agreed and the logos are verifiable.
- Do not show a user count or other number without a source and a date.
- Do not show live activity such as "someone just signed up" unless it is real and shown as real.
- Do not write testimonials from invented people. Do not use AI-made avatars.
- Do not write exaggerated testimonials such as "this changed everything".
- Do not show fake dashboards or invented data as if it were real.
- Do not show social proof before the explanation of the product.

## Pricing

- Do not hide prices. Show prices before the user signs up.
- Do not name tiers "Starter", "Pro" or "Growth". Name each tier by what the user gets.
- Do not use a monthly or yearly toggle with a "save 20%" label.

## Code

- Do not write 300 lines of code for a UI that needs 20. Use the existing building block (section 2).
- Do not add an element because it looks modern. Each element needs a task on the screen.

## Sources

The rules above are the points where these sources agree.

- Design systems: Atlassian (atlassian.design/foundations), IBM Carbon (carbondesignsystem.com), GitHub Primer (primer.style), Microsoft Fluent 2 (fluent2.microsoft.design), GOV.UK Design System (design-system.service.gov.uk), Apple Human Interface Guidelines, Shopify Polaris (shopify.dev), Stripe Apps design guidelines and "Designing accessible color systems" (stripe.com/blog/accessible-color-systems), Vercel Web Interface Guidelines (vercel.com/design/guidelines).
- Product teams: Linear, Figma and Notion in the interview series "Behind the Product" (2026), for tooltips, menus, list pickers, instant saving, selection, paste and model output. Videos of the same author on loading states, animation, text rendering, and scroll and tap (2026). The extraction with sources per rule: `Entwuerfe/designsystem/ux-regelwerk.md` in the Waypoint folder (29.11.2026).
- Practitioners: Emil Kowalski, "Skills for Designers and Engineers" (github.com/emilkowalski/skills, MIT), for motion, gestures and worst-case data.
- Research and standards: Nielsen Norman Group (10 usability heuristics; articles on visual hierarchy, data tables, error messages, empty states, response times, form design), WCAG 2.2 (w3.org/TR/WCAG22), web.dev on Cumulative Layout Shift.
- Books: Don Norman, "The Design of Everyday Things"; Steve Krug, "Don't Make Me Think"; Adam Wathan and Steve Schoger, "Refactoring UI"; Edward Tufte, "The Visual Display of Quantitative Information"; Stephen Few, "Information Dashboard Design"; Matthew Butterick, "Practical Typography"; Robert Bringhurst, "The Elements of Typographic Style".
