import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiRequest, setUnauthorizedHandler } from '../api/client.js'
import { AuthContext, useAuth } from './auth-context.js'
import { authCheckStatus } from './helpers.js'

const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please sign in again.'

export function AuthProvider({ children }) {
  const [status, setStatus] = useState('checking')
  const [admin, setAdmin] = useState(null)
  const [notice, setNotice] = useState('')

  const checkSession = useCallback(async (signal) => {
    setStatus('checking')
    try {
      const { admin: identity } = await apiRequest('/auth/me', { signal, authFailure: false })
      setAdmin(identity)
      setNotice('')
      setStatus('authenticated')
    } catch (error) {
      if (error.name === 'AbortError') return
      setAdmin(null)
      setStatus(authCheckStatus(error))
    }
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAdmin(null)
      setNotice(SESSION_EXPIRED_MESSAGE)
      setStatus('unauthenticated')
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/auth/me', { signal: controller.signal, authFailure: false })
      .then(({ admin: identity }) => {
        setAdmin(identity)
        setNotice('')
        setStatus('authenticated')
      })
      .catch((error) => {
        if (error.name === 'AbortError') return
        setAdmin(null)
        setStatus(authCheckStatus(error))
      })
    return () => controller.abort()
  }, [])

  const value = useMemo(() => ({
    status,
    admin,
    notice,
    retrySession: checkSession,
    async signIn(credentials) {
      const result = await apiRequest('/auth/login', {
        method: 'POST',
        body: credentials,
        authFailure: false,
      })
      setAdmin(result.admin)
      setNotice('')
      setStatus('authenticated')
      return result.admin
    },
    async signOut() {
      try {
        await apiRequest('/auth/logout', { method: 'POST', body: {}, authFailure: false })
      } finally {
        setAdmin(null)
        setNotice('')
        setStatus('unauthenticated')
      }
    },
    // Ends every session of this Admin, this one included (B2.1 logout-all); a failure stays with the caller.
    async signOutEverywhere() {
      await apiRequest('/auth/logout-all', { method: 'POST', body: {}, authFailure: false })
      setAdmin(null)
      setNotice('You were signed out on every device.')
      setStatus('unauthenticated')
    },
    updateIdentity(identity) {
      setAdmin(identity)
    },
  }), [admin, checkSession, notice, status])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function AdminAuthLoading() {
  return (
    <main className="admin-auth-loading" aria-busy="true">
      <span className="admin-auth-loading__indicator" aria-hidden="true" />
      <p role="status">Checking Admin session…</p>
    </main>
  )
}

export function AdminAuthUnavailable() {
  const { retrySession } = useAuth()
  return (
    <main className="admin-auth-loading">
      <section className="admin-auth-message" aria-labelledby="admin-auth-unavailable-title">
        <h1 id="admin-auth-unavailable-title">Admin is temporarily unavailable</h1>
        <p className="text-muted">Check your connection and try again.</p>
        <button className="button button--secondary" type="button" onClick={() => retrySession()}>
          Try again
        </button>
      </section>
    </main>
  )
}
