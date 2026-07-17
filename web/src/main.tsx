import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from './theme/theme'
import { SiteThemeProvider } from './theme/siteTheme'
import { AppBackground } from './components/AppBackground'
import { AuthProvider } from './hooks/useAuth'
import App from './App'
import './styles/tokens.css'
import './styles/app.css'
import './styles/siteTheme.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ThemeProvider>
          <SiteThemeProvider>
            <AuthProvider>
              <AppBackground />
              <App />
            </AuthProvider>
          </SiteThemeProvider>
        </ThemeProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
