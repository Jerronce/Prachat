const SENTRY_CDN_URL = "https://browser.sentry-cdn.com/8.47.0/bundle.tracing.replay.min.js";
const SENSITIVE_REPLAY_SELECTORS = [
  "input",
  "textarea",
  "select",
  "option",
  "[contenteditable]",
  "[data-sensitive]",
  "[data-private]",
  "[data-no-replay]",
  "[type='email']",
  "[type='password']",
  "[type='tel']",
  "[type='number']",
  "[name*='email' i]",
  "[name*='password' i]",
  "[name*='phone' i]",
  "[name*='payment' i]",
  "[name*='card' i]",
  "[name*='health' i]",
  "[name*='symptom' i]",
  "[name*='recovery' i]",
  "[name*='message' i]",
  ".conversation-stream",
  ".bubble",
  ".message",
  ".messages",
  ".chat",
  ".composer",
  ".contact-panel",
  ".auth-card",
  ".auth-panel",
  ".form-grid",
  ".report-box",
  ".list-item",
  ".recovery",
  ".health",
  ".payment",
  ".profile",
  ".resume-output",
  ".cover-letter-output"
];
let sentryReady = false;
let sentryInitStarted = false;
let pendingUser = null;
let context = { app: "unknown", environment: "production", release: "" };

function readRuntimeValue(keys, fallback = "") {
  const runtimeEnv = window.env || {};
  for (const key of keys) {
    const value = runtimeEnv[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return fallback;
}

function sanitizeSentryEvent(event) {
  if (event.user) {
    event.user = event.user.id ? { id: String(event.user.id) } : undefined;
  }
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    delete event.request.headers;
  }
  return event;
}
function buildReplayIntegration() {
  if (!window.Sentry?.replayIntegration) return null;
  return window.Sentry.replayIntegration({
    maskAllText: true,
    maskAllInputs: true,
    blockAllMedia: true,
    mask: SENSITIVE_REPLAY_SELECTORS,
    block: SENSITIVE_REPLAY_SELECTORS,
    networkCaptureBodies: false,
    networkDetailAllowUrls: []
  });
}
function normalizeError(errorLike) {
  if (errorLike instanceof Error) return errorLike;
  if (errorLike?.reason instanceof Error) return errorLike.reason;
  if (errorLike?.message) return new Error(String(errorLike.message));
  return new Error(String(errorLike || "Unknown browser error"));
}

function capture(errorLike, extra = {}) {
  const error = normalizeError(errorLike);
  console.error(`[${context.app}] Production error captured:`, error, extra);
  if (sentryReady && window.Sentry?.captureException) {
    window.Sentry.captureException(error, { tags: { app: context.app }, extra });
  }
}

function setUser(user) {
  pendingUser = user || null;
  if (!sentryReady || !window.Sentry?.setUser) return;
  if (!user) {
    window.Sentry.setUser(null);
    return;
  }
  window.Sentry.setUser({ id: user.uid || undefined });
}

function init(options = {}) {
  if (sentryInitStarted) return;
  sentryInitStarted = true;
  context = { ...context, ...options };

  window.addEventListener("error", (event) => capture(event.error || event.message, {
    source: "window.error",
    filename: event.filename,
    line: event.lineno,
    column: event.colno
  }));

  window.addEventListener("unhandledrejection", (event) => capture(event.reason, { source: "window.unhandledrejection" }));

  const dsn = readRuntimeValue(["SENTRY_DSN", "VITE_SENTRY_DSN"]);
  if (!dsn) return;

  const script = document.createElement("script");
  script.src = SENTRY_CDN_URL;
  script.async = true;
  script.crossOrigin = "anonymous";
  script.onload = () => {
    if (!window.Sentry?.init) return;
    window.Sentry.init({
      dsn,
      environment: readRuntimeValue(["SENTRY_ENVIRONMENT", "VITE_SENTRY_ENVIRONMENT"], context.environment),
      release: readRuntimeValue(["SENTRY_RELEASE", "VITE_SENTRY_RELEASE"], context.release) || undefined,
      tracesSampleRate: Number(readRuntimeValue(["SENTRY_TRACES_SAMPLE_RATE"], "0.05")),
      integrations: [buildReplayIntegration()].filter(Boolean),
      replaysSessionSampleRate: Number(readRuntimeValue(["SENTRY_REPLAYS_SESSION_SAMPLE_RATE"], "0.1")),
      replaysOnErrorSampleRate: Number(readRuntimeValue(["SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE"], "1.0")),
      beforeSend(event) {
        event.tags = { ...event.tags, app: context.app };
        return sanitizeSentryEvent(event);
      }
    });
    sentryReady = true;
    if (pendingUser) setUser(pendingUser);
  };
  script.onerror = () => console.warn(`[${context.app}] Sentry SDK failed to load.`);
  document.head.appendChild(script);
}

window.PraeMonitoring = { init, capture, setUser };


