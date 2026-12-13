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
    console.warn('TDM Android back navigation could not be initialized:', error);
  });

  const showNotificationPrompt = () => {
    window.TDMNativePush?.showFirstLaunchPrompt?.();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', showNotificationPrompt, { once: true });
  } else {
    window.setTimeout(showNotificationPrompt, 700);
  }

  document.documentElement.style.overscrollBehaviorY = 'contain';
  document.documentElement.style.webkitTapHighlightColor = 'transparent';
}
