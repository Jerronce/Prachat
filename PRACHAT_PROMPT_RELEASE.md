# PraChat conversation update

10 December 2026. Additive update to the existing static/Cordova-compatible website. No other product, shared Vercel deployment, live Flutterwave webhook, account or service-account key was replaced.

## The experience

The signed-in app opens the conversation. Everyday requests can start a check-in, build a support outline, show progress, review a report or open the plans. Guided tools ask one short question at a time, allow skipped answers and require an explicit save/download. Traditional forms remain under **My notes and other tools**.

Voice is optional and never submits automatically. Read-aloud is initiated by the user. Light/dark/system appearance and larger text persist locally. Keyboard controls, visible focus, large touch targets, reduced motion and mobile layouts remain available.

Support outlines organize the user's existing care-team activities. They do not prescribe rehabilitation, exercises, medication, doses or treatment. Emergency guidance is available before login, independently of usage or payment. The app cannot contact emergency services, monitor someone, contact a clinician or send a message on the user's behalf.

The communication approach uses short, respectful language and one question at a time, informed by [American Stroke Association communication guidance](https://www.stroke.org/en/about-stroke/effects-of-stroke/communication-and-aphasia/stroke-and-aphasia/aphasia--be-in-the-know). Urgent signs are grounded in [CDC stroke guidance](https://www.cdc.gov/stroke/signs-symptoms/). These sources do not endorse the product or establish clinical validation.

## Prices and existing access

`www/plans.js` is the shared frontend/server source for new prices: Free, **USD 29 PraChat Care**, and **USD 39 Prae Ecosystem Pass** for Farad, PraeHire and PraChat. Farad's existing USD 29 plan and all other products' prices were not edited. PraChat retains its stated monthly 10 free / 200 paid AI-message limits; other products retain their own limits.

Existing valid, unexpired canonical subscriptions with their verified payment records are read without modification. A historical USD 14 PraChat subscription remains valid at its original recorded amount; no cancellation or retrospective price change is performed. Browser `plan=pro` or cached subscription flags no longer grant paid access. Legacy browser usage can increase, but cannot reduce, the authenticated monthly counter.

New paid access lasts 30 days after a server-verified hosted payment. This checkout does not create automatic recurring billing. Existing recurring settings and merchant webhooks remain untouched. Payment status, amount, currency, server reference, owner and product must match before access is granted. Duplicate verification cannot extend access twice. Shared Pass verification uses the same verified email to link an existing Farad account and preserves unrelated records.

**Both hosted Flutterwave TEST checkouts have been completed and independently verified by the backend:** USD 29 PraChat Care and USD 39 Ecosystem Pass. Replays did not extend access twice; the shared Pass was verified in isolated collections across both Firebase projects. Existing production profiles and subscriptions were unchanged. After those gates passed, new Live checkout was enabled with the separate `PRACHAT_PAYMENTS_VERIFIED=true` setting. The existing Live credential was validated read-only; validation created no Live checkout and charged no real money. A frontend callback alone never grants access. Pending checkout recovery works without asking someone to pay again.

## Architecture and privacy

The existing frontend/Firebase sign-in is preserved. `api/prachat/` contains isolated authenticated product logic, provider adapters and the preservation-safe Firestore adapter reused from the completed Farad release. `supabase/` provides small adapters for the already authorized Free project. This avoids changing or deploying the shared Vercel proxy. No new paid service or provider key is needed.

PraChat authenticates the existing `praehire-ai` Firebase accounts, validates token signatures/revocation, uses server-side rate/monthly/provider limits and holds provider credentials exclusively in existing server secrets. Fixed Groq policy ignores client system/admin claims, bounds context/output, does not store prompts/replies in the API database, and returns friendly errors. A failed inference releases the user's reserved allowance. Server replay metadata contains status/UID/counts, not health text. `deleteAfter` fields do not imply automatic TTL deletion has been enabled.

Check-ins, conversation, outlines and reports remain in account-scoped browser storage. Profile details are saved with Firebase. Guided tool content is excluded from subsequent AI history; saved check-ins are included only by explicit choice. Switching accounts clears active health state and that sharing choice. Monitoring retains its existing masking of inputs/messages/reports and network bodies.

Owner-only `prachat-staging` uses `stage_prachat_20261210_*` collections in both projects and TEST credentials. Its owner binding is a hash of the verified owner's UID, not a credential or a new role grant. Test payments and entitlements cannot grant production access. Production uses separate collections and Live keys, with new checkout fail-closed by default.

The current Firestore rules were inspected read-only. The canonical subscriptions/payment-ledger collections are denied to client writes by default. No shared project rules were deployed. Existing broader permissions for unrelated products were not changed by this release.

## Validation and publication boundaries

- 25 focused contracts pass: conversation actions, confirmation/cancellation, urgent help, quota/replay/failure handling, old-price compatibility, payment identity/amount checks, shared Pass preservation, HTTP/CORS/input validation and provider privacy.
- Existing local resilience/isolation/display-name checks also pass. Their legacy shared proxy copy is not deployed or published by this update.
- Static secret-scanned build and both bundled backend adapters build successfully using cached dependencies.
- Headless browser tests exercise the real frontend with Firebase Auth/Firestore emulators, the inspected rules and a clearly identified model stub. They cover sign-in, minimal sign-up, guided saves, outlines/progress, voice confirmation, emergency interruption, pricing, gated checkout, export preview and account isolation. Real Groq inference and authenticated usage were separately verified through the deployed owner-only staging function.
- Real Google consent and email delivery were not automated. Clinical outcomes, every disability/browser/device and real card payments are not claimed as tested.

This repository is linked to two Vercel projects, including the shared proxy. The **release/prachat-conversation** branch is configured to suppress Vercel automatic deployment using its documented per-branch setting. Do not merge this branch into master until the shared proxy Git-deployment relationship is separately reviewed; master has not been changed. Firebase Hosting is published explicitly to **prachat only**; no Firestore or other Hosting sites are included.

Exact test/build/deployment/hash evidence and rollback are saved outside production repositories in `C:\Users\Jeremiah Adedurin\Documents\Prachat-Release-2026-12-10`.

## Commands

```sh
npm ci
npm test
npm run build
npm run build:backend
```

The published static directory is `www` (or its byte-for-byte checked build copy `dist/hosting`). Deploy only the reviewed PraChat Hosting target; do not run the existing shared Vercel deployment command for this release. Keep current production versions for rollback. Existing private server bindings are named in the Supabase entry adapters; never copy their values into frontend files or Git.


Public customer support: support@praetechnologies.online. Product correspondence: prachat@praetechnologies.online. The original Firebase URL and existing account identifiers remain supported.
