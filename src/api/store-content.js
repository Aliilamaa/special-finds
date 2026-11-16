import { useEffect, useSyncExternalStore } from 'react'
import { centsToDollarInput } from '../utils/money-input.js'
import { apiRequest } from './client.js'

export const POLICIES = Object.freeze([
  { key: 'delivery', section: 'delivery_policy', slug: 'delivery', name: 'Delivery policy' },
  { key: 'cancellationRefund', section: 'cancellation_refund_policy', slug: 'cancellation-and-refund', name: 'Cancellation and refund policy' },
  { key: 'privacy', section: 'privacy_policy', slug: 'privacy', name: 'Privacy policy' },
  { key: 'termsAndConditions', section: 'terms_and_conditions', slug: 'terms-and-conditions', name: 'Terms and conditions' },
])

export const publishedPolicies = ({ status, data } = {}) => status === 'ready' ? POLICIES.flatMap(({ key, slug }) => {
  const policy = data?.content?.policies?.[key]
  return policy?.publishedAt && policy.title && policy.body ? [{ key, slug, name: policy.title }] : []
}) : []

export const getStoreDetails = ({ signal } = {}) =>
  apiRequest('/admin/store-details', { signal }).then((result) => result.storeDetails)

export async function putStoreDetails(values) {
  const result = await apiRequest('/admin/store-details', { method: 'PUT', body: values })
  invalidatePublicStorefront()
  return result.storeDetails
}

export const getWebsiteContent = ({ signal } = {}) =>
  apiRequest('/admin/website-content', { signal }).then((result) => result.content)

export async function postWebsiteContent(section, values) {
  const result = await apiRequest(`/admin/website-content/${section}`, { method: 'POST', body: values })
  invalidatePublicStorefront()
  return result.content
}

export async function putHomepagePictures(pictures) {
  const result = await apiRequest('/admin/website-content/homepage-pictures', { method: 'PUT', body: { pictures } })
  invalidatePublicStorefront()
  return result.pictures
}

export const getPublicStorefront = () => apiRequest('/storefront', { authFailure: false })

let publicSnapshot = { status: 'idle', data: null, error: null }
let publicRequest = null
const publicListeners = new Set()
const notifyPublic = () => publicListeners.forEach((listener) => listener())
const setPublicSnapshot = (snapshot) => {
  publicSnapshot = snapshot
  notifyPublic()
}

export function invalidatePublicStorefront() {
  publicRequest = null
  setPublicSnapshot({ status: 'idle', data: null, error: null })
}

export function loadPublicStorefront({ force = false } = {}) {
  // A forced refresh (policy pages after navigation, or after admin edits)
  // must not join an older in-flight snapshot.
  if (publicRequest && !force) return publicRequest
  if (!force && publicSnapshot.status === 'ready') return Promise.resolve(publicSnapshot.data)
  setPublicSnapshot({ ...publicSnapshot, status: 'loading', error: null })
  const request = getPublicStorefront()
    .then((data) => {
      if (publicRequest === request) setPublicSnapshot({ status: 'ready', data, error: null })
      return data
    })
    .catch((error) => {
      if (publicRequest === request) setPublicSnapshot({ status: 'error', data: null, error })
      throw error
    })
    .finally(() => {
      if (publicRequest === request) publicRequest = null
    })
  publicRequest = request
  return publicRequest
}

export function usePublicStorefront() {
  const snapshot = useSyncExternalStore(
    (listener) => {
      publicListeners.add(listener)
      return () => publicListeners.delete(listener)
    },
    () => publicSnapshot,
  )
  useEffect(() => {
    if (snapshot.status === 'idle') loadPublicStorefront().catch(() => {})
  }, [snapshot.status])
  return snapshot
}

export function publicDeliverySettings(data) {
  const settings = data?.settings
  return {
    freeDelivery: settings?.freeDelivery ?? false,
    deliveryFeeInside: centsToDollarInput(settings?.deliveryFeeInsideCents),
    deliveryFeeOutside: centsToDollarInput(settings?.deliveryFeeOutsideCents),
    checkoutPaused: settings?.checkoutPaused === true,
  }
}
