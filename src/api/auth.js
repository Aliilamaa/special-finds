import { apiRequest } from './client.js'

export const getAdminAccount = ({ signal } = {}) =>
  apiRequest('/admin/account', { signal }).then((result) => result.admin)

export const putAdminAccount = (values) =>
  apiRequest('/admin/account', { method: 'PUT', body: values }).then((result) => result.admin)

export const requestPasswordReset = (email) =>
  apiRequest('/auth/forgot-password', { method: 'POST', body: { email }, authFailure: false })

export const resetPassword = (token, password) =>
  apiRequest('/auth/reset-password', { method: 'POST', body: { token, password }, authFailure: false })

// The Overview's security card (security sweep B6.4).
export const getSecuritySummary = ({ signal } = {}) => apiRequest('/admin/security', { signal })
