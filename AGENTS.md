This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## CourtFolio project notes

- Backend is Supabase. Schema, RLS policies and all booking-write functions live in `supabase/migrations/`. Clients never insert/update `bookings` directly; they call RPCs (`book_court`, `cancel_booking`, `block_court`, ...), which enforce club rules.
- Booking rules exist twice: server-side in `book_court()` (authoritative) and client-side in `src/lib/time.ts` `generateSlots()` (display). Change both together. Peak hours likewise: `is_peak_slot()` in SQL and `isPeakSlot()` in `time.ts`.
- `book_court()` has been redefined by several migrations; the newest migration that defines it is the live version. Copy that one when changing it.
- Run `npm run typecheck`, `npm test` and `npm run test:db` before declaring work done. Database behaviour tests live in `supabase/tests/` (`20_booking_rules.sql`, `30_court_fees.sql`, `40_membership_tiers.sql`, `50_club_setup.sql`); each later file creates its own club.
- Clubs are created through `create_club_with_setup()` (club, courts, prices, peak hours and default tier in one transaction; it calls `create_club()`). `join_club()` gives new members the club's `default_tier`. The form logic is in `src/lib/clubSetup.ts`, the screen is `src/app/new-club.tsx`.
- Platform-specific code uses `.native.ts` files (Metro picks them on iOS/Android): `src/lib/notifications.ts` is the web no-op, `notifications.native.ts` the real one. Keep their exports in step, and never import `expo-notifications` outside the `.native` file: parts of it throw on web.
- Payments: Stripe code lives only in `supabase/functions/` (Deno, typecheck with `cd supabase/functions && npx deno check payments/index.ts stripe-webhook/index.ts`). Logic is in `_shared/payments-core.ts`, which has no imports so vitest can test it; keep it that way. Booking payment state changes happen in SQL functions (`mark_booking_paid`, `expire_booking_hold`, `mark_booking_refunded`), callable only by the service role. Payment DB tests are in `supabase/tests/30_court_fees.sql`.
- A booking holds its slot while `status` is `confirmed` or `pending_payment` (exclusion constraint). Treat `pending_payment` rows whose `hold_expires_at` has passed as free everywhere.
- `Alert` does nothing on web: use `src/lib/dialogs.ts` (`notify`, `confirm`, `choose`).
