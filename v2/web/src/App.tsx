/**
 * Main Application
 */
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RouterProvider,
  createRouter,
  createRootRoute,
  createRoute,
  redirect,
  Outlet,
} from '@tanstack/react-router';
import { useAuthStore } from './stores';
import { Layout } from './components/layout';
import {
  LoginPage,
  DashboardPage,
  DNSRecordsPage,
  ProvidersPage,
  TunnelsPage,
  WebhooksPage,
  SettingsPage,
  LogsPage,
  UsersPage,
  ProfilePage,
  ApiDocsPage,
} from './pages';
import { NextLayout } from './next/NextLayout';
import { NextLogin } from './next/NextLogin';
import { NextHostnames } from './next/NextHostnames';

// Create query client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60, // 1 minute
      retry: 1,
    },
  },
});

// Auth check helper
const requireAuth = () => {
  const { isAuthenticated, authMode } = useAuthStore.getState();
  if (authMode === 'none') return; // Auth disabled — allow all
  if (!isAuthenticated) {
    throw redirect({ to: '/login' });
  }
};

const requireGuest = () => {
  const { isAuthenticated, authMode } = useAuthStore.getState();
  if (authMode === 'none') {
    throw redirect({ to: '/' }); // No login page when auth disabled
  }
  // In OIDC mode, allow login page (user needs to click SSO button)
  if (authMode === 'oidc') {
    if (isAuthenticated) {
      throw redirect({ to: '/' });
    }
    return; // Allow access to login page
  }
  if (isAuthenticated) {
    throw redirect({ to: '/' });
  }
};

const requireAdmin = () => {
  const { isAuthenticated, user, authMode } = useAuthStore.getState();
  if (authMode === 'none') return; // Auth disabled — all are admin
  if (!isAuthenticated) {
    throw redirect({ to: '/login' });
  }
  if (user?.role !== 'admin') {
    throw redirect({ to: '/' });
  }
};

// The new UI at /next uses its own sign-in page
const requireAuthNext = () => {
  const { isAuthenticated, authMode } = useAuthStore.getState();
  if (authMode === 'none') return;
  if (!isAuthenticated) {
    throw redirect({ to: '/next/login' });
  }
};

const requireGuestNext = () => {
  const { isAuthenticated, authMode } = useAuthStore.getState();
  if (authMode === 'none' || isAuthenticated) {
    throw redirect({ to: '/next' });
  }
};

// Define routes
const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: requireGuest,
  component: LoginPage,
});

const layoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'layout',
  beforeLoad: requireAuth,
  component: Layout,
});

const dashboardRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/',
  component: DashboardPage,
});

const dnsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/dns',
  component: DNSRecordsPage,
});

const providersRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/providers',
  component: ProvidersPage,
});

const tunnelsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/tunnels',
  component: TunnelsPage,
});

const webhooksRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/webhooks',
  component: WebhooksPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/settings',
  component: SettingsPage,
});

const logsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/logs',
  beforeLoad: requireAdmin,
  component: LogsPage,
});

const usersRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/users',
  beforeLoad: requireAdmin,
  component: UsersPage,
});

const profileRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/profile',
  component: ProfilePage,
});

const apiDocsRoute = createRoute({
  getParentRoute: () => layoutRoute,
  path: '/api-docs',
  component: ApiDocsPage,
});

// New UI, built beside the current one until it replaces it
const nextLoginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/next/login',
  beforeLoad: requireGuestNext,
  component: NextLogin,
});

const nextLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'next',
  beforeLoad: requireAuthNext,
  component: NextLayout,
});

const nextHostnamesRoute = createRoute({
  getParentRoute: () => nextLayoutRoute,
  path: '/next',
  component: NextHostnames,
});

// Create route tree
const routeTree = rootRoute.addChildren([
  loginRoute,
  nextLoginRoute,
  nextLayoutRoute.addChildren([nextHostnamesRoute]),
  layoutRoute.addChildren([
    dashboardRoute,
    dnsRoute,
    providersRoute,
    tunnelsRoute,
    webhooksRoute,
    settingsRoute,
    logsRoute,
    usersRoute,
    profileRoute,
    apiDocsRoute,
  ]),
]);

// Create router
const router = createRouter({ routeTree });

// Type safety for router
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

// Auth listener component — blocks rendering until initial auth state is resolved
function AuthListener({ onReady }: { onReady: () => void }) {
  const { checkAuth, checkAuthMode, isAuthenticated, authMode, authModeLoaded } = useAuthStore();

  useEffect(() => {
    // Always check auth mode first
    checkAuthMode();
  }, [checkAuthMode]);

  useEffect(() => {
    if (!authModeLoaded) return;

    if (authMode === 'oidc') {
      // OIDC: always try checkAuth — cookie may have been set by callback redirect
      checkAuth().finally(onReady);
    } else if (authMode !== 'none' && isAuthenticated) {
      // Local: verify JWT if we think we're authenticated
      checkAuth().finally(onReady);
    } else {
      onReady();
    }
  }, [checkAuth, authMode, authModeLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Listen for logout events
    const handleLogout = () => {
      const { authMode } = useAuthStore.getState();
      if (authMode !== 'none') {
        const inNext = window.location.pathname === '/next' || window.location.pathname.startsWith('/next/');
        router.navigate({ to: inNext ? '/next/login' : '/login' });
      }
    };

    window.addEventListener('auth:logout', handleLogout);
    return () => window.removeEventListener('auth:logout', handleLogout);
  }, []);

  return null;
}

// Main App component
export function App() {
  const [ready, setReady] = useState(false);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthListener onReady={() => setReady(true)} />
      {ready ? <RouterProvider router={router} /> : null}
    </QueryClientProvider>
  );
}

export default App;
