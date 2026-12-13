import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';

if (Capacitor.isNativePlatform()) {
  StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
  StatusBar.setBackgroundColor({ color: '#F97316' }).catch(() => {});
  StatusBar.setStyle({ style: Style.Dark }).catch(() => {});

  const hideLaunchScreen = () => {
    SplashScreen.hide({ fadeOutDuration: 200 }).catch(() => {});
  };

  if (document.readyState === 'complete') {
    hideLaunchScreen();
  } else {
    window.addEventListener('load', hideLaunchScreen, { once: true });
    window.setTimeout(hideLaunchScreen, 5000);
  }

  // Register an already-authorized user's FCM token
  // whenever the native app starts.
  async function registerExistingCustomer() {
    try {
      const getClient =
        window.tdmGetSupabaseClient ||
        window.tdmAuthClient;

      if (typeof getClient !== 'function') return;

      if (!window.TDMNativePush?.registerAfterLogin) return;

      const client = getClient();

      const { data, error } = await client.auth.getSession();

      if (error) throw error;

      if (data.session?.user) {
        await window.TDMNativePush.registerAfterLogin(client);
      }
    } catch (error) {
      console.warn(
        'TDM startup push registration failed:',
        error
      );
    }
  }

  // Run after the page integrations have initialized.
  window.addEventListener('load', () => {
    window.setTimeout(registerExistingCustomer, 1000);
  }, { once: true });

  // Also retry registration after a successful sign-in.
  try {
    const getClient =
      window.tdmGetSupabaseClient ||
      window.tdmAuthClient;

    if (typeof getClient === 'function') {
      const client = getClient();

      client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_IN' && session?.user) {
          window.setTimeout(registerExistingCustomer, 500);
        }
      });
    }
  } catch (error) {
    console.warn('TDM auth notification listener:', error);
  }

  const showNotificationPrompt = () => {
    window.TDMNativePush?.showFirstLaunchPrompt?.();
  };

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      showNotificationPrompt,
      { once: true }
    );
  } else {
    window.setTimeout(showNotificationPrompt, 700);
  }

  App.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack && window.history.length > 1) {
      window.history.back();
      return;
    }

    const path = window.location.pathname;
    const isHome = path === '/' || path.endsWith('/index.html');

    if (!isHome) {
      window.location.href = './index.html';
      return;
    }

    App.exitApp();
  }).catch(error => {
    console.warn('TDM Android back navigation:', error);
  });

  document.documentElement.style.overscrollBehaviorY = 'contain';
  document.documentElement.style.webkitTapHighlightColor = 'transparent';
}
