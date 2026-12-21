# Special Finds

**Special Finds by kd** is a production e-commerce platform for a Lebanese boutique offering a curated collection of fashion and accessories from multiple brands.

The platform combines a customer-facing storefront with an authenticated administration dashboard, allowing customers to browse, place orders without creating an account, and track their purchases while the store owner manages the catalogue, inventory, orders, and store operations.

**Live website:** [specialfindslb.com](https://specialfindslb.com)

**Project status:** Live in production, accepting and processing real customer orders.

## Tech stack

| Area | Technology |
| --- | --- |
| Frontend | React 19, JavaScript (ES modules and JSX) |
| Routing | React Router 7 |
| Build tooling | Vite 8 |
| Styling | Plain CSS with reusable design tokens and components |
| Backend | API services with server-side validation and business logic |
| Database | PostgreSQL |
| Hosting and infrastructure | Cloudflare Workers and Containers |
| Media storage | Cloudflare R2 |
| Linting | oxlint |
| Browser quality assurance | Playwright |

## Storefront features

| Feature | Description |
| --- | --- |
| Home | Full-width hero carousel, new arrivals, KD Recommendations, category and brand discovery, and configurable announcements. |
| Shop | Product catalogue with search, category and brand filters, and price sorting. |
| Product pages | Product galleries, pricing and sale pricing, selectable options and variants, stock-aware availability, and variant-specific images. |
| Cart | Quantity adjustment, item removal, pricing summaries, and up to three KD Recommendations drawn from the shared recommendation list. |
| Guest checkout | Customer contact and delivery details, delivery fees, and Cash on Delivery order placement. |
| Order confirmation | Order summary and a customer-facing tracking identifier. |
| Order tracking | Customers can look up their order using its tracking identifier and the phone number used during checkout. |
| Store policies | Customer-facing policies and store information managed through the administration dashboard. |

The storefront is designed for mobile and desktop, with responsive navigation, reusable components, accessible controls, and a consistent visual identity.

## Administration dashboard

The administration dashboard is accessible to authenticated, authorized staff. It is connected to the backend and persistent database rather than a simulated catalogue.

| Module | Description |
| --- | --- |
| Overview | Operational summaries, recent orders, revenue information, inventory alerts, and product performance. |
| Orders | Order search, filtering, order details, and order management. |
| Products | Product creation and editing, pricing, media, options, variants, availability, and merchandising controls. |
| Categories | Hierarchical category management and storefront organization. |
| Brands | Brand creation, editing, logos, and status management. |
| Inventory | Variant-level stock management, low-stock thresholds, adjustments, and inventory history. |
| Transactions | Payment collection records and administrative payment tracking. |
| Revenue | Revenue reporting and payment summaries. |
| Store Details | Store contact information, delivery settings, and free-delivery promotion controls. |
| Website Content | Storefront content, announcements, and store policies. |

### Product and catalogue management

The product editor supports:

- Product names, descriptions, prices, SKUs, and required brand and category assignments.
- Draft, active, and archived product lifecycle states.
- Product galleries, primary images, and media management.
- Configurable option types, option values, and product variants.
- Variant-level SKUs, pricing, sale pricing, inventory, and images.
- Option-value images for variant-specific merchandising.
- New Arrival and KD Recommendation controls, including recommendation priority.
- Staged editing and saving of product data and media.

Product changes are persisted through the backend. The storefront reflects the published catalogue and applicable availability rather than relying on temporary client-side data.

## Business rules

- **Guest checkout only:** Customers can place and track orders without registering an account.
- **Cash on Delivery:** The public checkout supports Cash on Delivery only. Authorized staff can record verified Whish payments internally; Whish is not offered as a customer-facing checkout option.
- **Delivery:** Configurable delivery fees distinguish between Inside Beirut and Outside Beirut. A free-delivery promotion can be enabled by the store administrator.
- **Order integrity:** Placed orders retain their original item details, prices, delivery zone, and charged delivery fee, so subsequent catalogue changes do not rewrite historical orders.
- **Order tracking:** Customers use a tracking identifier and the phone number associated with their order. Administrative order numbers are separate.
- **Currency:** Prices are displayed in US dollars, with monetary values handled in integer cents.
- **Product lifecycle:** Products are managed through draft, active, and archived states. Only eligible active products are presented to customers.
- **Product categorization:** Brand and category assignments are required when creating or editing products.
- **Inventory:** Stock is tracked at variant level. Ordering is constrained by product availability, and stock must not become negative.
- **Recommendations:** The homepage and cart use a shared KD Recommendation source and priority order. The cart displays up to three eligible recommendations, including when the cart is empty.

## Architecture

Special Finds is a full-stack application. The customer storefront and administrative interface communicate with backend APIs responsible for business operations, validation, authorization, and persistent data access.

At a high level:

```text
Customer storefront / Admin dashboard
                 |
                 v
         Cloudflare / API layer
                 |
          Backend services
           /            \
          v              v
     PostgreSQL     Cloudflare R2
   (application data)  (media)
```

PostgreSQL stores the operational data required by the application, while R2 handles product and other store media. The frontend is built with React and delivered through the Cloudflare production infrastructure.

### Design system

The interface uses a shared design system across the storefront and Admin, including typography, spacing, design tokens, components, and responsive layouts.

- [DESIGN.md](DESIGN.md) — design-system reference.
- [PRODUCT.md](PRODUCT.md) — product context and business principles.

## Local development

### Prerequisites

- Node.js 22 (22.12 or later) and npm.
- A local or isolated PostgreSQL database.
- The repository's development configuration for the API and any required services.

### Frontend development

From the repository root:

```bash
npm install
npm run dev
```

Vite prints the local frontend URL, typically `http://localhost:5173`.

The main storefront is available at `/`, and the administration dashboard is available at `/admin` with authentication.

For full-stack development, also configure and start the local backend and database using the repository's current development configuration and scripts. Use `npm run` to list the available npm scripts. Do not connect local development or test runs to the production database.

### Development and verification scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start the frontend development server. |
| `npm run build` | Build the frontend for production. |
| `npm run preview` | Preview the production frontend build locally. |
| `npm run lint` | Run static lint checks. |
| `npm run qa:browser` | Run local browser QA for product editing and related workflows. |
| `npm run qa:auth` | Verify authentication for a retained local QA browser profile. |
| `npm run check:public` | Run public-facing application verification checks. |

## Testing and quality assurance

The project includes automated tests and verification workflows covering application behavior, frontend regressions, and backend functionality. Browser-based QA exercises product creation, media staging, product saving and recovery, options, variants, and responsive product editor layouts.

The Playwright product editor QA suite is intended for local or isolated QA environments. It uses temporary browser profiles and test artifacts outside the repository. Run it only against a dedicated environment with non-production data.

Release verification includes linting, build checks, relevant automated tests, and public-facing smoke checks following deployment.

## Security and production data

- Administrative functionality requires authentication and authorization.
- Backend validation enforces business rules independently of the frontend.
- Production credentials and configuration secrets must be managed outside source control.
- Development and QA must use isolated environments and test data.
- Customer information, production database contents, and operational backups must not be committed to the repository.

## Current status

Special Finds is live in production and used by real customers. The application is connected to a functional backend, persistent PostgreSQL database, and media storage.

The storefront and administration dashboard are operational. Catalogue updates, inventory management, customer orders, order tracking, and administrative workflows are supported by the deployed application.

The project remains under active maintenance, with ongoing improvements to usability, reliability, and functionality.

**Visit the live store:** [specialfindslb.com](https://specialfindslb.com)
