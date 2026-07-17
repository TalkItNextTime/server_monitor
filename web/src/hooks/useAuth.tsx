import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, setUnauthorizedHandler } from '../api/client'
import { isAPIError } from '../api/errors'

type AuthContextValue = {
  initialized: boolean | null
  authenticated: boolean
  expiresAt: string | null
  loading: boolean
  refresh: () => Promise<void>
  login: (password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [bootstrapped, setBootstrapped] = useState(false)

  const statusQuery = useQuery({
    queryKey: ['auth', 'status'],
    queryFn: ({ signal }) => api.authStatus(signal),
    staleTime: 30_000,
    retry: 1,
  })

  const sessionQuery = useQuery({
    queryKey: ['auth', 'session'],
    queryFn: ({ signal }) => api.session(signal),
    staleTime: 15_000,
    retry: false,
  })

  useEffect(() => {
    setUnauthorizedHandler(() => {
      qc.setQueryData(['auth', 'session'], { authenticated: false })
      if (window.location.pathname !== '/admin/login') {
        window.location.assign('/admin/login')
      }
    })
    return () => setUnauthorizedHandler(null)
  }, [qc])

  useEffect(() => {
    if (!statusQuery.isLoading && !sessionQuery.isLoading) {
      setBootstrapped(true)
    }
  }, [statusQuery.isLoading, sessionQuery.isLoading])

  const refresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['auth', 'status'] }),
      qc.invalidateQueries({ queryKey: ['auth', 'session'] }),
    ])
  }, [qc])

  const login = useCallback(
    async (password: string) => {
      await api.login(password)
      await qc.invalidateQueries({ queryKey: ['auth', 'session'] })
      await qc.invalidateQueries({ queryKey: ['auth', 'status'] })
    },
    [qc],
  )

  const logout = useCallback(async () => {
    try {
      await api.logout()
    } catch (err) {
      if (!isAPIError(err) || (!err.isUnauthorized && !err.isForbidden)) {
        throw err
      }
    } finally {
      qc.setQueryData(['auth', 'session'], { authenticated: false })
      await qc.invalidateQueries({ queryKey: ['auth'] })
    }
  }, [qc])

  const value = useMemo<AuthContextValue>(
    () => ({
      initialized: statusQuery.data?.initialized ?? null,
      authenticated: sessionQuery.data?.authenticated === true,
      expiresAt: sessionQuery.data?.expires_at ?? null,
      loading: !bootstrapped,
      refresh,
      login,
      logout,
    }),
    [
      statusQuery.data?.initialized,
      sessionQuery.data?.authenticated,
      sessionQuery.data?.expires_at,
      bootstrapped,
      refresh,
      login,
      logout,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth requires AuthProvider')
  return ctx
}
