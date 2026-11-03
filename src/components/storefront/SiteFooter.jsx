import { Link } from 'react-router-dom'
import { publishedPolicies, usePublicStorefront } from '../../api/store-content.js'
import { STOREFRONT_COPY } from '../../data/mock-store.js'
import { INSTAGRAM_URL } from '../../data/navigation.js'
import logoUrl from '../../assets/special-finds-logo.png'

const CURRENT_YEAR = new Date().getFullYear()

function SiteFooter() {
  const storefront = usePublicStorefront()
  const { supportEmail, businessPhone, instagramUrl } = storefront.data?.settings ?? {}
  const policies = publishedPolicies(storefront)
  const { tagline, contactText } = STOREFRONT_COPY
  return (
    <footer className="sf-footer">
      <div className="container">
        <div className="sf-footer__grid">
          <div>
            <img
              className="sf-brand__logo"
              src={logoUrl}
              alt="Special Finds"
              width="1200"
              height="286"
            />
            <p className="text-muted">{tagline}</p>
          </div>

          <div>
            <h2 className="sf-footer__heading">Shop</h2>
            <ul className="sf-footer__list">
              <li>
                <Link to="/shop">Shop</Link>
              </li>
              <li>
                <Link to="/shop">Categories</Link>
              </li>
              <li>
                <Link to="/track-order">Track Order</Link>
              </li>
            </ul>
          </div>

          <div>
            <h2 className="sf-footer__heading">Contact</h2>
            <ul className="sf-footer__list">
              {supportEmail && <li><a href={`mailto:${supportEmail}`}>{supportEmail}</a></li>}
              {businessPhone && <li><a href={`tel:${businessPhone}`}>{businessPhone}</a></li>}
              {!supportEmail && !businessPhone && <li className="text-muted">{contactText}</li>}
            </ul>
          </div>

          <div>
            <h2 className="sf-footer__heading">Follow</h2>
            <ul className="sf-footer__list">
              <li>
                <a
                  href={instagramUrl || INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Instagram
                  <span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              </li>
            </ul>
          </div>

          {policies.length > 0 && <div>
            <h2 className="sf-footer__heading">Policies</h2>
            <ul className="sf-footer__list">
              {policies.map((policy) => <li key={policy.key}><Link to={`/policies/${policy.slug}`}>{policy.name}</Link></li>)}
            </ul>
          </div>}
        </div>
        <p className="sf-footer__bottom">
          © {CURRENT_YEAR} Special Finds
        </p>
      </div>
    </footer>
  )
}

export default SiteFooter
