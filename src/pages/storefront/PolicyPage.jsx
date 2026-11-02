import { useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { POLICIES, loadPublicStorefront, usePublicStorefront } from '../../api/store-content.js'
import { LoadingIndicator, RetryNotice } from '../../components/common/Feedback.jsx'
import SignatureHeading from '../../components/storefront/SignatureHeading.jsx'
import NotFoundPage from '../NotFoundPage.jsx'
import './policy.css'

export default function PolicyPage() {
  const { slug } = useParams()
  const policy = POLICIES.find((item) => item.slug === slug)
  const { status, data } = usePublicStorefront()

  // Read again on entry, including when the shell's data was loaded before a new publication.
  useEffect(() => {
    if (policy) loadPublicStorefront({ force: true }).catch(() => {})
  }, [policy])

  if (!policy) return <NotFoundPage />
  const current = data?.content.policies[policy.key]
  const published = current?.publishedAt && current.title && current.body

  return <article className="policy-page" aria-busy={status === 'idle' || status === 'loading'}>
    <SignatureHeading as="h1">{status === 'ready' && published ? current.title : policy.name}</SignatureHeading>
    {status === 'idle' || status === 'loading'
      ? <LoadingIndicator label="Loading policy…" />
      : status === 'error'
        ? <RetryNotice title="This policy couldn’t be loaded." onRetry={() => loadPublicStorefront({ force: true }).catch(() => {})} />
        : published
          ? <div className="policy-page__body" dir="auto">{current.body}</div>
          : <p role="status">This policy has not been published yet. Please check back later.</p>}
  </article>
}
