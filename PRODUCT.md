# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Shoppers.** Mostly people who already follow Special Finds on Instagram, who come to the site to browse and order on their own. The site also has to convince newcomers who don't know the brand yet. They shop on their phones a lot, coming from Instagram links.
- **The owner (kd).** The only admin user. They run products, inventory, orders, categories, brands, revenue, store details and website content themselves.

## Product Purpose

Special Finds is a boutique run by one owner. It sells a hand-picked range of new fashion and accessories from several brands. The site gives the owner's Instagram audience a place to browse and buy on their own, and gives the owner one place to run the whole shop. Success means shoppers can find items, order without an account and track their order, while the owner runs the shop without outside help.

## Positioning

Every item is chosen personally by kd. The store sells kd's picks across several brands, not a full brand catalog or a general marketplace ("Special Finds *by kd*").

## Operating Context

- Most traffic comes from Instagram, so a shopper's first visit is often on a phone, straight from a post or bio link.
- Checkout is for guests. Orders are tracked through the Track Order page without logging in.
- Shipping stays within one country (the country is not recorded yet).
- The owner handles all admin work alone.

## Capabilities and Constraints

- Storefront: Home, Shop, a nested category tree of any depth run by the owner, brands, cart, guest checkout, and Track Order.
- Admin: Overview, Products, Inventory, Orders, Categories, Brands, Revenue, Transactions, Store Details, Website Content, Settings.
- Payment: cash on delivery is confirmed. One online payment method may be added, but it isn't decided or confirmed to be possible yet. Don't design around it as if it exists.
- Language: English only. No RTL or localization needed right now.
- Categories and contact details come from the admin area (Store Details, Categories). Storefront code must not hardcode them.
- Stack: React 19, React Router 7, Vite, and plain CSS with tokens in `src/styles/tokens.css`.
- **Still open:** which country ships, the currency, which online payment (if any), the real Instagram handle, the real category taxonomy.

## Brand Commitments

- Name: **Special Finds**, with the signature "by kd".
- Logo: `src/assets/special-finds-logo.png`, a white wordmark with the "by kd" script, for use on dark or brand-colored bands.

## Evidence on Hand

- The logo file listed above.
- No product photos, real catalog, customer reviews, press, order numbers or contact details exist yet. `INSTAGRAM_URL` and `SAMPLE_CATEGORIES` in `src/data/navigation.js` are marked as temporary placeholders. Never invent reviews, customer counts, brand partnerships, prices or delivery promises.

## Product Principles

1. **kd picks everything.** The curator is the value. The store should feel chosen, not like a warehouse.
2. **Easy to go from Instagram to ordering.** Someone arriving from a post on a phone should reach the item and finish a guest order with as few steps as possible.
3. **Trust without an account.** Cash on delivery and guest tracking only work if order status, delivery and contact information are clear and easy to find.
4. **One person can run it.** Every admin task has to be doable by one owner quickly, including from a phone.
5. **All content is managed in admin.** Categories, contact details, social links and site content come from admin data, never from hardcoded copy.

## Accessibility & Inclusion

The existing tokens already target WCAG 2.x AA (4.5:1 text contrast, 3:1 for control borders and non-text elements, visible focus rings). This was seen in the code, not stated by the user. Keep that as the minimum.
