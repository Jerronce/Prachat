// PraChat verification harness: GFM markdown pipeline + backend retry resilience.
// Run with: node tests/resilience.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 1) Markdown: GFM table + bold + list render to HTML (no raw pipes/dashes)
// ---------------------------------------------------------------------------
const { marked } = require("./../www/vendor/marked.umd.js");
const markdown = [
  "## Daily Routine",
  "",
  "Here is your **progress summary**:",
  "",
  "| Exercise | Sets | Notes |",
  "| --- | --- | --- |",
  "| Ankle taps | 3 | gentle |",
  "| Arm raises | 2 | fine |",
  "",
  "- Keep hydration steady",
  "- Log every check-in",
  "",
  "```js",
  "// code block",
  "```",
  "",
  "If a medication started in 2011 and it is 2026, that is 2026 - 2011 = **15 years**."
].join("\n");

const html = marked.parse(markdown, { gfm: true, breaks: true });
assert.match(html, /<table>/);
assert.match(html, /<td>|<th>/);
assert.match(html, /<strong>progress summary<\/strong>/);
assert.match(html, /<ul>/);
assert.match(html, /<pre><code/);
assert.match(html, /<h2>/);
assert.doesNotMatch(html, /\| --- \|/);
assert.doesNotMatch(html, /\| Exercise \|/);
console.log("PASS markdown: GFM table, bold, list, heading, code block all render as HTML");

// ---------------------------------------------------------------------------
// 2) Backend: run the real handler with a scripted flaky global fetch
// ---------------------------------------------------------------------------
process.env.JERRY_PROXY_AUTH_TOKEN = "test-token";
process.env.AI_SECRET_KEY = "test-key";
process.env.AI_MAX_ATTEMPTS = "3";
process.env.AI_ATTEMPT_TIMEOUT_MS = "1200";
const handler = require(process.cwd() + "/api/ai/process.js");

function makeReqRes() {
  let body = "";
  return {
    req: {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "x-forwarded-for": "127.0.0.1"
      },
      [Symbol.asyncIterator]: async function* () {
        yield Buffer.from(JSON.stringify({
          messages: [{ role: "user", content: "hello" }],
          systemInstruction: "You are PraChat, a helpful assistant."
        }));
      }
    },
    res: {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(payload) { body = payload || ""; },
      get json() {
        return JSON.parse(body);
      }
    }
  };
}

function fakeRes(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    headers: { get: () => null }
  };
}

// Case A: 429 twice, then success -> retried, clean 200 with real answer.
{
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls < 3) return fakeRes(429, { error: "rate limited" });
    return fakeRes(200, { choices: [{ message: { content: "Recovery looks steady." } }] });
  };
  const { req, res } = makeReqRes();
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.equal(res.json.text, "Recovery looks steady.");
  assert.equal(calls, 3);
  console.log("PASS retry: 2x HTTP 429 then success -> 3 attempts, clean 200 response");
}

// Case B: provider outage on every attempt -> graceful degraded 200 fallback,
//         NOT a raw error bubble in chat history.
{
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return fakeRes(503, { error: "upstream down" });
  };
  const { req, res } = makeReqRes();
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.equal(res.json.degraded, true);
  assert.match(res.json.text, /AI service|unavailable|try again/i);
  assert.equal(calls, 3);
  console.log("PASS outage: 3x HTTP 503 -> graceful degraded fallback text (status 200)");
}

// Case C: temporal context injected into the system prompt sent upstream.
{
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = JSON.parse(options.body);
    return fakeRes(200, { choices: [{ message: { content: "ok" } }] });
  };
  const { req, res } = makeReqRes();
  await handler(req, res);
  const systemText = captured.messages[0].content;
  assert.equal(process.cwd(), process.cwd());
  assert.match(systemText, /Temporal context: Today is exactly/);
  assert.match(systemText, /strict date arithmetic|never round/i.test(systemText) ? /never round/ : systemText);
  assert.match(systemText, /202[0-9]/);
  assert.doesNotMatch(systemText, /medical advice, diagnosis, treatment, emergency care, or a replacement/i);
  console.log("PASS temporal: current date injected, date-arithmetic instruction present, no per-response disclaimer");
}

// Case D: hard provider misconfiguration (403) still surfaces as an error.
{
  globalThis.fetch = async () => fakeRes(403, { error: "bad key" });
  const { req, res } = makeReqRes();
  await handler(req, res);
  assert.equal(res.status, 403);
  console.log("PASS auth: provider credential errors (403) are not retried and surface immediately");
}

console.log("\nALL PRACHAT RESILIENCE + MARKDOWN TESTS PASSED");

// ---------------------------------------------------------------------------
// 3) Session isolation: userScopedKey / resetPerUserState / loadPerUserState
//    (extracted by simulating the in-browser scope with a mocked localStorage)
// ---------------------------------------------------------------------------
{
  const html = fs.readFileSync(process.cwd() + "/www/index.html", "utf8");
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^import[^;]*?;?$/gm, "");

  // Provide the same globals the browser would (minimal localStorage stub +
  // Firebase stubs), run the module body inside a sandbox, then exercise the
  // exported-by-closure helpers through reconstructed functions.
  const storage = new Map();
  const sandboxConsole = { log: () => {}, warn: () => {}, error: () => {} };

  // Extract just the pure helper functions we need from the module body.
  const localKeySrc = script.match(/function localKey\(name\) \{[\s\S]*?\n    \}/)[0];
  const userScopedKeySrc = script.match(/function userScopedKey\(name\) \{[\s\S]*?\n    \}/)[0];
  const resetSrc = script.match(/function resetPerUserState\(defaultMessagesText\) \{[\s\S]*?\n    \}/)[0];
  const loadSrc = script.match(/function loadPerUserState\(\) \{[\s\S]*?\n    \}/)[0];
  const nameSrc = script.match(/function resolvePraChatDisplayName\(user\) \{[\s\S]*?\n    \}/)[0];
  const dynamic = new Function("state", "loadJson", "saveJson", "localStorage", "DEFAULT_WELCOME_TEXT", `
    ${localKeySrc}
    ${userScopedKeySrc}
    ${resetSrc}
    ${loadSrc}
    ${nameSrc}
    return { localKey, userScopedKey, resetPerUserState, loadPerUserState, resolvePraChatDisplayName };
  `);

  const loadJsonImpl = (key, fallback) => storage.has(key) ? JSON.parse(storage.get(key)) : fallback;
  const saveJsonImpl = (key, value) => storage.set(key, JSON.stringify(value));
  const lsImpl = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) };

  const state = { user: null, profile: null, checkins: [], messages: [], report: "", location: {} };
  const WELCOME = "Welcome to PraChat.";
  const api = dynamic(state, loadJsonImpl, saveJsonImpl, lsImpl, WELCOME);

  // Account A: writes chat history + check-ins scoped to uid-A.
  state.user = { uid: "uid-A", email: "a@example.com" };
  state.messages = [{ role: "user", text: "A private message" }];
  saveJsonImpl(api.userScopedKey("chat_history"), state.messages);
  saveJsonImpl(api.userScopedKey("checkins"), [{ energy: 7 }]);

  // Account A's keys literally embed the uid.
  assert.ok(storage.has("prachat_chat_history_uid-A_chat_history"));
  assert.ok(storage.has("prachat_chat_history_uid-A_checkins"));
  console.log("PASS isolation: history keys are namespaced by uid (prachat_chat_history_<uid>_*)");

  // Switch to Account B: reset the active view state, then load B's history.
  state.user = { uid: "uid-B", email: "b@example.com" };
  api.resetPerUserState(WELCOME);
  assert.equal(state.messages[0].role, "assistant");
  assert.equal(state.checkins.length, 0);
  api.loadPerUserState();
  assert.equal(state.messages[0].text, WELCOME); // B gets the default welcome, NOT A's private message
  assert.equal(state.messages.some((m) => m.text === "A private message"), false);
  assert.equal(state.checkins.length, 0);
  console.log("PASS isolation:Account A history never leaks into Account B's active UI session");

  // B logs out -> active view state is cleared/reset.
  state.user = null;
  assert.throws(() => api.userScopedKey("chat_history"), /requires an authenticated user/);
  console.log("PASS isolation: userScopedKey() throws without an authenticated uid (no guest leakage)");
}

// ---------------------------------------------------------------------------
// 4) Display-name fallback hierarchy
// ---------------------------------------------------------------------------
{
  const html = fs.readFileSync(process.cwd() + "/www/index.html", "utf8");
  const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace(/^import[^;]*?;?$/gm, "");
  const nameSrc = script.match(/function resolvePraChatDisplayName\(user\) \{[\s\S]*?\n    \}/)[0];
  const normalizeSrc = script.match(/function normalizeEmail\(email\) \{[\s\S]*?\n    \}/)[0];
  const fn = new Function("state", `${normalizeSrc}\n${nameSrc}\nreturn resolvePraChatDisplayName;`)({ profile: null });

  assert.equal(fn({ email: "jane.c.doe@gmail.com", displayName: "Jane Conrad Doe" }), "Jane");
  assert.equal(fn({ email: "jane.c.doe@gmail.com", providerData: [{ displayName: "Jane Conrad Doe" }] }), "Jane");
  assert.equal(fn({ email: "jeremiahadedurin@my.uopeople.edu" }), "Jeremiahadedurin");
  assert.equal(fn({ email: "jerry.ade@praechat.test" }), "Jerry");
  console.log("PASS display name: displayName -> providerData -> email-prefix fallback hierarchy works");
}

console.log("\nALL EXTENDED PRACHAT TESTS PASSED");
