import kdSignatureUrl from '../../assets/kd-signature.png'
import './signature-heading.css'

/**
 * The storefront's signature heading: words in kd's script and signature
 * colour (the Home section titles). With `kd`, it opens with kd's own
 * signature artwork ("KD Recommendations", the cart's "KD would recommend");
 * the artwork's alt keeps the heading's name readable. Size comes from where
 * it is used.
 */
function SignatureHeading({ as: Tag = 'h2', kd = false, className = '', children, ...props }) {
  return (
    <Tag {...props} className={`signature-heading ${className}`.trim()}>
      {kd && (
        <>
          <img
            className="signature-heading__kd"
            src={kdSignatureUrl}
            alt="KD"
            width="155"
            height="119"
          />{' '}
        </>
      )}
      {children}
    </Tag>
  )
}

export default SignatureHeading
