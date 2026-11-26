import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

// Step 4E Gate 3: loading, empty and error states, transitions and accessibility
// wiring of the storefront catalogue (behaviour is verified live in the browser).
const source = (path) => readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8')
const files = Object.fromEntries(await Promise.all(Object.entries({
  home: 'pages/storefront/HomePage.jsx',
  shop: 'pages/storefront/ShopPage.jsx',
  pdp: 'pages/storefront/ProductPage.jsx',
  checkout: 'pages/storefront/CheckoutPage.jsx',
  card: 'components/storefront/ProductCard.jsx',
  safeImage: 'components/storefront/SafeImage.jsx',
  cartPanel: 'components/storefront/CartPanel.jsx',
  header: 'components/storefront/SiteHeader.jsx',
  options: 'components/storefront/VariantOptions.jsx',
  purchase: 'cart/useVariantPurchase.js',
  stepper: 'components/storefront/QuantityStepper.jsx',
  feedback: 'components/common/Feedback.jsx',
  api: 'api/products.js',
  layout: 'layouts/StorefrontLayout.jsx',
  revealHook: 'hooks/useScrollReveal.js',
  storefrontCss: 'components/storefront/storefront-shell.css',
  baseCss: 'components/common/base-components.css',
  cardCss: 'components/storefront/product-card.css',
  homeCss: 'pages/storefront/home.css',
  shopCss: 'pages/storefront/shop.css',
  pdpCss: 'pages/storefront/product.css',
}).map(async ([name, path]) => [name, await source(path)])))

test('storefront route changes reuse shared data while focus still refreshes cross-tab changes', () => {
  assert.match(files.layout, /loadPublicStorefront\(\)\.catch/)
  assert.match(files.layout, /loadPublicProducts\(\)\.catch/)
  assert.match(files.layout, /addEventListener\('focus', refreshPublicData\)/)
  assert.doesNotMatch(files.layout, /useEffect\(refreshPublicData, \[pathname\]\)/)
})

test('header suggestions stay anchored to search, use the public limited API, and support keyboard selection', () => {
  assert.match(files.header, /getStorefrontProducts\(\{ search, limit: 6 \}/)
  assert.match(files.header, /state\.query === query\.trim\(\)/)
  assert.match(files.header, /controller\.abort\(\)/)
  assert.match(files.header, /aria-autocomplete="list"/)
  assert.match(files.header, /ArrowDown/)
  assert.match(files.header, /ArrowUp/)
  assert.match(files.header, /event\.key === 'Escape'/)
  assert.match(files.header, /aria-activedescendant/)
  assert.match(files.header, /formatPrice\(product\.price\.currentCents\)/)
  assert.match(files.header, /visibleState\.products\.length > 0 && <button className="sf-search__all"/)
  assert.doesNotMatch(files.header, /Search is unavailable\. Try again or view all results\./)
  assert.match(files.storefrontCss, /\.sf-search__results \{[\s\S]*inset-inline: 0/)
  assert.match(files.storefrontCss, /\.sf-search__thumb img[\s\S]*object-fit: cover/)
})

test('announcement and navigation share one sticky shell and phone helper copy is absent', () => {
  assert.match(files.layout, /className="sf-sticky-shell"[\s\S]*<SiteHeader \/>/)
  assert.match(files.storefrontCss, /\.sf-sticky-shell \{[\s\S]*position: sticky/)
  assert.doesNotMatch(files.checkout, /Choose your country, then your number/)
  assert.doesNotMatch(files.checkout.slice(files.checkout.indexOf('<PhoneField'), files.checkout.indexOf("<Input {...field('email')")), /helperText=/)
  assert.match(files.pdp, /className="pdp sf-reveal"/)
  assert.match(files.checkout, /className="checkout__layout sf-reveal"/)
})

test('Home loading shows card-shaped placeholders only until the first list, never product stand-ins', () => {
  assert.match(files.home, /!productList\.data && productList\.status !== 'error'[\s\S]*aria-busy="true"/)
  assert.match(files.home, /role="status">Loading products…/)
  assert.match(files.home, /\[1, 2, 3, 4\]\.map[\s\S]*<ProductCardSkeleton \/>/)
  assert.match(files.home, /className="home-products" aria-hidden="true"/)
  assert.match(files.card, /export function ProductCardSkeleton\(\)[\s\S]*aria-hidden="true"[\s\S]*product-card__media[\s\S]*skeleton--fill/)
  assert.doesNotMatch(files.card.slice(files.card.indexOf('export function ProductCardSkeleton')), /<Link|name|price\./)
  assert.match(files.homeCss, /\.home \.home-skeleton-title \{[\s\S]*height: var\(--control-height\)/)
})

test('homepage pictures carousel loops every five seconds with reduced-motion and keyboard controls', () => {
  assert.match(files.home, /setInterval\([\s\S]*5000\)/)
  assert.match(files.home, /clearInterval\(timer\)/)
  assert.match(files.home, /prefers-reduced-motion: reduce/)
  assert.doesNotMatch(files.home, /Previous homepage picture|Next homepage picture/)
  assert.match(files.home, /Show picture \$\{index \+ 1\} of \$\{pictures\.length\}/)
  assert.match(files.home, /if \(!pictures\.length\) return null/)
  assert.match(files.homeCss, /height: clamp\(32rem, 78svh, 56rem\)/)
  assert.match(files.homeCss, /height: clamp\(23rem, 58svh, 34rem\)/)
  assert.match(files.home, /home-hero__product/)
  assert.match(files.homeCss, /\.home-hero__product \{ position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center/)
  assert.match(files.homeCss, /\.home \{\s+width: 100%/)
  assert.match(files.layout, /pathname === '\/' \? ' layout-main--home' : ' container'/)
  assert.doesNotMatch(files.homeCss, /home-hero__wash|filter: blur/)
  assert.match(files.homeCss, /@media \(max-width: 64rem\)/)
})

test('homepage sections reveal once with IntersectionObserver and stay visible without motion support', () => {
  assert.match(files.revealHook, /new IntersectionObserver\(/)
  assert.match(files.revealHook, /observer\.unobserve\(element\)/)
  assert.match(files.revealHook, /return \(\) => observer\.disconnect\(\)/)
  assert.match(files.revealHook, /!\('IntersectionObserver' in window\)/)
  assert.match(files.revealHook, /navigationType === 'POP'/)
  assert.match(files.checkout, /useScrollReveal\(true, \{ revealOnPop: true \}\)/)
  assert.match(files.home, /className="home-reveal" aria-labelledby=\{titleId\}/)
  assert.match(files.home, /className="home-reveal" aria-labelledby="home-categories-title"/)
  assert.match(files.homeCss, /\.home-reveal\.is-pending \{ opacity: 0; transform: translateY\(24px\)/)
  assert.match(files.homeCss, /\.home-reveal\.is-revealed \{ opacity: 1; transform: translateY\(0\); transition: opacity 600ms/)
  assert.match(files.homeCss, /\.home-reveal\.is-pending, \.home-reveal\.is-revealed \{ opacity: 1; transform: none; transition: none/)
  assert.match(files.homeCss, /animation-delay: var\(--reveal-delay, 0ms\)/)
  assert.match(files.storefrontCss, /\.sf-reveal\.is-revealed/)
  assert.match(files.storefrontCss, /@keyframes sf-content-reveal \{\s*from \{ opacity: 0; transform: translateY\(16px\); \}/)
  assert.match(files.shop, /className="shop-results sf-reveal"/)
})

test('Shop reveals tall catalogues as soon as any part of the results section intersects', () => {
  assert.match(files.revealHook, /threshold = 0\.08/)
  assert.match(files.revealHook, /\{ threshold, rootMargin: '0px 0px -48px 0px' \}/)
  assert.match(files.shop, /useScrollReveal\(true, \{ threshold: 0 \}\)/)
})

test('Home empty sections render nothing and failures use the compact retry notice', () => {
  assert.match(files.home, /\{bestSellers\.length > 0 && \(/)
  assert.match(files.home, /\{kdPicks\.length > 0 && \(/)
  assert.match(files.home, /if \(!rail\.scrollable\) return null/)
  assert.match(files.home, /productList\.status === 'error' && !productList\.data && \([\s\S]*<RetryNotice[\s\S]*Product catalogue couldn’t be loaded[\s\S]*loadPublicProducts\(\{ force: true \}\)/)
  assert.match(files.feedback, /function RetryNotice\([\s\S]*role="alert"[\s\S]*Check your connection and try again\.[\s\S]*Try again/)
  assert.match(files.baseCss, /\.retry-notice \{[\s\S]*box-shadow: none/)
})

test('Shop loading, empty and error are three distinct states', () => {
  const states = files.shop.slice(files.shop.indexOf("{results.status === 'loading' ? ("))
  assert.match(states, /^\{results\.status === 'loading' \? \(\s*<ul className="shop-grid" aria-hidden="true">[\s\S]*<ProductCardSkeleton \/>/)
  assert.match(states, /results\.status === 'error' \? \(\s*<RetryNotice\s+title="Product catalogue couldn’t be loaded"/)
  assert.match(states, /products\.length > 0 \? \([\s\S]*<ProductCard product=\{product\} \/>[\s\S]*title="No products found"/)
  assert.match(files.shop, /\{results\.status === 'loading' && 'Loading products…'\}/)
  assert.match(files.shop, /\{results\.status === 'ready' && \(/)
  assert.doesNotMatch(files.shop, /previous\.products\.map|results\.previous/)
})

test('a Category change keeps the previous Brands in place but disabled until the new scope arrives', () => {
  assert.match(files.api, /previous: state\.status === 'ready' \? state\.data : null/)
  assert.match(files.shop, /const brandsLoading = scope\.status !== 'ready'/)
  assert.match(files.shop, /const shownBrands = brandsLoading \? brandsIn\(scope\.previous\) : brands/)
  assert.match(files.shop, /<fieldset className="shop-filter" disabled=\{brandsLoading\} aria-busy=\{brandsLoading \|\| undefined\}>/)
  assert.match(files.shop, /brands=\{shownBrands\}/)
  assert.match(files.shop, /brands\.some\(\(option\) => option\.slug === requestedBrand\)/)
  assert.match(files.shopCss, /\.shop-filter:disabled \.shop-option \{[\s\S]*opacity: 0\.55/)
})

test('search stays within the API’s 100 characters everywhere, with no validation codes shown', () => {
  assert.match(files.header, /maxLength=\{100\}/)
  assert.match(files.shop, /const SEARCH_LIMIT = 100/)
  assert.match(files.shop, /\(params\.get\('q'\) \?\? ''\)\.slice\(0, SEARCH_LIMIT\)\.trim\(\)/)
  assert.match(files.shop, /search: query \}/)
  assert.doesNotMatch(`${files.shop}\n${files.home}\n${files.pdp}`, /validation_error|error\??\.code|error\??\.message/)
  assert.doesNotMatch(files.pdp.slice(files.pdp.indexOf('function ProductPage')), /\{request\.error|\{error|status\}/)
})

test('a retry never strands keyboard focus', () => {
  assert.match(files.shop, /tabIndex=\{-1\} ref=\{resultsTitleRef\}/)
  assert.match(files.shop, /results\.retry\(\)\s+resultsTitleRef\.current\?\.focus\(\)/)
})

test('product photos fall back to the empty-slot placeholder instead of a broken image', () => {
  assert.match(files.safeImage, /if \(failed === src\) return null/)
  assert.match(files.safeImage, /onError=\{\(\) => setFailed\(src\)\}/)
  for (const name of ['card', 'pdp', 'cartPanel']) assert.doesNotMatch(files[name], /<img /, name)
  assert.match(files.cardCss, /\.product-card__media:empty \{/)
  assert.match(files.pdpCss, /\.pdp-gallery__main:empty \{/)
})

test('ProductCard keeps its locked behaviour: links to the PDP, no quick add, server stock line', () => {
  assert.equal(files.card.match(/to=\{`\/product\/\$\{slug\}`\}/g).length, 2)
  assert.doesNotMatch(files.card, /onClick|useCart|Modal|[Qq]uick/)
  assert.match(files.card, /const STOCK_LINE = \{ out_of_stock: 'Sold out', low_stock: 'Only a few left' \}/)
  assert.match(files.card, /className="product-card__stock"/)
})

test('PDP loading keeps the page structure; 404 and failure states stay distinct and safe', () => {
  const loading = files.pdp.slice(files.pdp.indexOf("if (request.status === 'loading') {"), files.pdp.indexOf('// Unknown, Draft'))
  assert.match(loading, /<article className="pdp" aria-busy="true">/)
  assert.match(loading, /role="status">Loading product…/)
  assert.match(loading, /<BackButton \/>/)
  assert.match(loading, /className="pdp-gallery__main">\s*<Skeleton variant="block" className="skeleton--fill" \/>/)
  assert.doesNotMatch(loading, /request\.data|product\./)
  assert.match(files.pdp, /\[404, 422\]\.includes\(request\.error\?\.status\)[\s\S]*Product not found/)
  assert.match(files.pdp, /This product couldn’t be loaded<\/h1>\s*<p className="text-muted" role="alert">/)
  assert.match(files.pdpCss, /\.pdp \.pdp-skeleton-buy \{[\s\S]*height: var\(--control-height\)/)
  assert.match(files.pdpCss, /\.pdp-gallery__main \{[\s\S]*aspect-ratio: 4 \/ 5/)
})

test('option selection: disabled until purchasable, screen-reader hint only, no inline option error', () => {
  assert.match(files.pdp, /disabled=\{!purchase\.canAdd\}/)
  assert.match(files.pdp, /<p className="visually-hidden" role="status">\s*\{purchase\.hint\}/)
  assert.doesNotMatch(`${files.purchase}\n${files.options}`, /\(required\)|is-missing|attempted/)
  assert.doesNotMatch(files.options, /disabled=\{state === 'soldout'\}/)
  assert.match(files.options, /', sold out' : ', unavailable with your other choices'/)
  assert.match(files.options, /<legend className="option-group__legend">/)
  assert.match(files.pdp, /<Price price=\{purchase\.variant\.price\} \/>/)
  assert.match(files.pdp, /show=\{purchase\.variant \? variantImageIndex\(product, purchase\.variant\) : 0\}/)
})

test('quantity and cart steppers cap at the latest known available quantity and mark their limits', () => {
  assert.match(files.pdp, /max=\{Math\.max\(purchase\.ceiling, 1\)\}/)
  assert.match(files.purchase, /lineMax\(variant\.availableQuantity\) - inCart/)
  assert.match(files.cartPanel, /max=\{lineMax\(item\.availableQuantity\)\}/)
  assert.match(files.stepper, /aria-disabled=\{atMin\}[\s\S]*aria-disabled=\{atMax\}/)
  assert.match(files.stepper, /aria-label=\{`Decrease \$\{/)
})

test('Cart KD always shows its section, quietly empty without stand-ins', () => {
  assert.doesNotMatch(files.cartPanel, /if \(picks\.length === 0\) return null/)
  assert.match(files.cartPanel, /<section className="cart-recs" aria-labelledby=\{titleId\} aria-busy=\{!known \|\| undefined\}>/)
  assert.match(files.cartPanel, /known && <p className="text-muted">No recommendations right now\.<\/p>/)
  assert.match(files.cartPanel, /kdRecommendations\(data\?\.products \?\? \[\], inCart\)\.slice\(0, 3\)/)
})

test('placeholders respect reduced motion and fill their slot exactly', () => {
  assert.match(files.baseCss, /@media \(prefers-reduced-motion: reduce\) \{\s*\.loading-indicator__mark,\s*\.skeleton \{\s*animation: none;/)
  assert.match(files.baseCss, /\.skeleton--fill \{\s*width: 100%;\s*height: 100%;/)
  assert.match(files.cardCss, /\.product-card \.product-card__skeleton-add \{[\s\S]*height: var\(--control-height\)/)
})

test('a sold-out PDP says Sold out in its stock line, like the card, not only with a disabled button', () => {
  assert.match(files.pdp, /product\.stockState === 'out_of_stock' \? \(\s*<p className="pdp-stock">Sold out<\/p>/)
  assert.match(files.pdp, /product\.stockState === 'low_stock' && <p className="pdp-stock">Only a few left<\/p>/)
})

test('the phone header centres the logo between the menu (start) and cart (end), search on row 2', async () => {
  const css = await readFile(new URL('../../src/components/storefront/storefront-shell.css', import.meta.url), 'utf8')
  const phone = css.slice(css.indexOf('@media (max-width: 48rem)'))
  assert.match(phone, /\.sf-header__bar \{\s*display: grid;\s*grid-template-columns: 1fr auto 1fr;/)
  assert.match(phone, /\.sf-menu-button \{\s*justify-self: start;/)
  assert.match(phone, /\.sf-header__bar \.sf-actions \{\s*justify-self: end;/)
  assert.match(phone, /\.sf-search-row \{\s*grid-column: 1 \/ -1;/)
})
