import { Capacitor } from '@capacitor/core';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';

let tokenListenerRegistered = false;
let tokenRegistrationInProgress = false;

const FIRST_LAUNCH_PROMPT_KEY =
  'tdm_native_notification_prompt_choice_v1';

// --------------------------------------------------
// GET THE EXISTING SUPABASE CLIENT
// --------------------------------------------------

function getSupabaseClient() {
  try {
    if (typeof window.tdmGetSupabaseClient === 'function') {
      const client = window.tdmGetSupabaseClient();
      if (client?.auth && client?.functions) return client;
    }

    if (typeof window.tdmAuthClient === 'function') {
      const client = window.tdmAuthClient();
      if (client?.auth && client?.functions) return client;
    }

    if (
      window.tdmAuthClient?.auth &&
      window.tdmAuthClient?.functions
    ) {
      return window.tdmAuthClient;
    }

  } catch (error) {
    console.warn('TDM: Could not obtain Supabase client:', error);
  }

  return null;
}

// --------------------------------------------------
// SAVE FIREBASE DEVICE TOKEN TO SUPABASE
// --------------------------------------------------

async function saveNativeToken(token, client) {
  if (!Capacitor.isNativePlatform()) return false;

  if (!token || typeof token !== 'string') {
    console.warn('TDM push: Firebase returned an invalid token.');
    return false;
  }

  if (!client?.auth || !client?.functions) {
    console.warn('TDM push: Supabase client unavailable.');
    return false;
  }

  const {
    data: sessionData,
    error: sessionError
  } = await client.auth.getSession();

  if (sessionError) {
    throw sessionError;
  }

  if (!sessionData?.session?.user) {
    console.warn(
      'TDM push: Customer is not authenticated. Registration pending login.'
    );
    return false;
  }

  const platform = Capacitor.getPlatform();

  if (!['android', 'ios'].includes(platform)) {
    console.warn('TDM push: Unsupported native platform:', platform);
    return false;
  }

  const {
    data,
    error: saveError
  } = await client.functions.invoke(
    'register-native-push-token',
    {
      body: {
        token,
        platform
      }
    }
  );

  if (saveError) {
    console.error(
      'TDM push: Supabase token registration failed:',
      saveError.message,
      saveError.context
    );

    throw saveError;
  }

  if (!data?.success) {
    throw new Error(
      data?.error || 'Supabase did not confirm device registration.'
    );
  }

  console.log(
    'TDM push: Device token successfully registered.',
    {
      platform,
      userId: sessionData.session.user.id
    }
  );

  return true;
}

// --------------------------------------------------
// HANDLE FIREBASE TOKEN REFRESH
// --------------------------------------------------

async function setupTokenListener() {
  if (!Capacitor.isNativePlatform()) return;

  if (tokenListenerRegistered) return;

  try {
    await FirebaseMessaging.addListener(
      'tokenReceived',
      async event => {
        try {
          if (!event?.token) {
            console.warn('TDM push: Empty refreshed Firebase token.');
            return;
          }

          const client = getSupabaseClient();

          if (!client) {
            console.warn(
              'TDM push: Supabase unavailable during token refresh.'
            );
            return;
          }

          await saveNativeToken(event.token, client);

        } catch (error) {
          console.error(
            'TDM push: Token refresh registration failed:',
            error
          );
        }
      }
    );

    tokenListenerRegistered = true;

    console.log('TDM push: Firebase token listener registered.');

  } catch (error) {
    console.error(
      'TDM push: Could not install Firebase token listener:',
      error
    );
  }
}

// --------------------------------------------------
// OPEN THE PRODUCT WHEN A NATIVE PUSH IS TAPPED
// --------------------------------------------------

let notificationActionListenerRegistered = false;

async function setupNotificationActionListener() {
  if (!Capacitor.isNativePlatform()) return;
  if (notificationActionListenerRegistered) return;

  try {
    await FirebaseMessaging.addListener(
      'notificationActionPerformed',
      async event => {
        try {
          const payload = event?.notification?.data || {};
          const rawUrl =
            payload.url ||
            payload.product_url ||
            payload.target_url ||
            '';

          const productId =
            payload.product_id ||
            payload.productId ||
            '';

          let target;

          if (rawUrl) {
            const parsed = new URL(rawUrl, 'https://www.tdmmanufacturing.com/');
            const allowedHosts = [
              'www.tdmmanufacturing.com',
              'tdmmanufacturing.com'
            ];

            if (!allowedHosts.includes(parsed.hostname)) {
              console.warn('TDM push: Ignoring untrusted notification URL.');
              return;
            }

            // Use the site's actual product query parameter. If the backend
            // supplies product_id separately, it takes precedence.
            const idFromUrl = parsed.searchParams.get('product');
            const finalProductId = productId || idFromUrl;

            if (finalProductId) {
              target = new URL('product.html', window.location.href);
              target.searchParams.set('product', finalProductId);
              target.searchParams.set('addToCart', '1');
            } else {
              target = parsed;
            }
          } else if (productId) {
            target = new URL('product.html', window.location.href);
            target.searchParams.set('product', productId);
            target.searchParams.set('addToCart', '1');
          } else {
            console.warn('TDM push: Notification has no product URL or ID.');
            return;
          }

          window.location.assign(target.toString());
        } catch (error) {
          console.error('TDM push: Could not open tapped notification:', error);
        }
      }
    );

    notificationActionListenerRegistered = true;
    console.log('TDM push: Notification tap listener registered.');
  } catch (error) {
    console.error('TDM push: Could not register notification tap listener:', error);
  }
}

// --------------------------------------------------
// REGISTER EXISTING AUTHENTICATED CUSTOMER
// --------------------------------------------------

async function registerAfterLogin(client = null) {
  if (!Capacitor.isNativePlatform()) {
    return { skipped: true };
  }

  if (tokenRegistrationInProgress) {
    return { registered: false, pending: true };
  }

  tokenRegistrationInProgress = true;

  try {
    const supabase = client || getSupabaseClient();

    if (!supabase) {
      console.warn('TDM push: Supabase client not ready.');

      return {
        registered: false,
        pendingLogin: true,
        reason: 'Supabase client unavailable'
      };
    }

    const {
      data: sessionData,
      error: sessionError
    } = await supabase.auth.getSession();

    if (sessionError) throw sessionError;

    if (!sessionData?.session?.user) {
      return {
        registered: false,
        pendingLogin: true
      };
    }

    const permission =
      await FirebaseMessaging.checkPermissions();

    if (permission.receive !== 'granted') {
      return {
        registered: false,
        permission: permission.receive
      };
    }

    await setupTokenListener();

    const result = await FirebaseMessaging.getToken();

    if (!result?.token) {
      throw new Error('Firebase did not return a device token.');
    }

    const registered = await saveNativeToken(
      result.token,
      supabase
    );

    return {
      registered,
      pendingLogin: !registered,
      permission: 'granted'
    };

  } catch (error) {
    console.error(
      'TDM push: Automatic device registration failed:',
      error
    );

    return {
      registered: false,
      error: error?.message || String(error)
    };

  } finally {
    tokenRegistrationInProgress = false;
  }
}

// --------------------------------------------------
// REQUEST PERMISSION FROM FIRST-LAUNCH POPUP
// --------------------------------------------------

async function enableFromPopup() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('This is not a native TDM app.');
  }

  try {
    let permission =
      await FirebaseMessaging.checkPermissions();

    if (permission.receive !== 'granted') {
      permission =
        await FirebaseMessaging.requestPermissions();
    }

    if (permission.receive !== 'granted') {
      return {
        permission: permission.receive,
        registered: false
      };
    }

    await setupTokenListener();

    const result = await FirebaseMessaging.getToken();

    if (!result?.token) {
      throw new Error('Firebase failed to generate a device token.');
    }

    const client = getSupabaseClient();

    let registered = false;

    if (client) {
      registered = await saveNativeToken(
        result.token,
        client
      );
    }

    console.log('TDM push: Permission result:', {
      permission: 'granted',
      registered
    });

    return {
      permission: 'granted',
      registered,
      pendingLogin: !registered
    };

  } catch (error) {
    console.error(
      'TDM push: Notification permission failed:',
      error
    );

    throw error;
  }
}

// --------------------------------------------------
// FIRST-LAUNCH NOTIFICATION POPUP
// --------------------------------------------------

function showFirstLaunchPrompt() {
  if (!Capacitor.isNativePlatform()) return;

  if (
    localStorage.getItem(FIRST_LAUNCH_PROMPT_KEY)
  ) {
    return;
  }

  if (
    document.getElementById('tdmNativeNotificationPrompt')
  ) {
    return;
  }

  const style = document.createElement('style');

  style.id = 'tdmNativeNotificationPromptStyle';

  style.textContent = `
    #tdmNativeNotificationPrompt {
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 22px;
      background: rgba(17,24,39,.66);
      font-family: Arial,sans-serif;
    }

    #tdmNativeNotificationPrompt .tdm-native-prompt-card {
      width: min(390px,100%);
      padding: 27px 22px;
      border-radius: 24px;
      background: #fff;
      color: #1f2937;
      text-align: center;
      box-shadow: 0 20px 60px rgba(0,0,0,.3);
    }

    #tdmNativeNotificationPrompt h2 {
      margin: 0 0 10px;
      font-size: 23px;
    }

    #tdmNativeNotificationPrompt p {
      margin: 0 0 20px;
      color: #6b7280;
      line-height: 1.55;
    }

    #tdmNativeNotificationPrompt button {
      width: 100%;
      padding: 14px;
      border: 0;
      border-radius: 13px;
      font-size: 16px;
      font-weight: 800;
    }

    #tdmNativeNotificationPrompt button:disabled {
      opacity: .6;
    }

    #tdmNativeNotificationPrompt .allow {
      background: #f97316;
      color: #fff;
    }

    #tdmNativeNotificationPrompt .reject {
      margin-top: 10px;
      background: #fff7ed;
      color: #9a3412;
    }

    #tdmNativeNotificationPrompt .message {
      margin-top: 12px;
      color: #9a3412;
      font-size: 13px;
      line-height: 1.4;
    }
  `;

  if (!document.getElementById(style.id)) {
    document.head.appendChild(style);
  }

  const prompt = document.createElement('div');

  prompt.id = 'tdmNativeNotificationPrompt';

  prompt.innerHTML = `
    <section
      class="tdm-native-prompt-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tdmNativePromptTitle"
    >
      <div
        aria-hidden="true"
        style="font-size:42px;margin-bottom:12px"
      >🔔</div>

      <h2 id="tdmNativePromptTitle">
        Stay updated with TDM
      </h2>

      <p>
        Allow notifications for important updates about
        your orders, payments, products and services.
      </p>

      <button class="allow" type="button">
        Allow notifications
      </button>

      <button class="reject" type="button">
        Not now
      </button>

      <div
        class="message"
        role="status"
        aria-live="polite"
      ></div>
    </section>
  `;

  document.body.appendChild(prompt);

  const allow = prompt.querySelector('.allow');
  const reject = prompt.querySelector('.reject');
  const message = prompt.querySelector('.message');

  reject.addEventListener('click', () => {
    localStorage.setItem(
      FIRST_LAUNCH_PROMPT_KEY,
      'declined'
    );

    prompt.remove();
  });

  allow.addEventListener('click', async () => {
    allow.disabled = true;
    reject.disabled = true;

    message.textContent =
      'Requesting notification permission...';

    try {
      const result = await enableFromPopup();

      if (result.permission !== 'granted') {
        localStorage.setItem(
          FIRST_LAUNCH_PROMPT_KEY,
          'declined'
        );

        message.textContent =
          'Notifications were not enabled. You can enable them later in Android settings.';

        window.setTimeout(() => prompt.remove(), 1800);

        return;
      }

      localStorage.setItem(
        FIRST_LAUNCH_PROMPT_KEY,
        'enabled'
      );

      if (result.registered) {
        message.textContent =
          'Notifications enabled successfully.';
      } else {
        message.textContent =
          'Notifications enabled. Device registration will finish when you sign in.';
      }

      window.setTimeout(() => prompt.remove(), 1500);

    } catch (error) {
      message.textContent =
        error?.message ||
        'Could not enable notifications. Please try again.';

      allow.disabled = false;
      reject.disabled = false;
    }
  });
}

// --------------------------------------------------
// RETRY REGISTRATION WHEN AUTHENTICATION CHANGES
// --------------------------------------------------

let authListenerRegistered = false;

function setupAuthListener() {
  if (authListenerRegistered) return;

  const client = getSupabaseClient();

  if (!client) return;

  authListenerRegistered = true;

  client.auth.onAuthStateChange((event, session) => {
    if (
      event === 'SIGNED_IN' &&
      session?.user
    ) {
      window.setTimeout(() => {
        registerAfterLogin(client);
      }, 500);
    }
  });
}

// --------------------------------------------------
// STARTUP INITIALIZATION
// --------------------------------------------------

async function initializeNativePush() {
  if (!Capacitor.isNativePlatform()) return;

  await setupTokenListener();

  await setupNotificationActionListener();

  setupAuthListener();

  const result = await registerAfterLogin();

  console.log(
    'TDM push: Startup registration:',
    result
  );
}

if (Capacitor.isNativePlatform()) {
  window.TDMNativePush = {
    isNative: true,
    enableFromPopup,
    registerAfterLogin,
    showFirstLaunchPrompt,
    initializeNativePush
  };

  // Initialize when the document is ready.
  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      initializeNativePush,
      { once: true }
    );
  } else {
    initializeNativePush();
  }
} else {
  window.TDMNativePush = {
    isNative: false,
    enableFromPopup,
    registerAfterLogin,
    showFirstLaunchPrompt
  };
}
