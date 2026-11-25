# Special Finds

Special Finds (signature: *by kd*) is a boutique online store run by one owner, kd. It sells a hand-picked range of fashion and accessories from several brands. Shoppers, many arriving from Instagram on their phones, can browse, order as guests and track their order without an account. The owner runs the whole shop from one Admin area.

This repository holds the **frontend**: the customer storefront and the Admin interface. Both run on mock data for now. The backend, API, database and authentication are **not implemented yet** (see [Current status](#current-status)).

## Tech stack

| Area | Choice |
| --- | --- |
| Language | JavaScript (ES modules, JSX) |
| UI | React 19 |
| Routing | React Router 7 (`react-router-dom`) |
| Build and dev server | Vite 8 with `@vitejs/plugin-react` |
| Styling | Plain CSS with design tokens in `src/styles/tokens.css`; no CSS framework |
| State | React state, plus a small in-memory session store (`useSyncExternalStore`) shared by the storefront and Admin |
| Linting | oxlint (React and oxc plugins, see `.oxlintrc.json`) |
| Fonts | Cormorant Garamond, Inter and Dancing Script, loaded from Google Fonts in `index.html` |

There is no TypeScript, no CSS framework and no state-management library.

## Storefront features

| Route | What it does |
| --- | --- |
| `/` Home | New arrivals and KD Recommendations rails, Shop by category cards, and a brand wall. An announcement bar shows while the free-delivery promotion is on. |
| `/shop` Shop | The full catalogue with search, a nested category filter, a brand filter and price sorting. Filters live in the address (`?q=`, `?category=`, `?brand=`, `?sort=`), so they can be linked and shared. |
| `/product/:slug` Product page | Photo gallery, option choices (such as colour and size) with sold-out and unavailable states, sale prices, quantity limited to stock, and Add to Cart. When every option is chosen and that variant has its own gallery image, the main photo switches to it. |
| Cart drawer | Opens from the header. Quantity steppers, remove, totals, and up to three KD Recommendations not already in the cart. |
| `/checkout` | Guest checkout with contact and delivery details, a delivery zone (Inside or Outside Beirut), the order summary and Cash on Delivery. |
| `/checkout/confirmation` | The placed order: its tracking ID (with a copy button), the items and totals. |
| `/track-order` | Look up an order with its tracking ID **and** the phone number used at checkout. |

The header also has product search, category navigation and a "DM Us Now" link to Instagram. The storefront is built mobile-first and follows the accessibility conventions documented in `DESIGN.md` (visible focus, labelled controls, reduced-motion support).

## Admin features

The Admin lives under `/admin`. There is no sign-in yet.

| Section | What it does |
| --- | --- |
| Overview | New orders, orders in progress, pending Cash on Delivery payments and revenue, plus recent orders, a revenue chart, inventory alerts and top-selling products (units sold in the last 30 days). |
| Orders | Every order, with status tabs, search by order number, a period filter and a read-only details drawer. |
| Products | A filterable product list and a full product editor (see below). |
| Categories | Top-level categories as cards. Subcategories can nest to any depth. Add, edit (name, image, parent, display order, status) and archive. |
| Brands | A card grid with All / Active / Archived tabs, search and sort. Add, edit (name, logo, display order, status), archive, and delete (only brands no product uses). |
| Inventory | One row per variant (SKU) with its stock on hand, low-stock threshold and state, plus filters. Each row has Threshold, History and Adjust (with a reason). |
| Transactions | Cash on Delivery money states per order: collected, pending collection, not collected. |
| Revenue | Collected revenue, a daily revenue chart and a Cash on Delivery summary. |
| Store Details | Contact details, the new-order email, the free-delivery promotion, and the Inside / Outside Beirut delivery fees. |
| Website Content | The announcement bar, a text bar and four store policies, each saved as numbered versions. |

The **product editor** covers:

- **Product details:** name, brand, category, SKU, base and sale price, a description, and the New Arrival and KD Recommendation checkboxes (with the KD order).
- **Lifecycle menu:** Activate, Return to Draft, Archive, and Delete (after confirmation).
- **Manage product media:** gallery order, the primary image, and archived images. Existing image descriptions are preserved as metadata; normal uploads do not require a description.
- **Product options:** option types and values, each Active or Archived, and per-value price adjustments.
- **Product variants:** SKU, regular and sale price, stock, and an optional gallery image per variant.

Successful saves keep you where you are and confirm with a short success toast. The notification bell is reserved for order events (new orders).

## Local product editor browser QA

The reusable Playwright suite targets only the local development app. Start the local API and Vite app with the repository's local configuration, then run `npm run qa:browser`. It opens an isolated Chromium profile and pauses at the local Admin login if needed; sign in there and the suite continues after `/api/v1/auth/me` confirms the session twice. Credentials are never read or saved by the harness. `npm run qa:auth` can be used to verify a previously retained profile. The profile lives in the operating system temp directory at `special-finds-qa-chromium`, outside Git.

Run `npm run qa:browser` to exercise product creation, media staging, save/recovery behavior, variants, and responsive editor layouts. Set `SF_QA_BASE_URL` only to a local or isolated QA app URL. Screenshots, generated harmless PNGs, and the JSON report are written under the OS temp directory `special-finds-qa-results` and are not checked into the repository. To keep artifacts somewhere else, set `SF_QA_OUTPUT_DIR` to a local output directory. The suite creates clearly marked `SF QA` draft products and archives them after successful completion; if a run stops early, review the Admin product list and archive any remaining `SF QA` records manually. Storefront areas that require configured content are reported separately from product editor coverage.

## Business rules

- **Guest checkout only.** Shoppers have no accounts. Checkout requires a full name, phone, email, area/city, delivery zone and address. The building and delivery notes are optional.
- **Cash on Delivery** is the only payment method.
- **Phone numbers** must be Lebanese. They are normalised to `+961…`.
- **Delivery fee:**
  - While the free-delivery promotion is on, delivery is free in every zone.
  - Otherwise the shopper picks Inside or Outside Beirut and pays that zone's fee from Store Details.
  - A fee that has not been set shows as "To be confirmed" and is never invented.
- **Orders are snapshots.** An order keeps its items, prices, delivery zone and the fee it was charged. Later changes to the catalogue or to Store Details never rewrite a placed order.
- **Two order identifiers.**
  - Shoppers use a tracking ID like `SF-7KQ2MX`.
  - Admin uses order numbers like `#001`.
  - Track Order needs both the tracking ID and the phone number, and gives the same neutral answer for any mismatch.
- **Money** is stored as integer cents and shown in US dollars.
- **Product lifecycle.**
  - Products are Draft, Active or Archived, and only Active products appear on the storefront.
  - New products are saved as Drafts.
  - Archived categories and brands leave the storefront's menus and filters, but their products stay on sale.
- **Variants** are every combination of a product's active option values. A variant's own price overrides the calculated price (the base price plus the values' price adjustments).
- **Low stock** applies only to variants with an explicitly saved threshold. There is no default threshold.
- **Stock** can never go below zero, and the cart never holds more than a variant's stock.
- **KD Recommendations** follow kd's chosen order (1 shows first). Sold-out picks are hidden until they are restocked.

## Getting started

### Requirements

- Node.js `^20.19.0` or `>=22.12.0` (required by Vite 8)
- npm

### Install and run

```bash
npm install
npm run dev
```

Then open the URL Vite prints (by default `http://localhost:5173`):

- Storefront: `/`
- Admin: `/admin`

In development, a component preview page is also available at `/components`.

### Available scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Start the Vite development server with hot module replacement. |
| `npm run build` | Build the production bundle into `dist/`. |
| `npm run preview` | Serve the production build locally for a final check. |
| `npm run lint` | Run oxlint over the project. |

There is no test runner configured in `package.json` yet.

## Project structure

```text
special-finds/
├── index.html            App shell: metadata, fonts, root element
├── src/
│   ├── main.jsx          Entry point: router and global styles
│   ├── App.jsx           Routes: storefront, /admin, and the dev-only /components preview
│   ├── layouts/          Storefront layout; Admin shell (sidebar, top bar, notifications, toast)
│   ├── pages/
│   │   ├── storefront/   Home, Shop, Product, Checkout + Confirmation, Track Order
│   │   └── admin/        Overview, Orders, Catalog pages, Product editor, Finance, Settings
│   ├── components/
│   │   ├── common/       Buttons, form controls, dialogs and drawers, badges, pagination
│   │   ├── storefront/   Header, footer, product card, cart panel, price, option chips
│   │   └── admin/        Admin building blocks (cards, tables, menus, charts), icons, styles
│   ├── data/             Mock catalogue, the session store shared by Admin and storefront,
│   │                     generated Admin orders, navigation data
│   ├── cart/             Cart state (per-tab sessionStorage) and the variant purchase hook
│   ├── orders/           Order placement, lookup, delivery fees and phone rules (mock)
│   ├── utils/            Catalogue helpers and money formatting
│   ├── styles/           Design tokens, global and utility styles
│   └── assets/           Logo, KD signature artwork, mock product and category photos
├── DESIGN.md             Design-system reference
└── PRODUCT.md            Product context: users, purpose, principles
```

## Design system

[`DESIGN.md`](DESIGN.md) is the design-system reference. It covers colour tokens, typography, layout, components, accessibility conventions and do's and don'ts. Its tokens live in `src/styles/tokens.css`. It was last refreshed for the storefront, so the most recent Admin work is not documented there yet.

[`PRODUCT.md`](PRODUCT.md) describes the product context: who the shoppers and the owner are, what the store is for, and the principles behind decisions.

## Current status

- **Storefront:** Home, Shop, Product page, Cart, guest Checkout and Track Order are built on mock data.
- **Admin frontend:** the sections listed above are built and in active refinement, also on mock data.
- **Not implemented yet:** backend, API, database and authentication. In the meantime:
  - There is no login and no access control. Anyone who can open the app can reach `/admin`.
  - There are no real file uploads; images come from a mock photo library (brand logos are kept for the session only).
  - No emails or notifications are sent.
- **Data does not persist.**
  - Admin changes live in memory for the current session; reloading the page restores the mock data.
  - The cart and orders placed at checkout are kept in the browser tab's `sessionStorage`.
  - The orders shown in Admin are generated mock orders, separate from orders placed at checkout.
- **Temporary content.** The catalogue (products, brands, categories and photos) and the Instagram link are placeholders, not the client's real data.
- **Before production:** self-host the fonts (currently loaded from Google Fonts), connect the storefront and Admin to the real API, and add authentication for Admin.
