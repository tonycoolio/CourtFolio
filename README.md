# CourtFolio

Court booking for clubs. Members book courts from an iPhone app or the web; club admins manage courts, booking rules and members. One codebase for both, built with [Expo](https://expo.dev) (React Native + web) and [Supabase](https://supabase.com) (Postgres, auth, realtime).

## What it does

**Members**
- Sign up with email and password, then join a club with its 8-character join code
- See a day-by-day grid of every court and book a free slot in two taps
- See who has booked what, updated live as other members book
- View and cancel upcoming bookings
- Get a reminder notification on their phone before each booking (off, 15 min, 30 min, 1 hour, 2 hours or 1 day before; chosen on the Account screen)

**Club admins**
- Create a club and share its join code (or rotate it)
- Add, close and delete courts
- Set booking rules: opening hours, booking length (30–120 min), how far ahead members can book, max upcoming bookings per member, cancellation cutoff, and whether new members need approval
- Approve or decline new members; promote admins; suspend or remove members
- Block a slot (maintenance, coaching, events) and cancel any booking

**Guarantees enforced by the database** (not just the app): no double bookings (a Postgres exclusion constraint), all booking rules checked server-side, and members can only see clubs they belong to (row level security). Users can delete their account in-app, as the App Store requires.

### How booking reminders work
Reminders are local notifications scheduled on the phone, so there is no server to run and they arrive even when the phone is offline. Each time the app opens, returns to the foreground, or the member books or cancels, the phone rebuilds its reminder list from the server. This means:
- Bookings made on the website get reminders the next time the member opens the phone app.
- If an admin cancels someone's booking, the reminder disappears the next time that member opens the app. Until then it can still fire.
- The website itself doesn't send reminders.
- The app asks for notification permission the first time someone books on their phone.

## Project layout

```
src/app/                 Screens (Expo Router: each file is a route)
  sign-in.tsx            Sign in / sign up
  index.tsx              Your clubs, join a club, create a club
  account.tsx            Profile, sign out, delete account
  club/[id]/index.tsx    Booking grid
  club/[id]/my-bookings.tsx
  club/[id]/admin.tsx    Club management
src/lib/                 Supabase client, auth, time-zone + slot logic
supabase/migrations/     Database schema, security policies and booking functions
supabase/tests/          Database tests (run against plain Postgres)
```

## Run it locally

Needs Node 20+ and Docker.

```bash
npm install
npx supabase start          # local Supabase in Docker; prints an API URL and anon key
cp .env.example .env        # paste those two values in
npm run web                 # opens http://localhost:8081
```

For the iPhone: install **Expo Go** from the App Store, run `npm start`, and scan the QR code. (On a phone, use your computer's LAN IP in `EXPO_PUBLIC_SUPABASE_URL` instead of 127.0.0.1.)

Checks:

```bash
npm run typecheck
npm test                    # time-zone and slot logic
npm run test:db             # booking rules + security, needs Postgres 15+ server binaries
```

## Go live

### 1. Backend (Supabase)
1. Create a project at supabase.com (free tier is fine to start).
2. Link and push the schema: `npx supabase link --project-ref <ref>` then `npx supabase db push`.
3. In **Authentication → URL configuration**, set the Site URL to your web address and add `courtfolio://` as a redirect URL.
4. Put the project URL and anon key in `.env` (and in your web host's / EAS environment variables).

### 2. Web app
```bash
npm run build:web           # outputs a static site in dist/
```
Deploy `dist/` to any static host (Vercel, Netlify, Cloudflare Pages, EAS Hosting) with "rewrite all routes to index.html" enabled.

### 3. iPhone app (App Store)
You need an [Apple Developer account](https://developer.apple.com/programs/) ($99/year). No Mac is required — Expo's EAS service builds and signs in the cloud.

1. Change `ios.bundleIdentifier` in `app.json` from `com.courtfolio.app` to an identifier you own (e.g. `com.yourclub.courtfolio`).
2. Replace `assets/icon.png` (1024×1024) and `assets/splash-icon.png` with your branding.
3. `npx eas-cli@latest login` and `npx eas-cli@latest init`
4. Add the two `EXPO_PUBLIC_SUPABASE_*` values as EAS environment variables (`npx eas-cli@latest env:create`).
5. `npx eas-cli@latest build --platform ios --profile production`
6. `npx eas-cli@latest submit --platform ios` — uploads to App Store Connect; test with TestFlight, then submit for review.

For App Store review, provide a demo login (a member account in a test club) and a privacy policy URL. The app collects name and email for account and booking purposes only.

## Ideas for next steps
- Server-sent push notifications (Expo push service + a scheduled Supabase function) for member approvals, and to update reminders immediately when an admin cancels a booking
- Recurring bookings / leagues and coaching blocks spanning several slots
- Guest bookings and payments (Stripe) for clubs that charge court fees
- Sign in with Apple (required by Apple if you add other social logins)
- Waitlist for full slots; peak/off-peak rules
