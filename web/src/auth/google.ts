import { auth } from "../api/auth";
import { ApiError } from "../api/http";
import { useStore } from "../state/store";
import { toast } from "../components/Toast";
import { createLogger } from "../utils/logger";
import { disablePush } from "../core/push";
import type { User } from "../types/api";
import {
  AUTH_CHECK_RETRY_DELAYS_MS,
  GOOGLE_BUTTON_WIDTH,
  GOOGLE_SCRIPT_POLL_INTERVAL_MS,
  GOOGLE_SCRIPT_TIMEOUT_MS,
  TOKEN_REFRESH_BUFFER_MS,
} from "../config";

const log = createLogger("auth");

// UI-local (F2): the Google Identity script initializes once per page
let googleInitialized = false;
let tokenRefreshTimeoutId: ReturnType<typeof setTimeout> | null = null;

// Loaded on demand: only the login screen needs it (must come from Google's CDN)
const GOOGLE_SCRIPT_URL = "https://accounts.google.com/gsi/client";

/**
 * Initialize Google Identity Services
 */
export async function initGoogleSignIn(): Promise<void> {
  if (googleInitialized) return;

  const store = useStore.getState();

  // Get client ID from server
  const clientId = await auth.getClientId();
  if (!clientId) {
    log.info("No Google Client ID - running in development mode");
    return;
  }

  store.setGoogleClientId(clientId);

  // Wait for Google script to load - a blocked/offline script leaves
  // googleInitialized false and renderGoogleButton shows a retry
  loadGoogleScript();
  if (!(await waitForGoogleScript())) {
    log.warn("Google Sign-In script did not load", { timeoutMs: GOOGLE_SCRIPT_TIMEOUT_MS });
    return;
  }

  // Initialize Google Identity Services
  google.accounts.id.initialize({
    client_id: clientId,
    callback: (response) => {
      void handleGoogleCredential(response);
    },
    auto_select: false,
  });

  googleInitialized = true;
}

/**
 * Render Google Sign-In button
 */
export function renderGoogleButton(container: HTMLElement): void {
  const clientId = useStore.getState().googleClientId;
  if (!clientId) {
    log.debug("Google Sign-In not available");
    return;
  }
  if (!googleInitialized) {
    // Sign-in is configured but Google's script never came up: say so and
    // offer a way forward instead of an empty login card
    container.innerHTML = `
      <div class="login-unavailable" role="alert">
        <p>Sign-in couldn’t load. Check your connection and try again.</p>
        <button type="button" class="btn btn-secondary login-retry-btn">Retry</button>
      </div>
    `;
    container
      .querySelector(".login-retry-btn")
      ?.addEventListener("click", () => window.location.reload());
    return;
  }

  google.accounts.id.renderButton(container, {
    // The button that stands out on the card (Google offers these two)
    theme: document.documentElement.dataset.theme === "light" ? "filled_black" : "outline",
    size: "large",
    text: "signin_with",
    // The app is in English; left out, the button follows the browser's language
    locale: "en",
    // Pill: matches the app's rounded controls
    shape: "pill",
    width: GOOGLE_BUTTON_WIDTH,
  });
}

/**
 * Handle Google credential response
 */
async function handleGoogleCredential(
  response: google.accounts.id.CredentialResponse,
): Promise<void> {
  const store = useStore.getState();
  // The app draws itself once this answers: until then the button rests
  const button = document.getElementById("google-login-btn");
  button?.classList.add("signing-in");

  try {
    const authResponse = await auth.googleLogin(response.credential);
    store.setToken(authResponse.token);
    store.setUser(authResponse.user);

    // Schedule automatic token refresh before expiration
    scheduleTokenRefresh(authResponse.token);

    // Trigger app reload/init
    window.dispatchEvent(new CustomEvent("auth:login"));
  } catch (error) {
    log.error("Google login failed", { error });
    toast.error("Couldn’t sign you in. Try again.");
    window.dispatchEvent(new CustomEvent("auth:error", { detail: { error } }));
  } finally {
    button?.classList.remove("signing-in");
  }
}

/**
 * Check authentication status
 *
 * Returns true if authenticated, false otherwise.
 * If the token has expired, shows a toast prompting re-login.
 * If authenticated, schedules automatic token refresh.
 */
export async function checkAuth(): Promise<boolean> {
  const store = useStore.getState();

  let user: User;
  try {
    user = await currentUserWhenReachable();
  } catch (error) {
    // Auth failed - clear any stale token and cancel refresh
    if (useStore.getState().token) {
      cancelTokenRefresh();
      store.logout();

      // Show helpful message for token expiration
      if (error instanceof ApiError && error.isTokenExpired) {
        toast.info("You were signed out. Sign in again.");
      }
    }
    return false;
  }

  log.info("User authenticated", { userId: user.id });
  store.setUser(user);
  // Schedule automatic token refresh for existing valid token (read after
  // the request: a login or refresh meanwhile replaces it)
  const { token } = useStore.getState();
  if (token) {
    scheduleTokenRefresh(token);
  }
  return true;
}

/**
 * The signed-in user. A failure that is not an auth error (network, timeout,
 * 5xx) keeps the token and retries until the server answers: signing out
 * there cleared the token and the drafts on a blip (Nov 15 2026 audit).
 * Throws on an auth error, or on any failure when there is no token.
 */
async function currentUserWhenReachable(): Promise<User> {
  let waiting: { dismiss: () => void } | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      const user = await auth.me();
      waiting?.dismiss();
      return user;
    } catch (error) {
      if ((error instanceof ApiError && error.isAuthError) || !useStore.getState().token) {
        waiting?.dismiss();
        throw error;
      }
      log.warn("Server unreachable at startup - retrying", { error, attempt });
      waiting ??= toast.loading("Can’t reach Moneypenny. Trying again…");
      const delays = AUTH_CHECK_RETRY_DELAYS_MS;
      await delayOrOnline(delays[Math.min(attempt, delays.length - 1)] ?? 0);
    }
  }
}

/** Resolve after `ms`, or as soon as the browser reports it is back online. */
function delayOrOnline(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
  });
}

/**
 * Logout user
 */
export function logout(): void {
  log.info("User logging out");
  const store = useStore.getState();

  // Best-effort: stop this device from receiving the user's push
  // notifications (matters on shared devices). Fired before the token
  // is cleared because the unsubscribe API call needs auth; failures
  // are fine - the dead subscription gets pruned on its next send.
  void disablePush().catch(() => undefined);

  // Cancel any scheduled token refresh
  cancelTokenRefresh();

  store.logout();

  // Disable Google auto-select on next visit
  if (googleInitialized) {
    google.accounts.id.disableAutoSelect();
  }

  // Trigger UI update
  window.dispatchEvent(new CustomEvent("auth:logout"));
}

/**
 * Add Google's script to the page (once). Not in index.html: signed-in page
 * loads - nearly all of them - never need it.
 */
function loadGoogleScript(): void {
  if (document.querySelector(`script[src="${GOOGLE_SCRIPT_URL}"]`)) return;
  const script = document.createElement("script");
  script.src = GOOGLE_SCRIPT_URL;
  script.async = true;
  document.head.appendChild(script);
}

/**
 * Wait for Google script to load
 */
/** Resolves true once the Google script is up, false after GOOGLE_SCRIPT_TIMEOUT_MS. */
function waitForGoogleScript(): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + GOOGLE_SCRIPT_TIMEOUT_MS;
    const checkGoogle = (): void => {
      if (typeof google !== "undefined" && google.accounts) {
        resolve(true);
      } else if (Date.now() >= deadline) {
        resolve(false);
      } else {
        setTimeout(checkGoogle, GOOGLE_SCRIPT_POLL_INTERVAL_MS);
      }
    };
    checkGoogle();
  });
}

/**
 * Decode JWT payload without verification (for reading expiration time).
 * This is safe because we only use it to schedule refresh - the server
 * will verify the token when we actually use it.
 */
function decodeJwtPayload(token: string): { exp?: number; iat?: number } | null {
  try {
    const parts = token.split(".");
    const encoded = parts[1];
    if (parts.length !== 3 || encoded === undefined) return null;
    const payload = JSON.parse(atob(encoded));
    return payload;
  } catch {
    return null;
  }
}

/**
 * Schedule automatic token refresh before expiration.
 * Called after successful login or token refresh.
 */
function scheduleTokenRefresh(token: string): void {
  // Clear any existing scheduled refresh
  cancelTokenRefresh();

  const payload = decodeJwtPayload(token);
  if (!payload?.exp) {
    log.warn("Couldn’t decode token expiration, skipping auto-refresh");
    return;
  }

  const expirationMs = payload.exp * 1000;
  const now = Date.now();
  const timeUntilExpiry = expirationMs - now;

  // Schedule refresh 1 hour before expiration
  const refreshIn = timeUntilExpiry - TOKEN_REFRESH_BUFFER_MS;

  if (refreshIn <= 0) {
    // Token expires in less than 1 hour, refresh immediately
    log.info("Token expiring soon, refreshing immediately");
    void performTokenRefresh();
    return;
  }

  log.debug("Scheduling token refresh", { refreshInMinutes: Math.round(refreshIn / 1000 / 60) });
  tokenRefreshTimeoutId = setTimeout(performTokenRefresh, refreshIn);
}

/**
 * Cancel any scheduled token refresh.
 */
function cancelTokenRefresh(): void {
  if (tokenRefreshTimeoutId) {
    clearTimeout(tokenRefreshTimeoutId);
    tokenRefreshTimeoutId = null;
  }
}

/**
 * Perform the actual token refresh.
 */
async function performTokenRefresh(): Promise<void> {
  const store = useStore.getState();

  if (!store.token) {
    log.debug("No token to refresh");
    return;
  }

  try {
    log.debug("Refreshing token");
    const newToken = await auth.refreshToken();
    store.setToken(newToken);
    log.info("Token refreshed successfully");

    // Schedule next refresh
    scheduleTokenRefresh(newToken);
  } catch (error) {
    log.error("Failed to refresh token", { error });

    // If refresh fails due to expired token, trigger re-auth
    if (error instanceof ApiError && error.isTokenExpired) {
      store.logout();
      toast.info("You were signed out. Sign in again.");
      window.dispatchEvent(new CustomEvent("auth:logout"));
    }
    // For other errors, we'll try again on the next API call
  }
}
