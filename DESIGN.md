---
name: Special Finds
description: Warm, feminine, refined boutique storefront for kd's hand-picked fashion and accessories.
colors:
  dusty-rose: "#b5847d"
  rose-blush: "#f8e4e1"
  deep-rose-band: "#a3675e"
  cocoa-rose: "#825b55"
  cocoa-rose-hover: "#704a45"
  on-rose: "#ffffff"
  signature-rose: "#9b5e56"
  blush-paper: "#f7ecea"
  petal-surface: "#fff9f8"
  shell-pink: "#f1dfdc"
  linen-slot: "#e6dcd8"
  slot-keyline: "rgb(48 44 42 / 16%)"
  warm-ink: "#302c2a"
  mauve-muted: "#6b5b58"
  soft-rose-border: "#dabfba"
  rose-control-border: "#a6766d"
  band-rule: "rgb(255 255 255 / 24%)"
  band-wash: "rgb(255 255 255 / 16%)"
  cocoa-scrim: "rgb(74 50 47 / 48%)"
  error-garnet: "#a13e45"
  error-garnet-hover: "#853239"
  error-garnet-soft: "#faecee"
  warning-brick: "#a84f3f"
  warning-brick-soft: "#faeee9"
  success-fern: "#2f6f4e"
  success-fern-soft: "#ebf5ef"
  new-arrival-red: "#b23848"
  new-arrival-red-soft: "#fae9ec"
  admin-canvas: "#f8f7f6"
  admin-panel: "#ffffff"
  admin-border: "#e7e2e0"
typography:
  signature-title:
    fontFamily: "Dancing Script, 'Brush Script MT', cursive"
    fontSize: "clamp(2rem, 5vw, 3.5rem)"
    fontWeight: 500
    lineHeight: 1.2
  signature-section:
    fontFamily: "Dancing Script, 'Brush Script MT', cursive"
    fontSize: "clamp(1.75rem, 1.4rem + 1.1vw, 2.25rem)"
    fontWeight: 500
    lineHeight: 1.2
  signature-line:
    fontFamily: "Dancing Script, 'Brush Script MT', cursive"
    fontSize: "clamp(1.75rem, 1.3rem + 1.75vw, 2.625rem)"
    fontWeight: 500
    lineHeight: 1.2
  display:
    fontFamily: "Cormorant Garamond, Georgia, 'Times New Roman', serif"
    fontSize: "clamp(1.875rem, 1.4rem + 1.6vw, 2.75rem)"
    fontWeight: 600
    lineHeight: 1.15
  headline:
    fontFamily: "Cormorant Garamond, Georgia, 'Times New Roman', serif"
    fontSize: "clamp(1.5rem, 1.3rem + 0.6vw, 1.875rem)"
    fontWeight: 600
    lineHeight: 1.15
  title:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.15
  body:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  button:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.2
  button-compact:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.2
  label:
    fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
    fontSize: "0.75rem"
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: "0.08em"
rounded:
  sm: "0.375rem"
  tile: "0.875rem"
  md: "0.75rem"
  lg: "1rem"
  pill: "999px"
spacing:
  2xs: "0.25rem"
  xs: "0.5rem"
  sm: "0.75rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2.5rem"
  2xl: "4rem"
components:
  button-primary:
    backgroundColor: "{colors.cocoa-rose}"
    textColor: "{colors.on-rose}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 1rem"
    height: "2.75rem"
  button-primary-hover:
    backgroundColor: "{colors.cocoa-rose-hover}"
    textColor: "{colors.on-rose}"
  button-primary-compact:
    backgroundColor: "{colors.cocoa-rose}"
    textColor: "{colors.on-rose}"
    typography: "{typography.button-compact}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 0.75rem"
    height: "2.75rem"
  button-primary-compact-active:
    backgroundColor: "{colors.cocoa-rose-hover}"
    textColor: "{colors.on-rose}"
  button-secondary:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 1rem"
    height: "2.75rem"
  button-secondary-hover:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.warm-ink}"
  button-shop-now:
    backgroundColor: "{colors.cocoa-rose}"
    textColor: "{colors.on-rose}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: "0.625rem 1rem"
    height: "2.75rem"
  button-danger:
    backgroundColor: "{colors.error-garnet}"
    textColor: "{colors.on-rose}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 1rem"
    height: "2.75rem"
  button-danger-hover:
    backgroundColor: "{colors.error-garnet-hover}"
    textColor: "{colors.on-rose}"
  icon-button-band:
    backgroundColor: "transparent"
    textColor: "{colors.on-rose}"
    rounded: "{rounded.pill}"
    size: "2.75rem"
  icon-button-band-hover:
    backgroundColor: "{colors.band-wash}"
    textColor: "{colors.on-rose}"
  cart-count:
    backgroundColor: "{colors.on-rose}"
    textColor: "{colors.cocoa-rose}"
    rounded: "{rounded.pill}"
    height: "1.15rem"
  search-field:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.pill}"
    padding: "0 3rem 0 1.5rem"
    height: "2.75rem"
  rail-arrow:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.pill}"
    size: "2.75rem"
  rail-arrow-hover:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.warm-ink}"
  recommendation-add:
    backgroundColor: "{colors.cocoa-rose}"
    textColor: "{colors.on-rose}"
    rounded: "{rounded.pill}"
    size: "2.75rem"
  recommendation-add-active:
    backgroundColor: "{colors.cocoa-rose-hover}"
    textColor: "{colors.on-rose}"
  trash-action:
    backgroundColor: "transparent"
    textColor: "{colors.mauve-muted}"
    rounded: "{rounded.pill}"
    size: "2.75rem"
  trash-action-hover:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.cocoa-rose}"
  quantity-stepper:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.sm}"
    height: "2.75rem"
  option-chip:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    typography: "{typography.small}"
    rounded: "{rounded.sm}"
    padding: "0 0.75rem"
    height: "2.75rem"
  option-chip-selected:
    backgroundColor: "{colors.cocoa-rose}"
    textColor: "{colors.on-rose}"
  option-chip-unavailable-selected:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.cocoa-rose}"
  filter-option:
    textColor: "{colors.warm-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0 0.75rem"
    height: "2.75rem"
  filter-option-selected:
    textColor: "{colors.cocoa-rose}"
  input:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 0.75rem"
    height: "2.75rem"
  input-disabled:
    backgroundColor: "{colors.shell-pink}"
    textColor: "{colors.mauve-muted}"
  textarea:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "0.625rem 0.75rem"
    height: "6rem"
  badge-neutral:
    backgroundColor: "{colors.shell-pink}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  badge-brand:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.cocoa-rose}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  badge-new-arrival:
    backgroundColor: "{colors.new-arrival-red-soft}"
    textColor: "{colors.new-arrival-red}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  badge-success:
    backgroundColor: "{colors.success-fern-soft}"
    textColor: "{colors.success-fern}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  badge-warning:
    backgroundColor: "{colors.warning-brick-soft}"
    textColor: "{colors.warning-brick}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  badge-error:
    backgroundColor: "{colors.error-garnet-soft}"
    textColor: "{colors.error-garnet}"
    rounded: "{rounded.pill}"
    padding: "0.2rem 0.625rem"
  tile-surface:
    backgroundColor: "{colors.petal-surface}"
    rounded: "{rounded.tile}"
  media-slot:
    backgroundColor: "{colors.linen-slot}"
    rounded: "{rounded.sm}"
  surface-card:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.md}"
    padding: "2.5rem"
  order-panel:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.md}"
    padding: "1.5rem"
  category-panel:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.md}"
    padding: "0.75rem"
  drawer-panel:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.lg}"
    width: "min(86vw, 22rem)"
  drawer-panel-cart:
    backgroundColor: "{colors.petal-surface}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.lg}"
    width: "24rem"
  storefront-band:
    backgroundColor: "{colors.deep-rose-band}"
    textColor: "{colors.on-rose}"
  announcement-bar:
    backgroundColor: "{colors.warm-ink}"
    textColor: "{colors.on-rose}"
    padding: "0.5rem 0"
  success-check:
    backgroundColor: "{colors.success-fern-soft}"
    textColor: "{colors.success-fern}"
    rounded: "{rounded.pill}"
    size: "4rem"
  admin-nav-active:
    backgroundColor: "{colors.rose-blush}"
    textColor: "{colors.cocoa-rose}"
    rounded: "{rounded.sm}"
    height: "2.75rem"
---

# Design System: Special Finds

## Overview

**Creative North Star: "The Curator's Rose Room"**

Special Finds feels like a warm, private fitting room that kd has set up for one shopper at a time. The room is lined in blush: the page and its surfaces are soft pink papers, never stark white. The shop sits between two Deep Rose Bands, the sticky header and the footer, both carrying the white "Special Finds *by kd*" wordmark; while a store promotion runs, a slim Warm Ink announcement line rests above the header. The mood is warm, feminine and refined, elegant without being girly or loud, and kd's taste always matters more than promotion.

Three hands set the type. kd's own hand, a monoline Dancing Script matched to the logo's lettered "by kd" and sometimes closing on kd's signature artwork, titles the pages and the Home sections. Cormorant Garamond names the merchandise: product titles and category cards. Inter does all the work: navigation, prices, forms, totals, order details. Controls are refined and restrained, with soft corners, quiet outlines and a single Cocoa Rose fill for each decision. The layout is flat. Tone and soft rose hairlines separate surfaces, hover never lifts anything, and shadows appear only on layers that float over the page.

The storefront is phone-first, because most shoppers arrive from Instagram on a phone. Search and Shop Now sit in the mobile header, rails swipe natively with the next card peeking in, and drawers keep a strip of the page in view. The order pages (checkout, confirmation, Track Order) turn quieter and more transactional, with Petal panels, Inter titles and hairline rows, and allow exactly one moment of celebration: a green check when an order is placed. The admin area is a deliberately quieter room in the same house, a barely-warm neutral canvas where rose appears only in the active navigation state and the counters. Its shell exists; its modules are not built yet.

**Key Characteristics:**
- Blush Paper page and Petal surfaces; pure white appears only as text and icons on rose or ink.
- Deep Rose Bands top and bottom, white content only, plus a Warm Ink announcement line while a promotion runs.
- kd's script (Dancing Script and the KD artwork) for page and section titles, Cormorant Garamond for product and category names, Inter for everything functional.
- Flat surfaces separated by tone and soft rose hairlines; warm shadows only on floating layers; hover reveals a flat surface, never a lift.
- Cocoa Rose is the one action color; Success Fern green appears only once an order is placed.
- Phone-first: no sideways page scroll down to 320px, 2.75rem controls, swipeable rails, side drawers.
- WCAG AA as the floor (4.5:1 text, 3:1 control borders), with the contrast reasoning written into the tokens.

## Colors

The palette is a single warm rose family running from pale blush to cocoa, on warm pink neutrals; status colors are muted to match.

### Primary
- **Dusty Rose** (`dusty-rose`; `--color-brand`, `--color-primary`): the brand hue, used for decoration and indicators only. It draws the hover border on secondary buttons, option chips and rail arrows, the hover border on fields, the toast accent stripe, and the soft glow around a focused input (`--focus-ring`). It reaches only 3.20:1 against white, so it never carries text and never fills a control that holds text.
- **Rose Blush** (`rose-blush`; `--color-brand-soft`): the tint for hover and selected states. It fills secondary-button, option-chip, rail-arrow, brand-cell and category-row hovers, the trash and search-button hover washes, the active row in the mobile menu, a selected-but-unavailable option chip, and the brand badge that shows order status. It is also the text-selection color.
- **Deep Rose Band** (`deep-rose-band`; `--color-brand-band`): the header and footer bands. It is Dusty Rose darkened just enough to hold normal-size white text at 4.5:1.
- **Cocoa Rose** (`cocoa-rose`; `--color-primary-control`, `--color-primary-dark`, `--focus-color`): the working brand color. It fills every primary action (Add to Cart, Checkout, Place Order, Copy tracking ID, Shop Now, Track Order), the round recommendation plus, a selected option chip and the selected-filter bar. It colors link text, hover text on cards and rows, selected filter text, the cart count and the focus outline. **Cocoa Rose Hover** (`cocoa-rose-hover`; `--color-primary-control-hover`) is the hovered and pressed fill and the link hover color.
- **On Rose** (`on-rose`; `--color-on-primary`, `--color-on-brand`): pure white for everything placed on the band, on Cocoa Rose, or on the Warm Ink announcement line.
- **Signature Rose** (`signature-rose`; `--color-signature`): kd's ink. It matches the KD signature artwork as it renders over Blush Paper, so script text and artwork read as one stroke. It is used only for the signature headings, always at 24px or larger (4.4:1 on the page, which passes as large text).

### Neutral
- **Blush Paper** (`blush-paper`; `--color-background`): the page background.
- **Petal Surface** (`petal-surface`; `--color-surface`): inputs, the header search pill, secondary buttons, option chips, the quantity stepper, rail arrows, brand cells, the tile hover surface, order panels, the category dropdown, drawers and dialogs.
- **Shell Pink** (`shell-pink`; `--color-surface-subtle`): recessed and disabled fills: disabled inputs, the toggle track, skeletons, the neutral badge, and the hover behind dialog close and category caret buttons.
- **Linen Slot** (`linen-slot`; `--color-media-placeholder`): the warm neutral behind every product, category and order thumbnail until its photo paints. It is deliberately not a rose, so an empty slot never reads as brand color. **Slot Keyline** (`slot-keyline`; `--color-media-placeholder-line`) is the inset outline drawn only inside an empty image slot: the mat waiting for its photo.
- **Warm Ink** (`warm-ink`; `--color-text`): body text, and the background of the announcement line (white on it is about 13:1).
- **Mauve Muted** (`mauve-muted`; `--color-muted`): secondary text, including brands, options, helper text, counts, breadcrumbs, totals labels, the order-reference label and the trash icon at rest.
- **Soft Rose Border** (`soft-rose-border`; `--color-border`): hairlines between surfaces: panel and card borders, dividers between cart and order lines, the Shop toolbar and sidebar rules, the tile surface edge, the brand wall grid and rail scrollbars. Decorative only.
- **Rose Control Border** (`rose-control-border`; `--color-border-strong`): the outline of anything you can click or type in (inputs, secondary buttons, option chips, the stepper frame, rail arrows), the dashed border of space waiting to be filled (empty states, the brand logo slot), and breadcrumb separators. Meets 3:1 against every storefront surface.
- **Band Rule** (`band-rule`; `--color-brand-rule`) and **Band Wash** (`band-wash`; `--color-brand-hover`): translucent white used only on the band. The rule is the hairline between the header bar and the nav row and above the footer's copyright line. The wash sits behind the cart and menu icon buttons on hover.
- **Cocoa Scrim** (`cocoa-scrim`; `--color-scrim`): the backdrop behind drawers and dialogs.
- **Admin Canvas / Admin Panel / Admin Border** (`admin-canvas`, `admin-panel`, `admin-border`): the admin area's own near-neutral canvas, white panels and hairlines, scoped to the admin shell (`--admin-*`).

### Status
- **Error Garnet** (`error-garnet`; `--color-error`): field error borders and messages, the legend of an option group the shopper skipped, the product page's option message, and the Track Order not-found line. **Error Garnet Soft** backs the error badge, which nothing on the storefront uses yet. **Error Garnet Hover** (`error-garnet-hover`) darkens the danger button on hover; it is written as a literal in the button styles, with no custom property.
- **Warning Brick** (`warning-brick`; `--color-warning`): the "Only a few left" line on product cards and the product page. Its soft tint backs the warning badge (no storefront use yet).
- **Success Fern** (`success-fern`, `success-fern-soft`; `--color-success`, `--color-success-soft`): only the placed-order state, meaning the confirmation check (green stroke over a soft green disc) and the "Order placed successfully" line. Success badges and toasts exist as classes but nothing on the storefront renders them.
- **New Arrival Red** (`new-arrival-red`, `new-arrival-red-soft`): the "New arrival" badge on product cards and beside the product page title, and nothing else.
- **Disabled is not a color.** A disabled button drops to 55% opacity; a sold-out option chip to 45%; a quantity button at its limit to 45% in Mauve Muted; a rail arrow at the end of its track to 40%. A disabled input takes a Shell Pink fill with Mauve Muted text.

### Named Rules
**The Band Rule.** Anything on the Deep Rose Band or the Warm Ink announcement line is pure white (`on-rose`). Hierarchy there comes from size and weight, never from dimmed or tinted white, and focus outlines on the band turn white.

**The Dusty Rose Is Decoration Rule.** Dusty Rose never carries text or fills a control that holds text. A rose that has to be read is Cocoa Rose, or Deep Rose Band on the band.

**The Two Borders Rule.** Soft Rose Border separates surfaces. Rose Control Border outlines anything you can click or type in, and dashes around space waiting to be filled. Don't swap them.

**The Earned Green Rule.** Success Fern appears only after an order has been placed. It never decorates, never marks stock as available and never tints a button.

**The Large Signature Rule.** Signature Rose is kd's ink: script headings at 24px and up, nothing smaller, never running text or controls.

## Typography

**Signature Font:** Dancing Script 500 (with Brush Script MT, cursive), `--font-signature-line`
**Display Font:** Cormorant Garamond 600 (with Georgia, Times New Roman, serif), `--font-heading`
**Body Font:** Inter (with -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif), `--font-ui`

**Character:** kd's monoline pen script, matched to the hand-lettered "by kd" in the logo, says that a person chose every piece. The high-contrast Garamond names the merchandise with editorial poise. Inter keeps every task (browsing, choosing, paying, tracking) plain and legible.

### Hierarchy
- **Signature Title** (Dancing Script 500, `clamp(2rem, 5vw, 3.5rem)`, 1.2, Signature Rose): the page titles Checkout, Track Order and "Thank you, {first name}".
- **Signature Section** (Dancing Script 500, `clamp(1.75rem, 1.4rem + 1.1vw, 2.25rem)`, 1.2, balanced wrapping): the four Home section titles, "New arrivals", "KD Recommendations", "Shop by category" and "Shop by brand", all at one size so they read as one system. "KD Recommendations" is written as kd's signature artwork followed by "Recommendations".
- **Signature Line** (Dancing Script 500, `clamp(1.75rem, 1.3rem + 1.75vw, 2.625rem)`, 1.2): the Shop masthead, "All handpicked by" followed by the KD artwork. The cart drawer's "KD would recommend" uses the same signature heading at 1.5rem, the 24px floor.
- **Display** (Cormorant Garamond 600, `clamp(1.875rem, 1.4rem + 1.6vw, 2.75rem)`, 1.15): the product title on the product page. It wraps "pretty" (not balanced, so its first line stays long beside the badge) and breaks very long words instead of overflowing.
- **Headline** (Cormorant Garamond 600, `clamp(1.5rem, 1.3rem + 0.6vw, 1.875rem)`, 1.15): category card names on Home. Headings without a type class fall back to Cormorant Garamond (h1 at `clamp(2rem, 5vw, 3.5rem)`, h2 at 1.5rem): "Page not found", "Product not found", and, as shipped, the "Tracking ID" label and order reference in the order panel.
- **Title** (Inter 600, 1.125rem, 1.15): functional headings such as "Your details", "Order summary", "Payment method", "Items" and the Shop sidebar's "Filters". Drawer and dialog titles ("Menu", "Your cart", "Filters") and empty-state headings are Inter 600 at the h2 size (1.5rem).
- **Body** (Inter 400, 1rem, 1.5): running text, inputs and the header search (16px, so phones never zoom on focus), totals and order facts. Product names on cards are Inter 500 at 1.35 line height; prices are Inter 600 with tabular figures (1.5rem on the product page). Readable pages cap at 42rem (`--text-width`); the product description caps at 65ch with a relaxed 1.65 line height.
- **Small** (Inter 400, 0.875rem, 1.5): brands, options, helper and error text, counts, breadcrumbs, the sort control and order meta. Field labels and option legends use it at 600.
- **Button** (Inter 600, 1rem, 1.2) and **Button Compact** (Inter 600, 0.875rem, 1.2): the two button text sizes.
- **Label** (Inter 700, 0.75rem, 1.5, 0.08em tracking, uppercase): the 404 eyebrow; footer column headings use it at 0.875rem. Badges are Inter 600 at 0.75rem and are not uppercase.

### SignatureHeading and the KD artwork
`SignatureHeading` (`src/components/storefront/SignatureHeading.jsx`) is the one way to write in kd's hand. It renders any heading level in Dancing Script and Signature Rose with no box, and takes its size from where it is used: the page-title modifier (`.signature-heading--page`), the Home section-header rule, or the cart recommendations title. With its `kd` option it opens with kd's signature artwork (`src/assets/kd-signature.png`, alt "KD"), sized in em (1.2em tall, set on the baseline at −0.22em) so it scales with the text, and the heading still reads "KD Recommendations" or "KD would recommend" to a screen reader. The Shop masthead places the same artwork after "All handpicked by". The artwork is extracted from the logo and is never redrawn, recolored or used as decoration.

Parisienne (`--font-signature`, `.brand-signature`) is still defined and loaded, but nothing on the storefront renders it. The "by kd" signature lives in the logo artwork and the KD artwork.

### Named Rules
**The Three Hands Rule.** Script is kd's voice (page and section titles), the serif names the merchandise (product and category names), and Inter does the work. A heading that labels a task (form sections, summaries, filters, drawers, dialogs, empty states) is Inter, never script.

**The Serif Is Storefront Rule.** Cormorant Garamond never heads anything in the admin area: admin headings are Inter, and the serif appears there only in the brand name.

## Layout

**Container and rhythm.** Pages sit in a centered container of `min(100% - 2rem, 72rem)` (`.container`), which tightens to 0.625rem side gutters below 30rem. The main area has 2.5rem of vertical padding. The spacing scale runs 0.25 / 0.5 / 0.75 / 1 / 1.5 / 2.5 / 4rem; use its steps and don't invent values between them. Home sections sit 2.5rem apart on phones and 4rem apart from 48rem. Shop and the product page use 1.5rem between blocks (Shop 2.5rem from 48rem). The order pages use 1.5rem between blocks, and checkout keeps 2.5rem between the form and the order column (1.5rem on phones).

**Breakpoints.** 30rem (480px) for phone gutters, panel padding and stacked actions; 40rem (640px) where checkout field pairs go two-up; 48rem (768px) where the header collapses, rails show three cards, the product page goes side by side and the cart drawer widens; 64rem (1024px) for the Shop filter rail and three-column grid, four-card rails, the centered product composition and two-column checkout. Every storefront page is reviewed at 1440, 1280, 1024, 768, 375 and 320.

**Header.** The header is sticky: the bar plus the nav row on desktop (about 129px), the bar plus the search row on phones (about 124px). In-page anchors clear it with `--sf-sticky-header` (8.125rem). The announcement line above it scrolls away. New pages open at the top; Back and Forward keep the browser's own scroll restoration.

**Page structures.**
- **Shop:** two product columns below 64rem; from 64rem a 13rem filter rail beside three columns. Rows are 2.5rem apart and columns 1rem (1.5rem at desktop), so the grid reads 3 / 2 / 2 across desktop, tablet and phone.
- **Home rails:** about 1.4 cards visible on phones, 3 from 48rem, 4 from 64rem. The category rail uses fixed-width cards. The brand wall runs 2 / 3 / 6 columns.
- **Product page:** stacked on phones; two equal columns from 48rem; from 64rem one centered composition of up to 58.5rem, a 24.5rem photo beside the details with a 4rem gap.
- **Checkout:** one column (details, then the order column); from 64rem a fluid details column beside a 24rem order column, 4rem apart.
- **Confirmation and Track Order result:** one centered column of up to 40rem. The Track Order lookup is a centered panel of up to 30rem.

**Overflow and containment.** The page itself never scrolls sideways. Grid tracks are `minmax(0, 1fr)`, and flex or grid children that hold text (the search row, product names, cart and order line bodies, breadcrumbs, order panels, fieldsets) carry `min-width: 0`, so long content wraps (`overflow-wrap: anywhere`) instead of widening a column. Carousels scroll inside their own track (`overscroll-behavior-x: contain`). Each track's scrollport extends 0.5rem past the cards and pads it back, so hover surfaces and focus rings fit without clipping or moving the cards. Drawers wait off-canvas through a transform in the top layer, so they never widen the page, and the scrollbar gutter is permanently reserved (`scrollbar-gutter: stable`), so the scroll lock behind an open drawer never shifts the layout.

**Touch targets.** Every control is at least 2.75rem (`--control-height`): buttons, inputs, selects, the stepper, option chips, filter rows, icon buttons, drawer rows, rail arrows, the trash and plus actions. Dense text links are the exception and stay at least 24px apart: category-tree rows are 2.5rem with 2rem expand carets, breadcrumb links are 1.75rem, and the product-page brand link and footer links sit at text height.

**Responsive type.** Display, signature and product-title sizes and the logo (about 36px tall on phones to 52px on desktop) scale with `clamp()`. Body text and inputs stay at 1rem.

**Admin.** The admin shell is mobile-first: a single column with a sticky top bar and a drawer menu, becoming a 16rem sidebar beside a fluid content column from 64rem, with no maximum width. Its modules are not built yet.

### Named Rules
**The Contained Scroll Rule.** Nothing scrolls the page sideways at any width down to 320px. Anything wider than the viewport scrolls inside its own track.

## Elevation & Depth

Surfaces are flat at rest. Depth comes from tone (Blush Paper, Petal Surface, Shell Pink) and Soft Rose hairlines. Shadows are warm and cocoa-tinted, never gray, and appear only on layers that float above the page. Hover never adds a shadow: a hovered card reveals a flat Petal surface with a hairline instead. A selected gallery thumbnail is marked with an inset Cocoa ring, and focused inputs show a glow ring; both are state rings, not elevation.

### Shadow Vocabulary
- **Raised** (`box-shadow: 0 0.75rem 2rem rgb(74 50 47 / 10%)`, `--shadow-raised`): the category dropdown, the sort select's open list, the skip link and toasts.
- **Overlay** (`box-shadow: 0 1.5rem 4rem rgb(74 50 47 / 20%)`, `--shadow-overlay`): drawers and dialogs, always over the Cocoa Scrim.

### Named Rules
**The Float-Only Rule.** Only layers that float get a shadow. Cards, tiles, panels and sections stay flat, including on hover and selection, and are separated by tone and border.

## Shapes

Corners are gently rounded and consistent. Controls, image slots and rows use the small radius (0.375rem): buttons, inputs, selects, option chips, filter and menu rows, category links, the stepper, product and order thumbnails. The tile hover surface rounds at 0.875rem, the small radius plus its 0.5rem bleed, so it stays concentric with the photo inside it. Cards, order panels, the category dropdown and empty states use the medium radius (0.75rem). Dialogs use the large radius (1rem), and drawers round only their inner edge at 1rem, on phones too. Full pills carry badges, the cart count, the header search, the phone header's Shop Now, the nav underline and the toggle. Circles carry every icon-only action: the band's cart and menu buttons, the trash, the recommendation plus, rail arrows, the dialog close and the category caret.

Images keep fixed proportions so nothing shifts as they load: products 4:5 (cards, the product photo, gallery and order thumbnails), category cards 4:3, brand cells 3:2 with a 5:2 logo slot inside.

Borders are always 1px. The heavier strokes are state marks: the 0.1875rem focus outline, the 0.1875rem Cocoa bar on a selected filter, the 0.125rem nav underline, the 0.25rem status stripe on toasts and the 0.1875rem active bar in admin navigation. Dashed borders mean "not filled in yet": the empty-state frame, the brand logo slot, and an option value unavailable with the current choices.

## Components

### Buttons
Refined and restrained: one solid Cocoa Rose fill per decision, quiet outlines for the rest (`Button`, `.button`).
- **Shape:** gently rounded (0.375rem), at least 2.75rem tall, Inter 600, 0.625rem × 1rem padding, 0.5rem gap between icon and label.
- **Primary** (`.button--primary`): Cocoa Rose fill with white text. Used for the product page's Add to Cart, Checkout, Place Order, Track Order (lookup), Shop Now in empty states, Continue Shopping and Copy tracking ID.
- **Secondary** (`.button--secondary`): Petal Surface, Rose Control Border, Warm Ink text. Used for Back, View All, Filters, Clear filters, Add more items, Track Order on the confirmation and Track another order.
- **Compact** (`.button--compact`): the same 2.75rem height with 0.875rem text and 0.75rem side padding, for actions inside cards, rows and panels: the product card's Add to Cart and Copy tracking ID. When pressed it sinks to 97% (transform only, so nothing around it moves) and a primary fill darkens, on touch as well as with a mouse; the browser's tap flash is removed. Back, View All and the sidebar's Clear filters use the same compact sizing as secondary buttons.
- **Shop Now (phone header):** a primary pill beside the search; it never wraps.
- **Danger** (`.button--danger`): Error Garnet with white text, darkening to Error Garnet Hover, reserved for destructive confirmations. No storefront use.
- **Hover** (only on devices that hover): a primary button darkens to Cocoa Rose Hover; a secondary button takes a Rose Blush fill and a Dusty Rose border. Color changes take 150ms ease. A router link styled as a button keeps its own text color on hover.
- **Focus:** a 0.1875rem Cocoa Rose outline offset by 0.1875rem; white on the band.
- **Disabled:** 55% opacity with a not-allowed cursor: the product page's Add to Cart for a sold-out combination, and the Filters drawer's Clear filters when nothing is filtered.
- **Reduced motion:** no press scale; color changes are effectively instant.

**The Card Add Is a Doorway Rule.** A product card's Add to Cart is a compact primary link to the product page (`/product/{slug}`), named "Add to Cart, {product name}". Options are chosen there, and the product page's Add to Cart is the only control that puts a configured product in the cart.

### Icon and Round Actions
- **Band icon buttons:** 2.75rem circles with a white glyph and a Band Wash hover (`.sf-icon-button`). The cart button's name carries the count ("Cart, 3 items"), shown on a white pill with Cocoa Rose text in 0.75rem bold. The menu button ("Open menu") appears only below 48rem.
- **Search submit:** a 2.75rem round button inside the search pill, with a Cocoa Rose glyph, a Rose Blush hover and an inset Cocoa focus ring.
- **Trash:** a 2.75rem circle with a Mauve Muted trash icon at rest, a Rose Blush wash and Cocoa Rose icon on hover, never destructive red. It overhangs the name row through negative margins, so the row never grows. Its name says what it removes: "Remove Strappy Heels, Rose, 38".
- **Recommendation plus:** a filled 2.75rem Cocoa Rose circle with a white plus, linking to the product page and named "Choose options for {product name}". It darkens and sinks to 97% when pressed (no scale under reduced motion).
- **Rail arrows:** 2.75rem Petal circles with a Rose Control Border, a Rose Blush fill and Dusty Rose border on hover, and 40% opacity at either end of the track.
- **Close (×):** a 2.75rem circle in drawer and dialog headers with a Shell Pink hover. It takes focus when a drawer opens.
- **Category caret:** a 2rem Mauve Muted circle that expands a category's children and turns 180° while open.

### Chips (Badges)
- **Style:** a pill in Inter 600 at 0.75rem with 0.2rem × 0.625rem padding: a soft tint with its matching deep text (`Badge`).
- **In use:** **New arrival** (New Arrival Red on its soft tint) sits over the top-left of a product card's photo (0.75rem in, letting clicks pass through to the card) and beside the first line of the product page title. **Order status** (brand tone, Rose Blush and Cocoa Rose) reads "Order received" among an order's facts.
- **Reserved:** the neutral, success, warning and error tones exist for later and have no storefront use.

### Option Chips
The product page's option groups (`VariantOptions`), drawn as text chips over native radio buttons.
- **Group:** a fieldset whose legend names the group and repeats the choice ("Color: Rose") in Small 600 with the chosen value in Mauve Muted regular.
- **Chip:** at least 2.75rem square, a Petal Surface with a Rose Control Border, 0.375rem corners, Small 500 text, 0.5rem apart. Hover gives a Rose Blush fill and Dusty Rose border.
- **Selected:** a Cocoa Rose fill with white semibold text.
- **Unavailable with the current choices:** a dashed border, Mauve Muted struck-through text, still selectable so the shopper can switch. If it is selected anyway, it shows a Rose Blush fill with Cocoa Rose text, and Add to Cart is disabled.
- **Sold out:** struck through at 45% opacity, disabled and never selectable.
- **Focus:** the 0.1875rem outline is drawn on the chip.
- **State in words:** every state is also spoken, as ", sold out" or ", unavailable with your other choices".
- **Missing choice:** a group left empty when Add to Cart is pressed turns its legend Error Garnet with "(required)". A message ("Choose a color and size.") appears in Error Garnet, and focus moves to the first unanswered group.

### Quantity Stepper
`QuantityStepper`: one framed control, − then the value then +, used on the product page, in cart lines and in the checkout order column.
- A Petal Surface with an inset 1px Rose Control Border frame (an outline, so the 2.75rem buttons keep their full size), 0.375rem corners.
- The value is Inter 600 with tabular figures, at least 2rem wide, and announced politely when it changes.
- Buttons take a Rose Blush wash on hover.
- At the minimum (1) or the maximum (the variant's remaining stock) a button becomes aria-disabled: Mauve Muted at 45% with a not-allowed cursor. Keyboard focus stays on it.
- The group and both buttons are named for what they change ("Increase quantity, Strappy Heels, Rose, 38").

### Cards / Containers
- **Corner style:** 0.75rem for cards and panels; 0.875rem for the tile hover surface.
- **Background:** Petal Surface on Blush Paper.
- **Shadow strategy:** none (see the Float-Only Rule).
- **Border:** 1px Soft Rose Border.
- **Surface card** (`.surface`): 2.5rem padding (1.5rem below 30rem). Used by the 404 page.
- **Order panel** (`.order-panel`): 1.5rem padding (1rem below 30rem). It is the one panel the order pages use: the checkout order column, the Track Order lookup, and the tracking and items panels on the confirmation and the Track Order result.
- **Empty state** (`EmptyState`): a dashed Rose Control Border frame, 2.5rem padding, at most 32rem wide, with an Inter heading, a Mauve Muted line and one action. Used for an empty checkout ("Your cart is empty") and an empty Shop result ("No products found").
- **Tile surface** (`.tile-surface`): product cards and Home category cards are open at rest, with their photo and type straight on the page. Hover (on devices that hover) or keyboard focus fades in a Petal card with a Soft Rose hairline that bleeds 0.5rem past the content (150ms opacity, paint only, nothing moves, no shadow). On keyboard focus the 0.1875rem Cocoa outline is drawn inset on that surface's edge. On hover the name turns Cocoa Rose.

### Product Card
`ProductCard`: one clickable object, flat at rest.
- **Layout:** the photo slot, then the details, then Add to Cart, in rows that let the details absorb spare height, so Add to Cart lines up along a rail or grid row. Parts sit 0.75rem apart.
- **Photo:** 4:5 on Linen Slot with 0.375rem corners, covering the slot. An empty slot shows the inset Slot Keyline.
- **Details:** the brand (Small, Mauve Muted) sits above the name (Inter 500, 1rem). The price is Inter 600 in tabular figures. On sale it shows the sale price first, then the struck original in Small Mauve Muted, each named for screen readers. "From" prefixes a price range.
- **Width response:** from 12.5rem of card width (a container query), the name and price share one row; narrower cards (two-up on phones) put the price under the name.
- **Stock:** "Only a few left" in Warning Brick, Small 600, when stock is low.
- **Badge:** New arrival over the photo.
- **One target:** the name's link stretches over the whole card, including its hover surface. Add to Cart is a second, explicit doorway raised above it (see the Card Add Is a Doorway Rule).

### Category Cards and Brand Wall
- **Category cards (Home):** a 4:3 photo (decorative, so its alt is empty) above the category name in Cormorant Headline, revealing the tile surface on hover or focus. Each links to the Shop filtered to that category. Cards keep fixed widths that never stretch (`min(72%, 16rem)` on phones, 17.5rem from 48rem, 21rem from 64rem), so two categories stay two compact cards with open paper after them.
- **Brand wall (Home):** a hairline grid of 2, 3 (from 48rem) or 6 (from 64rem) columns. Borders sit on the cells, so a short last row leaves open paper. Each cell is a 3:2 Petal tile holding a logo up to 3rem tall; without artwork, the brand name sits in a dashed 5:2 logo slot (Rose Control Border, Small 600, Mauve Muted). Hover gives a Rose Blush fill and Cocoa Rose text. Focus draws the ring inset so neighbouring cells can't cover it. Each links to the Shop filtered to that brand.

### Carousels (Horizontal Rails)
- **New arrivals:** every new arrival in catalogue order, with View All (to the Shop) beside the title.
- **KD Recommendations:** every in-stock product kd marked, in kd's order.
- **Shop by category:** the category cards, in one horizontal track.
- **Native scrolling:** rails use the browser's own horizontal scrolling, so swipe and momentum feel native. Product rails show about 1.4 cards on phones (the next card peeks in), 3 from 48rem and 4 from 64rem, as exact fractions of the row, 1rem apart (1.5rem from 64rem). They snap gently (proximity). The category rail snaps to each card.
- **Arrows:** a previous/next pair appears only when a track can actually scroll: from 48rem for product rails and from 64rem for the category rail. On phones, swiping is the way in. Arrows page by exactly one visible width, so four cards move as four cards, scrolling smoothly unless reduced motion is on.
- **Keyboard:** a scrollable product track is focusable for arrow-key scrolling (an inset focus ring) and is named "{title}, scrollable". Arrows are named for their rail ("Next new arrivals").
- **No autoplay:** nothing auto-advances, loops or moves on its own.
- **Containment:** see the Contained Scroll Rule. A thin Soft Rose scrollbar sits under each track.

### Inputs / Fields
`Input`, `Textarea` and `Select` (`src/components/common/FormControls.jsx`) share one field pattern.
- **Field:** the label sits above (Inter 600, 0.875rem), then the control, then one message line (a helper, replaced by the error when there is one), 0.5rem apart. The message sits outside the label and is linked to the control through aria-describedby, so it is announced once.
- **Control:** a Petal Surface with a 1px Rose Control Border, 0.375rem corners, at least 2.75rem tall, 0.625rem × 0.75rem padding, Inter 1rem.
- **Required:** native required, plus a " *" after the label that screen readers skip. Optional fields add "(optional)" in Mauve Muted regular, and a form with optional fields says "All fields are required unless marked optional."
- **Helper text:** Small, Mauve Muted. **Error:** an Error Garnet border and an Error Garnet message in place of the helper; the control is aria-invalid.
- **Hover:** the border shifts to Dusty Rose. **Focus:** a Cocoa Rose border plus a soft Dusty Rose glow (`--focus-ring`, 0.2rem at 42%) instead of an outline.
- **Disabled:** a Shell Pink fill, Mauve Muted text, not-allowed.
- **Auto-growing textarea:** Delivery notes has no resize handle. It grows with its text, re-fitting to its content on every change and shrinking back to its 6rem minimum when text is deleted. At 20rem it stops growing and scrolls inside, so extreme notes never push the page. Nothing animates, and Tab moves on as usual.
- **Select** (the Shop's sort): the same control with a drawn Cocoa Rose chevron. Where the browser supports a customizable select (Chromium 135 and later), the open list is a Petal panel with the Raised shadow and rose hover, focus and checked states; elsewhere the platform draws its own list.
- **Checkbox and toggle:** exist (a Cocoa Rose accent; a pill track that fills Cocoa Rose with a white thumb), with no storefront use yet.

**Validation behaviour.** Forms opt out of browser bubbles. Nothing is flagged until the first submit; from then on every edit re-checks live and an error clears as soon as its field is fixed. On a failed submit, focus moves to the first invalid field in form order.

**Lebanese checkout conventions.**
- **Phone:** a tel field with the helper "A Lebanese number, like 03 123 456." It accepts local and international writing (03 123 456, 70-123-456, (01) 123 456, +961 3 123 456, 00961 71 123 456), stores it in one +961 form, and answers anything else with "Enter a Lebanese number, like 03 123 456 or +961 70 123 456." Track Order uses the same rule and message.
- **Address:** Area / City (required); Delivery address, with the helper "Street and building name, or a nearby landmark."; Building, floor, apartment (optional); Delivery notes (optional, up to 500 characters).
- **Autocomplete:** every field carries the matching token: name, tel, email, address-level2, street-address, address-line2.

### Navigation
- **Announcement line:** Warm Ink with white Inter 500 at 0.75rem, centered, "Free delivery for the first month". It shows only while the store's free-delivery promotion runs and is not sticky.
- **Desktop header (48rem and up):** on the Deep Rose Band, the logo at left, the search pill in the free space (centered, at most 40rem), and the cart button at right. A nav row sits under a Band Rule hairline: Home, Shop, Categories, Track Order and "DM Us Now" with the Instagram glyph (it opens a new tab and says so), left-aligned in Inter 500 white, 1.5rem apart. Hover, the active page and an open dropdown show a 0.125rem white underline that grows from the center; the text color never changes.
- **Header search:** a Petal pill with a visually hidden label and the placeholder "Search products". It submits from every page as a fresh catalogue search (`/shop?q=…`, or `/shop` when empty) that never combines with the current category, brand or sort. On the Shop it shows the search that is loaded.
- **Categories dropdown:** a Petal panel with the Raised shadow and 0.75rem corners, centered under its trigger, 15 to 20rem wide. It holds the nested category tree: each name links to that category, a caret expands its children, and child levels indent behind a Soft Rose hairline. It closes on an outside click, on navigation, and on Escape (which returns focus to the trigger).
- **Phone header (below 48rem):** row one holds the logo, cart and menu buttons; row two holds the full-width search with Shop Now beside it. The nav row moves into the Menu drawer.
- **Menu drawer:** full-width rows inside the drawer, 2.75rem tall: Home, Shop, Categories (expanding the same tree inline), Track Order and DM Us Now. The current page's row has a Rose Blush fill and Cocoa Rose text.
- **Footer:** the Deep Rose Band with the logo and the line "A curated boutique selection.", then Shop, Contact and Follow columns (an auto-fit grid of 12rem-minimum columns). Column headings are Label at 0.875rem. Links underline on hover, and a Band Rule sits above the copyright line. Everything on it is white, including focus outlines.
- **Logo:** the supplied white artwork, about 36px tall on phones and up to 52px on desktop (its 1200 × 286 ratio is kept). It links home from the header.

### Drawers and Overlays
Three storefront drawers, all native modal dialogs (`Drawer` with `.sf-drawer`): Menu and Cart slide from the right, Filters from the left.
- **Width:** `min(86vw, 22rem)` at every size; the Cart grows to 24rem from 48rem and reserves its scrollbar gutter so its rows never reflow. They are side panels, never full-screen sheets: part of the page always stays visible beside the scrim.
- **Panel:** Petal Surface with the Overlay shadow, a Soft Rose hairline on the inner edge, inner corners rounded at 1rem. The header (Inter title and the round close) and the footer sit behind hairlines, and only the body scrolls.
- **Motion:** transform and opacity only. The panel slides in from its side in 300ms on `cubic-bezier(0.22, 1, 0.36, 1)` and leaves a little faster, in 220ms on `cubic-bezier(0.4, 0, 1, 1)`, while the scrim fades with it. Nothing overshoots. Browsers without close transitions simply close. Under reduced motion it opens and closes instantly.
- **Backdrop:** the Cocoa Scrim. Clicking it closes the drawer, as do Escape and the close button. The page behind can't scroll while a drawer is open.
- **Focus:** opening moves focus to the close button and keeps Tab inside the drawer. Closing returns focus to whatever opened it, without scrolling the page. Following a link to another page closes the Menu and Cart drawers and the categories dropdown; Filters choices update the address but keep that drawer open.
- **Other overlays:** the generic admin drawer (26rem, full width below 30rem), modals (up to 36rem, 1rem corners, actions stacked on phones), toasts and loading indicators exist for the admin area and the component preview, not the storefront.

### Shop
- **Masthead:** "All handpicked by" in Signature Line followed by the KD artwork, centered straight on the page with no container. A visually hidden h1 names the page "Shop".
- **Filter rail (64rem and up):** a 13rem sidebar headed "Filters" (Title). A compact secondary "Clear filters" appears there only while a filter or search is active. The head's hairline lines up exactly with the results toolbar's.
- **Filter groups:** Category ("All categories", then the nested tree indented behind hairlines) and Brand ("All brands", then only the brands present in the chosen category, so no impossible pair can be picked). Choices are 2.75rem rows over native radio buttons, so arrow keys and screen readers work as usual. A selected row shows a 0.1875rem Cocoa Rose bar on its leading edge with semibold Cocoa Rose text, never color alone. Hover underlines the row in Cocoa Rose; focus draws the outline inset on the row.
- **Toolbar:** a live, polite count that names the scope ("8 products in Bags from Brand One for “tote”") in Small Mauve Muted, then, below 64rem, a secondary "Filters" button that shows how many filters are active ("Filters (2)"), then "Sort". Sort is a field-styled select at least 10.75rem wide (so the toolbar never shifts) with Default, "Price: Low to High" and "Price: High to Low". A Soft Rose hairline runs under the toolbar.
- **Grid and empty result:** product cards in the 3 / 2 / 2 grid. With no results, the empty state "No products found" offers Clear filters.
- **Mobile filters:** "Filters" opens the left drawer with the same groups. A choice applies immediately and the drawer stays open for more, carrying its own live result count and a footer "Clear filters" (disabled when there is nothing to clear). The results keep their height while the drawer is open, so nothing jumps behind the scrim.
- **Scroll to results:** when a change of category, brand, search or Clear filters leaves the toolbar above the sticky header, the page scrolls it back into view (smoothly, or instantly under reduced motion). With the drawer open, that waits until the drawer has finished closing. Sorting never moves the page, and Back and Forward keep the browser's own restoration.
- **URL state:** the address holds the search, category, brand and sort; filter changes replace the entry rather than adding history. Search matches every word against the product name, brand and category path, ignoring case.

### Product Page
- **Top row:** a compact secondary Back button with a back chevron returns exactly where the shopper came from. When the product is the first page opened in the tab (from an Instagram link), it becomes "Back to Shop". Beside it sits a breadcrumb trail (Shop / category path / product, Small Mauve Muted, slash separators, the current page in Warm Ink), which drops under Back on phones.
- **Gallery:** a 4:5 photo shown whole, at most 28rem on a single column and 24.5rem beside the details. Thumbnails (4.5rem, 4:5) appear only when there is more than one image; the selected one carries an inset Cocoa Rose ring and is pressed for screen readers.
- **Details:** the brand link (Small Mauve Muted) above the product title (Display), with the New arrival badge riding beside the title's first line however many lines it wraps to. The optional description appears only when the product has one, in Mauve Muted at 1.65 line height and at most 65ch, keeping its own line breaks.
- **Price:** 1.5rem; the sale price with the struck original; "From" before a choice is made on a price range. It updates politely as options change. "Only a few left" follows in Warning Brick.
- **Purchase:** the option groups (see Option Chips), then one row holding the quantity stepper and a primary Add to Cart that takes the rest of the width. The quantity never exceeds what is left of the chosen variant. Add to Cart is disabled for an out-of-stock combination, and screen readers hear "This combination is unavailable." Adding opens the cart drawer.
- **Missing product:** a not-found section with a Cormorant h1, a Mauve Muted line and a secondary "Back to Shop".

### Cart Drawer
- **Title:** "Your cart" and, when it holds anything, a quieter Small Mauve Muted count ("3 items"). It is a right-hand drawer.
- **Lines** (`CartLine`, shared with checkout): a 4.5rem thumbnail, then the name (linking to its product) with the trash at the right, the chosen options (Small Mauve Muted), the unit price (sale price with the struck original), and the stepper with the line total at the far right. Rows are divided by hairlines with no card per line. The stepper caps at the variant's stock. Removing a line moves focus to the next control.
- **Empty:** "Your cart is empty." in Mauve Muted.
- **KD would recommend:** a signature heading with the KD artwork at 1.5rem, then up to three in-stock KD picks not already in the cart, as compact rows. Each row has a 3.5rem thumbnail, the name over its price, and the round Cocoa Rose plus at the end. The whole row and the plus both open the product page.
- **Add more items:** a full-width secondary button, or a primary "Shop Now" when the cart is empty. On the Shop it simply closes the drawer, leaving the filters in place.
- **Footer:** "Subtotal" and its amount (semibold, tabular), then a full-width primary Checkout. There is no delivery line in the drawer; checkout shows delivery honestly.
- **Behaviour:** the cart lives in this tab's session storage. It survives reloads and page changes, is re-checked against the catalogue on load, and empties when the tab closes or an order is placed. Adding to the cart opens the drawer with focus on its close button and quietly announces "Added to your cart: {name, options}". The drawer closes on navigation.

### Checkout
- **Structure:** a Back button, the Signature Title "Checkout" with "All fields are required unless marked optional." under it, then two columns from 64rem: the "Your details" form at left and the order column (an order panel, 24rem) at right. Below 64rem it is one column, the form followed by the order column.
- **Your details:** a fieldset under a Soft Rose hairline with a Title heading. From 40rem the fields pair up two by two (Full name with Phone number, Email with Area / City), each field top-aligned so a helper or error under one never stretches its neighbour. Delivery address, Building, floor, apartment and Delivery notes take the full width. On phones everything stacks in one column.
- **Order column:** "Order summary" (Title), then the live, editable cart lines (the same lines as the drawer, with 3.5rem thumbnails below 30rem), then the totals.
- **Totals:** Merchandise subtotal, Delivery and Total, with labels left in Mauve Muted and amounts right in tabular figures. The Total row is semibold under a hairline.
- **Delivery state:** "Free" while the store's introductory free-delivery promotion runs (the same promotion that shows the announcement line), so the total equals the subtotal. Otherwise it shows the store's configured fee and a real total. With no fee configured, it reads "To be confirmed" and the total stays "{subtotal} + delivery", never an invented sum.
- **Payment:** a hairline-separated "Payment method" section that states Cash on Delivery, with no choice to make, and the note "Pay in cash when your order is delivered."
- **Place Order:** a full-width primary button at the foot of the order column that submits the form (24px below the payment note on phones). The cart empties only once the order is saved.
- **Empty cart:** the Signature Title "Checkout" over the empty state "Your cart is empty", with a primary Shop Now.

### Order Confirmation
A single centered column of up to 40rem: success, tracking, items, then what to do next.
- **Success:** an SVG check 4rem across, a green ring over a soft green disc, then the tick. The ring draws while its fill fades in, then the tick draws, on one 640ms ease-out timeline that plays once with no delay. Under reduced motion it appears complete at once. The check is decorative and hidden from assistive technology; the text carries the state.
- **Heading:** "Order placed successfully" in Success Fern (Small 600, slight tracking), then "Thank you, {first name}" in Signature Title. The name is the first word of the name given at checkout; the heading wraps in balanced lines and breaks very long names. It takes focus on arrival. Under it, one Mauve Muted line reads "Your Cash on Delivery order has been received."
- **Tracking panel** (`OrderOverview`):
  - **Reference:** the heading is the reference itself, a quiet "Tracking ID" label over the `SF-` reference (1.5rem semibold, 0.04em tracking, tabular figures). As shipped, both inherit Cormorant Garamond from the global heading rule.
  - **Copy:** "Copy tracking ID", a compact primary button, sits beside the reference (full width under it below 30rem). Copying confirms in a status line that screen readers hear: "Tracking ID copied.", or "Couldn’t copy. Select the tracking ID to copy it." There is no alert dialog.
  - **Facts:** under a hairline, label-and-value rows read Order status (the "Order received" badge), Placed ("2 October 2026 at 14:32"), Delivery (Free, an amount, or "To be confirmed") and Payment (Cash on Delivery).
- **Items panel** (`OrderSummary`): "Items" (Title), then each line with its 3.5rem thumbnail, the name, its options, "Qty N · unit price" (with sale and struck prices), and the line total at the right. The totals follow, as in checkout.
- **Actions:** Continue Shopping (primary) and Track Order (secondary, which carries the reference to the lookup), centered together, stacking at full width below 30rem.
- **Privacy:** the confirmation shows no email, phone, street address or delivery notes; they stay in the saved order.

**The Snapshot Rule.** Confirmation and Track Order show the order exactly as it was saved at checkout (its lines, prices, delivery state and total), never the live cart or the store's current settings.

### Track Order
- **Lookup:** the Signature Title "Track Order" with the helper "Enter your tracking ID and phone number to see your order status." Below it, a centered order panel of up to 30rem holds Tracking ID ("The order number on your confirmation, like SF-7KQ2MX."), Phone number ("The number you gave at checkout.") and a full-width primary Track Order. Arriving from a confirmation pre-fills the reference only; the phone is still required. Lookup values never appear in the address.
- **Not found:** one neutral line for every mismatch, in Error Garnet Small 500 and announced as an alert: "We couldn’t find an order matching that tracking ID and phone number. Check both, then try again." An order number alone reveals nothing.
- **Result:** the confirmation's presentation in the same centered 40rem column. The tracking panel has no copy button, and it adds three approved rows after Payment: Name (first name only), Delivery area, and Phone masked to its last three digits ("•• ••• 456", spoken as "ending in 456"). Then the Items panel with its thumbnails and totals, then a centered secondary "Track another order" that clears the form and returns focus to the first field. The helper under the title changes to "Special Finds will review and confirm your order." Focus moves to the result's heading on arrival.
- **Privacy:** never the email, full phone, street address or notes.

**The Neutral Miss Rule.** Every failed lookup gets the same message, whichever credential was wrong.

### Accessibility Conventions
- **Visible focus:** every interactive element shows the 0.1875rem Cocoa Rose outline (white on the band). Inputs use the glow ring instead. Option chips and filter rows draw the outline on the whole row, tiles and the Shop rows draw it inset, and rails draw it inside their scrollport. Headings that receive focus only to announce something show no ring.
- **Headings:** each page has one h1. On Home ("Special Finds") and Shop ("Shop") it is visually hidden. Sections are h2, and product card names are h3. Product cards put the name first in the reading order, with the brand placed above it visually.
- **Skip link:** "Skip to content" is the first focusable element. It is clipped out of sight (shadow included) until keyboard focus brings it in at the top left; a click or tap never reveals it. Activating it jumps to the main content and it hides again.
- **Labelled controls:** every field has a visible label, except the search, whose label is visually hidden. Icon buttons have names ("Cart, 3 items", "Open menu", "Search", "Next new arrivals"). Trash, plus, stepper and card actions name their product, and prices name "Sale price", "Original price" and "Line total" for screen readers.
- **Errors:** messages are linked to their fields and fields are marked invalid. Focus moves to the first problem. Lookup and option errors are announced as alerts.
- **Keyboard:** filters and options are native radio groups with arrow keys. Steppers and rail arrows at their limits stay focusable (aria-disabled, not disabled). Escape closes the dropdown and drawers. Rails scroll with the keyboard. Removing a line hands focus to the next control.
- **Live feedback:** the Shop count, the product price, stepper values, the cart's added message and the copy status update politely.
- **Reduced motion:** a global rule collapses animation and transition durations, drawers and press feedback do not move, rail paging and the results reveal jump instead of gliding, and the success check lands complete.
- **Drawers:** native modal dialogs. Focus goes in on open, is trapped while open and returns to the opener on close; the page behind is inert and does not scroll.
- **Images:** product photos carry their product alt text. Category card photos, cart and checkout line thumbnails, and gallery thumbnail buttons (named "Show image 2 of 3") use empty alt text because the link or button already says what they are. The logo reads "Special Finds home" in the header, and the KD artwork reads "KD" inside its heading. Icons and the success check are hidden from assistive technology.
- **State in text:** success, stock, unavailability and selection are always said in words; animation and color only reinforce them.

## Do's and Don'ts

### Do:
- **Do** put only pure white (`on-rose`) text, icons and focus outlines on the Deep Rose Band and the Warm Ink announcement line.
- **Do** use Cocoa Rose, not Dusty Rose, for any rose fill or rose text that has to be read.
- **Do** outline interactive controls with Rose Control Border and separate surfaces with Soft Rose Border.
- **Do** write page and Home section titles with `SignatureHeading` in Signature Rose at 24px or more, and functional headings in Inter Title.
- **Do** send a product card's Add to Cart to the product page; choosing options and adding happen there.
- **Do** keep every control at least 2.75rem, and show hover fills and washes only under `@media (hover: hover)`.
- **Do** mark selected and active states with at least two cues (a fill or bar plus weight, an underline, or the value in text), never color alone.
- **Do** keep state transitions at 150ms ease; drawers take 300ms in and 220ms out on transform and opacity only; the success check draws once in 640ms. Honor `prefers-reduced-motion` everywhere.
- **Do** let wide content scroll inside its own track with `minmax(0, 1fr)` and `min-width: 0`, and check every page at 320px.
- **Do** show an order's delivery as it was saved: Free, the fee, or "To be confirmed" with "{subtotal} + delivery".

### Don't:
- **Don't** put text on Dusty Rose (#b5847d), or dim or tint white text on the band.
- **Don't** add shadows to cards, tiles, panels or sections; shadows belong to floating layers only, and hover reveals a flat surface.
- **Don't** use stark white or cool gray surfaces on the storefront; white is for text and icons on rose or ink, and neutral canvases belong to the admin area.
- **Don't** use Success Fern anywhere except the placed-order state.
- **Don't** use the signature script for running text, buttons, labels or anything under 24px, and don't redraw, recolor or crop the KD artwork.
- **Don't** add a configured product to the cart from a product card, or autoplay a carousel.
- **Don't** open storefront drawers full-screen; they stay side panels of `min(86vw, 22rem)`.
- **Don't** show an email, full phone number, street address or delivery notes on a public order page.
- **Don't** use Cormorant Garamond headings inside the admin area, drawers, dialogs or empty states.
- **Don't** redraw or recolor the logo; it is supplied white artwork for the Deep Rose Band.
