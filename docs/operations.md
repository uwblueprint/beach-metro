# Running and debugging the live app

What runs where, what usually goes wrong, and how to tell which thing it is.

## What runs where

| Piece | Where | Notes |
| --- | --- | --- |
| The site and API | Vercel, `beach-metro.vercel.app` | Every push to `main` deploys to production. The Vercel project belongs to the Blueprint team, so its settings and logs need someone with access there. |
| Database and sign-in | Supabase project `xxenwykmzugzlronzmdi` | Free plan. Every table has row level security with no policies, so only the server (with the secret key) reads or writes data. |
| Addresses and route lines | Google Maps Platform | The server key geocodes and draws walking lines. The browser key draws the map. |
| Daily map refresh | Vercel Cron, `vercel.json` | Calls `/api/cron/refresh-coords` at 10:00 UTC. It re-asks Google for any saved map position older than 25 days and clears ones past 30, which Google's terms require. |

## Where the logs are

- **Vercel**, under the project's Logs tab. Server failures are logged with the request, for example `[api] POST /api/issues/…/lock failed`, and database errors as `[db] unexpected error` with the Postgres code.
- **Supabase**, under Logs. Postgres `P0001` lines are the database refusing bad input on purpose, such as bundles that don't add up to a route's papers, and the app turns them into a 422.

## Common problems

**Everything fails to load, or sign-in says something went wrong.** The free plan pauses the database after about a week with no use. Supabase's API then answers with a Cloudflare 526 page that mentions `hibernation`. Open the project in the Supabase dashboard and press Restore, which takes a few minutes. Nothing is lost.

**The daily map refresh isn't running.** Call `https://beach-metro.vercel.app/api/cron/refresh-coords` with no headers. `503 CRON_SECRET is not configured` means the Vercel project needs a `CRON_SECRET` environment variable (any long random text) and a redeploy. A `401 Invalid cron secret` means it is set, so Vercel's own daily call, which carries the secret, gets through.

**A captain's pay looks wrong.** Each cell shows, in order of precedence, an override, then a frozen amount, then the live calculation (bundles × rate across the routes their territory and drops carry). The popover's "N bundles × rate" line is always the live calculation, so it differs from a frozen cell whenever routes changed after the freeze. The live calculation reruns for every open issue in an unarchived year whenever a route, volunteer or territory changes hands or a captain's pay changes. Paid cells, closed issues and archived years never change. An issue only gets deliveries for the routes that exist when it is created, so a route added later counts from the next issue.

**People or routes named `IT…` or `ITLABELS…` appear.** Those are test fixtures. The database tests run only against a local stack, as GitHub's checks do, and `vitest.config.ts` skips them whenever `.env.local` points at the hosted project. If some do leak in again, test addresses have Google map ids starting `fake-` or `seed-`, which real addresses never do. Back up every row to `.data/` before deleting.

## Working on it locally

- `.env.local` points at the live database. `pnpm dev` with it shows and changes real data, so sign in with your own account and undo anything you try.
- `pnpm test` runs the unit tests. The database tests need a local Supabase stack (`supabase start`, which needs Docker) with `.env.local` pointed at it, and GitHub's `integration` check runs them on every push.
- `pnpm create-admin <email> <password>` makes a sign-in. Supabase only emails password resets to members of the Supabase team unless a custom email sender is set up, so set someone's password directly and tell them.
