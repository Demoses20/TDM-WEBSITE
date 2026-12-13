import { Capacitor } from '@capacitor/core';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';

let tokenListenerRegistered = false;

async function saveNativeToken(token, client) {
  if (!token || !client) return false;

  const { data, error } = await client.auth.getSession();

  if (error) throw error;
  if (!data.session) return false;

  const platform = Capacitor.getPlatform();

  const { error: saveError } = await client.functions.invoke(
    'register-native-push-token',
    {
      body: { token, platform }
    }
  );

  if (saveError) throw saveError;

  return true;
}

async function registerAfterLogin(client) {
  if (!Capacitor.isNativePlatform()) {
    return { skipped: true };
  }

  try {
    const permission = await FirebaseMessaging.checkPermissions();

    // Never request permission automatically during login.
    if (permission.receive !== 'granted') {
      return { permission: permission.receive };
    }

    const result = await FirebaseMessaging.getToken();
    const registered = await saveNativeToken(result.token, client);

    if (!tokenListenerRegistered) {
      tokenListenerRegistered = true;

      await FirebaseMessaging.addListener(
        'tokenReceived',
        async event => {
          try {
            await saveNativeToken(event.token, client);
          } catch (error) {
            console.warn('TDM native token refresh failed:', error);
          }
        }
      );
    }

    return { registered };
  } catch (error) {
    console.warn('TDM native push registration failed:', error);
    return { registered: false, error: error.message };
  }
}

async function enableFromPopup() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('This is not a native TDM app.');
  }

  try {
    let permission = await FirebaseMessaging.checkPermissions();

    if (permission.receive !== 'granted') {
      permission = await FirebaseMessaging.requestPermissions();
    }

    if (permission.receive !== 'granted') {
      return { permission: permission.receive };
    }

    const result = await FirebaseMessaging.getToken();

    // Save immediately if the customer is already signed in.
    const client = typeof window.tdmGetSupabaseClient === 'function'
      ? window.tdmGetSupabaseClient()
      : null;
    const registered = await saveNativeToken(result.token, client);

    return {
      permission: 'granted',
      registered,
      pendingLogin: !registered
    };
  } catch (error) {
    console.warn('TDM notification permission failed:', error);
    throw error;
  }
}


const FIRST_LAUNCH_PROMPT_KEY = 'tdm_native_notification_prompt_choice_v1';

function showFirstLaunchPrompt() {
  if (!Capacitor.isNativePlatform()) return;
  if (localStorage.getItem(FIRST_LAUNCH_PROMPT_KEY)) return;
  if (document.getElementById('tdmNativeNotificationPrompt')) return;

  const style = document.createElement('style');
  style.id = 'tdmNativeNotificationPromptStyle';
  style.textContent = `
    #tdmNativeNotificationPrompt{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:22px;background:rgba(17,24,39,.66);font-family:Arial,sans-serif}
    #tdmNativeNotificationPrompt .tdm-native-prompt-card{width:min(390px,100%);padding:27px 22px;border-radius:24px;background:#fff;color:#1f2937;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.3)}
    #tdmNativeNotificationPrompt h2{margin:0 0 10px;font-size:23px}
    #tdmNativeNotificationPrompt p{margin:0 0 20px;color:#6b7280;line-height:1.55}
    #tdmNativeNotificationPrompt button{width:100%;padding:14px;border:0;border-radius:13px;font-size:16px;font-weight:800}
    #tdmNativeNotificationPrompt .allow{background:#f97316;color:#fff}
    #tdmNativeNotificationPrompt .reject{margin-top:10px;background:#fff7ed;color:#9a3412}
    #tdmNativeNotificationPrompt .message{margin-top:12px;color:#9a3412;font-size:13px;line-height:1.4}
  `;
  document.head.appendChild(style);

  const prompt = document.createElement('div');
  prompt.id = 'tdmNativeNotificationPrompt';
  prompt.innerHTML = `
    <section class="tdm-native-prompt-card" role="dialog" aria-modal="true" aria-labelledby="tdmNativePromptTitle">
      <div aria-hidden="true" style="font-size:42px;margin-bottom:12px">🔔</div>
      <h2 id="tdmNativePromptTitle">Stay updated with TDM</h2>
      <p>Allow notifications for important updates about your orders, payments, products and services.</p>
      <button class="allow" type="button">Allow notifications</button>
      <button class="reject" type="button">Not now</button>
      <div class="message" role="status" aria-live="polite"></div>
    </section>`;
  document.body.appendChild(prompt);

  const allow = prompt.querySelector('.allow');
  const reject = prompt.querySelector('.reject');
  const message = prompt.querySelector('.message');
  reject.addEventListener('click', () => {
    localStorage.setItem(FIRST_LAUNCH_PROMPT_KEY, 'declined');
    prompt.remove();
  });
  allow.addEventListener('click', async () => {
    allow.disabled = true;
    reject.disabled = true;
    message.textContent = 'Requesting notification permission...';
    try {
      const result = await enableFromPopup();
      if (result.permission !== 'granted') {
        localStorage.setItem(FIRST_LAUNCH_PROMPT_KEY, 'declined');
        message.textContent = 'Notifications were not enabled. You can enable them later in Android settings.';
        window.setTimeout(() => prompt.remove(), 1800);
        return;
      }
      localStorage.setItem(FIRST_LAUNCH_PROMPT_KEY, 'enabled');
      message.textContent = 'Notifications enabled.';
      window.setTimeout(() => prompt.remove(), 700);
    } catch (error) {
      message.textContent = error?.message || 'Could not enable notifications. Please try again.';
      allow.disabled = false;
      reject.disabled = false;
    }
  });
}

window.TDMNativePush = {
  isNative: Capacitor.isNativePlatform(),
  enableFromPopup,
  registerAfterLogin,
  showFirstLaunchPrompt
};
