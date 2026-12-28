# Fairway Match

Fairway Match is a golf matchmaking application in development for recreational golfers, college students, and local golf groups. It brings player discovery, tournament partner openings, and friendly competition into one place.

## Product roadmap
- Player profiles with city, skill level, and availability.
- Match creation with course, date, format, participants, optional agreed stakes, and final results. Payments are handled outside the app.
- Partner finder for rounds and tournaments.
- Squads that can challenge other groups.

## Technology stack
- Frontend: HTML, CSS, and JavaScript served by Express for the MVP. React and Vite were in the original plan.
- Backend: Node.js and Express REST API
- Database: PostgreSQL
- Containers: Docker and Docker Compose
- Account testing: Node.js test runner with an embedded PostgreSQL engine (PGlite)
- CI/CD: GitHub Actions
- Deployment: Google Cloud Run for frontend/backend and Cloud SQL for PostgreSQL
- Coding assistant: GitHub Copilot, with generated code reviewed and tested

## AI integration strategy
The final release will include an AI match-description assistant through a backend API. It will turn non-sensitive match details into an editable invitation. Users review the text before saving it. API keys remain on the server; failures leave manual match creation available. Copilot will also assist development, debugging, and test generation. Confirm the course AI requirements against the Final Project Overview before implementation.

## Delivery plan
- Sprint 1, through the end of Unit 12: MVP with account access, profiles, match creation/listing, joining a match, persistent data, tests, and a deployed application.
- Sprint 2, Unit 13: automated test and deployment pipeline.
- Sprint 3, Unit 14: editable golfer profiles, opt-in golfer discovery, and regression checks. Tournament openings, squads, results, and AI invitations remain roadmap items.

## Project status
The Unit 12 MVP lets a golfer register and sign in, create a round, and let another signed-in golfer find and join it. The host takes one seat. Once a match fills, it stays visible to the golfers who joined it.

| Sprint work | Status |
| --- | --- |
| FM-4 Account access | Implemented in [PR #1](https://github.com/Bigdbetd/fairway-match/pull/1) |
| FM-7 Match creation | Implemented in [PR #2](https://github.com/Bigdbetd/fairway-match/pull/2) |
| FM-8 Browse and join | Implemented in [PR #3](https://github.com/Bigdbetd/fairway-match/pull/3) |
| FM-5 and FM-6 | Implemented for Unit 14. Profile editing is available to existing accounts, and discovery is opt-in. |
| FM-14 Deployment | Docker verified on two Ubuntu runners. The Cloud Run revision is live and serves the public landing page. |

## Run with Docker

From the repository root, run:

```sh
docker compose up --build -d
```

Open http://localhost:8080. Register and sign in, then create a round at least a few minutes in the future. Use a private window to register and sign in with a second account. Find the round and select **Join match**. Return to the organizer window and select **Refresh matches** to see the updated count.

Compose starts a local PostgreSQL 16 service alongside the app. The included database credentials are for local development, and the database is reachable only inside the Compose network. Run `docker compose down` to stop the containers. The named volume preserves the local data. To run the automated round flow against this stack, install the test dependencies with `npm ci` and run:

```sh
FAIRWAY_TEST_URL=http://127.0.0.1:8080 node --test test/matches.test.mjs
```

The [MVP Docker verification workflow](https://github.com/Bigdbetd/fairway-match/actions/workflows/mvp-docker.yml) runs the Docker Compose flow on Ubuntu 22.04 and 24.04.

## Manual Cloud Run deployment

**Live MVP:** [Fairway Match on Cloud Run](https://fairway-match-1053892050255.us-central1.run.app). Revision `fairway-match-00001-v5x` serves all traffic in `us-central1`. An unauthenticated request returned the landing page with registration and sign-in forms. The production database connection comes from Secret Manager and points to hosted Neon PostgreSQL.

The initial build failed because the build service account lacked permission to read the uploaded source archive (`storage.objects.get`). Granting Cloud Run Builder to that account resolved the error, and the Dockerfile-based retry deployed successfully. Docker Compose verification also passed on [Ubuntu 22.04 and 24.04](https://github.com/Bigdbetd/fairway-match/actions/runs/45095681324).

Use a Google Cloud project with billing and the Cloud Run, Cloud Build, Artifact Registry, and Secret Manager APIs available. Create a Secret Manager secret called `fairway-match-database-url` containing the connection URL for a PostgreSQL database reachable from Cloud Run. Grant the service identity access to the secret. The database role must be able to create the application tables, and the database connection should use TLS as required by the provider.

From a clean checkout, substitute your project and region in the commands below. Cloud Build uses the repository's Dockerfile.

```sh
gcloud run deploy fairway-match --source . \
  --project PROJECT_ID --region REGION \
  --update-secrets DATABASE_URL=fairway-match-database-url:latest \
  --allow-unauthenticated

gcloud run services describe fairway-match \
  --project PROJECT_ID --region REGION --format='value(status.url)'
```

Record the service URL and the deployment result in the submission. If the revision fails to start, inspect its Cloud Run logs for database reachability, secret access, or startup errors.

## Run locally without Docker

Use Node.js 22 or later and a PostgreSQL database. Give the application database role permission to create its account and session tables on startup.

```sh
npm ci
export DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/fairway_match'
npm start
```

Open http://localhost:8080, create an account, and then sign in with the same email and password. Refresh to check session restoration and select **Sign out** to end the session. Set `PORT` to override 8080. Keep database credentials outside source control. Set `NODE_ENV=production` when serving through HTTPS so the session cookie is marked Secure.

Run `npm test` to verify the browser entry page and the account HTTP API against an embedded PostgreSQL engine. The test covers validation, normalized and duplicate email addresses, password hashing, failed sign-in, session expiry, and sign-out. The round test also covers future tee times, duplicate joins, and competing claims for the final seat.

## AI development example

GitHub Copilot drafted `normalizeRegistration` in [registration.mjs](registration.mjs). This part of the draft normalizes account identifiers and preserves the exact password supplied by the golfer.

```js
const normalizedName = displayName.trim();
const normalizedEmail = email.trim().toLowerCase();
return { displayName: normalizedName, email: normalizedEmail, password };
```

ChatGPT adapted the implementation, used an escaped dot for the email domain separator, and added automated tests for malformed email and password preservation. It also implemented the Express and PostgreSQL integration and tested the HTTP account lifecycle. ChatGPT also implemented and tested the match flow, including the database update that prevents golfers from overbooking the last seat, and prepared the Docker setup.

## Documentation
- [Jira backlog and sprint plan](https://drewsworkspace-98efd31d.atlassian.net/jira/software/projects/FM/boards/1/backlog)
- [Confluence Project Overview](https://drewsworkspace-98efd31d.atlassian.net/wiki/spaces/FM/overview)

Jira contains 3 epics, 11 user stories with acceptance criteria, 22 implementation subtasks, and 2 planned sprints. Confluence is connected through the Jira Docs tab.

Public viewing is not enabled: the current Free plans restrict anonymous permission configuration.

## Unit 13 CI/CD setup

GitHub Actions verifies commits and pull requests with the Node test suite and a Docker Compose smoke test. On a push to main, Cloud Run deployment depends on both Ubuntu matrix jobs succeeding. The deployment reuses the existing service configuration. It captures the active traffic split, deploys a tagged candidate with zero production traffic, and checks its database-backed `/api/health` endpoint. After promotion it checks the public endpoint and restores the prior traffic split if promotion or the public check fails.

Configure these GitHub Actions repository variables:

| Variable | Value |
| --- | --- |
| `GCP_PROJECT_ID` | Google Cloud project ID hosting the existing service |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Full Google Cloud Workload Identity Federation provider resource name |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | Email of the Google Cloud deployment service account |

Use a GitHub OIDC provider limited to this repository and the main branch, and grant its principal permission to impersonate the deployment service account. The deployer needs Cloud Run source-deployment and service-usage permissions, plus permission to act as the runtime service account. The Cloud Build identity needs Cloud Run Builder. Keep the database secret attached to the existing service and accessible to its runtime identity. The workflow does not store a long-lived Google Cloud key.

Sprint review: The baseline account and match suites pass locally and the existing Cloud Run landing page responds. Verify the first automated main deployment in the Actions run before closing the sprint.

Retrospective: Reusing the Docker checks keeps local and CI verification aligned. Cloud identity should be provisioned early so the deployment job can be verified before feature release.

To restore a known-good revision manually, run:

```sh
gcloud run services update-traffic fairway-match --project PROJECT_ID \
  --region us-central1 --to-revisions=KNOWN_GOOD_REVISION=100
```

The workflow uses `scripts/deploy-cloud-run.sh`. ChatGPT drafted the tagged rollout, rollback handling, and health check. The application keeps health checks free of database details. Traffic rollback routes requests to an earlier revision. Database changes must therefore remain compatible with the previous revision.

Express serves the UI and same-origin JSON API from one Cloud Run service. PostgreSQL holds accounts, sessions, and matches outside the container so redeployments preserve data. Docker Compose starts isolated local dependencies, while Cloud Run uses its existing server-side database secret.

## Unit 14 golfer discovery

Sign in and open **My golfer profile**. Enter your city, skill level, and optional availability, then save. Select **Show my profile to signed-in golfers** to appear in discovery. Clear the box and save to hide your profile again. Use **Find golfers** to search by city or skill. Results show up to 50 opt-in profiles and expose only display name, city, skill level and availability.

The server creates the profile table on startup for both existing and new deployments. Existing users can fill in their profiles without registering again. The round smoke test verifies legacy accounts, opt-in visibility, persistence, filtering, and the original create/join flow.

ChatGPT assisted with implementation and review of the profile schema, validation, search and regression coverage. The integrated smoke test checks that discovery requires sign-in and that the requesting golfer can control profile visibility.

Use the upcoming-matches filter to switch between all visible matches, rounds with open seats, and rounds you have joined. The filter applies to the most recent match list and keeps the current selection after refresh.


## Competitive matchmaking development — duo invitations

This is the first non-cash matchmaking slice, exposed in the existing mobile-responsive web interface. Native clients, general direct messaging and production readiness remain future work. The non-cash challenge and private team/match chat workflows are described below. No deposits, wagers or payouts are implemented.

1. Sign in as two golfers, and enable discovery with a city and skill on both profiles.
2. Find the other golfer by city or skill and choose **Invite to duo**. Enter a team name and send the invitation.
3. The recipient signs in and refreshes **My duos**; accept or decline the invitation. The sender may withdraw a pending invitation. Either active member may end their duo.
4. A third signed-in golfer can find the active duo by city only if both players have opted into discovery. Either member can opt out and remove the team from discovery.

The API derives the requesting player from the session. Golfer discovery results now include the opt-in account ID for invitations. Database uniqueness prevents duplicate or reciprocal pending/active invitations for the same pair. The sender cannot accept their own invitation, and nonmembers cannot change a duo. Multiple distinct teams per golfer are allowed. This initial interface does not include live updates, notification delivery, blocking or invite rate limits; these are required before public release.

`npm test` covers the previous workflows and the new duo API, including four players creating two teams, authorization, concurrent duplicate invitations, search visibility, and privacy opt-out. The Docker workflow additionally runs the round and duo suites against actual PostgreSQL.

## 2v2 challenge scheduling (non-cash)

Two active duos, each with two distinct golfers who opted into discovery, can now organize a competitive match in the web preview:

1. Discover a rival duo and choose **Challenge duo**.
2. Choose one of your active duos, enter the course and city, pick a future tee time in your device timezone, and select a format (scramble, best ball, match play, or stroke play).
3. Proposing counts as one confirmation. Each of the other three players signs in, refreshes **2v2 challenges**, and explicitly confirms.
4. Only after all four confirmations does the challenge display as scheduled. This coordinates the proposed game; it does not book or reserve a tee time at the course.
5. A participant may decline an unconfirmed proposal or cancel a future challenge. Pending requests expire after the proposed tee time. Ending a duo before the tee time invalidates affected open challenges.

Challenge records are visible only to the four participants. The API atomically validates membership, state, and confirmations; reciprocal proposals for the exact same teams and tee time cannot both remain open. Amounts, stakes, or wallet fields are not accepted. This slice does not prevent unrelated overlapping tee times or reserve a course, and does not yet implement rescheduling, push notifications or money. Private match chats are described below.

The challenge API test suite exercises four-person confirmation, concurrent confirmations, authorization, cross-team overlap, duplicate proposals, opt-in visibility, expiry, ending a duo, and cancellation. The Docker smoke gate also runs this suite against PostgreSQL.

## Private team and match chats

- An accepted duo automatically has a private two-person thread. A challenge automatically has a private thread for its four participants; no additional group creation is necessary.
- Open **Team chat** on a duo or **Match chat** on a challenge. Send text, refresh manually or leave the conversation open for its five-second foreground poll. The message body is rendered as text, not HTML, and limited to 1,000 characters.
- Access is checked server-side for every request. Pending duo invitations do not grant access. Ended duos and cancelled, declined, expired or invalidated challenges remain readable by their participants but cannot accept messages. A chronological page contains the newest 50 messages, with a cursor for older pages.
- The database atomically caps sending at 20 messages per account per fixed minute across all chats. Participants can report another member's message once, choosing a reason; reports are stored privately. Reports enter the restricted moderator review queue, and users can block unwanted contact.
- This is messaging between existing teammates and match participants, not unsolicited direct messages between strangers. General direct-message requests, attachments, push notifications, moderation staffing and appeals, retention/account deletion, and scaling review remain separate release work.

The API suite tests outsider denial, pre-acceptance denial, private thread separation, pagination, literal text, reporting scope, rate limiting and concurrent sends, and read-only behaviour. Docker CI runs the chat suite on PostgreSQL as well.


## Tournament partner marketplace (non-cash)

- In the signed-in web preview, open **Tournament partner finder**. Post a tournament name, course, city/state, future event time, format, preferred skill level, total team size (2–4 including the host), and optional notes. Listing creation explicitly shares the host display name and event details with signed-in golfers.
- Search open listings by city/state text, tournament format and skill preference. This is a user-posted marketplace, not a tournament feed, GPS radius search, event registration service, course reservation, or payment processor. Skill preference is informational, not an eligibility restriction.
- Request a spot; the host sees the applicant's display name and skill only if their profile is discoverable. Other applicants cannot see the queue. Hosts approve or decline requests. Applicants can withdraw, and accepted members can leave before the event. Closed requests cannot be submitted again on the same listing.
- A single conditional PostgreSQL row update enforces host authority, membership, availability and remaining capacity in every recruitment transition. Simultaneous approvals cannot overfill the team. There are up to 50 pending requests per listing; discovery returns up to 50 openings, and the personal list returns up to 100 records.
- A team chat is available to the host and approved members only. New members can see the existing conversation; people who leave lose access. An event whose start time passes or a cancelled listing becomes read-only for existing members. Tournament chats reuse the same text-only, report, pagination and account-wide sending limit features as match chats.
- Hosts can cancel their listing (not the real tournament). Pending requests expire with the event. No official calendar, tee-time booking, entry-fee collection, prize pool, stakes, deposits, wallets or payments are implemented.

API (session required):

| Method | Path | Purpose |
|---|---|---|
| GET | /api/tournaments | My listings and requests |
| GET | /api/tournaments/discover?city=&format=&skill= | Search open listings |
| POST | /api/tournaments | Post an opening |
| POST | /api/tournaments/:id/action | request, withdraw, accept, decline, leave or cancel; host accept/decline requires applicantId |
| GET / POST | /api/tournaments/:id/chat | Private team conversation |
| POST | /api/tournaments/:id/chat/:messageId/report | Report a message |

The tournament integration suite covers search, validation, applicant privacy, unauthorized actions, concurrent approvals and duplicates, capacity, withdrawal, leaving and access revocation, reporting, cancellation and expiry. Docker CI also exercises this suite against PostgreSQL. Future work: listing/edit/spam limits, moderation staffing and appeals, richer filters with real location data, event verification, larger rosters, pagination, notifications and native iOS/Android clients.

## Competitive results, records and leaderboards (non-cash)

- Once an unanimously scheduled 2v2 challenge reaches its tee time, any of its four participants can submit a 9- or 18-hole result. A match that was cancelled, was never confirmed by all four golfers, or whose duo ended before tee time is ineligible.
- Scramble, best ball and stroke play use **gross team stroke totals** (lower wins); match play uses **holes won** (higher wins). Ties are allowed. The configured format determines the scoring rule on the server. This is not hole-by-hole scoring, net handicaps or an official scorecard.
- The submitting player approves the score. The three other participants, including both members of the opposing team, must independently approve the **same revision**. Before the final approval, any participant can dispute the result for a fixed reason; no points are awarded, and a corrected submission starts a new revision with fresh approvals.
- Conditional row updates guard against duplicate submissions, stale approvals and concurrent actions. Each successful submission, confirmation and dispute writes a private server-side audit event with the score and approval snapshot in the same database statement. Verified results are immutable in this preview.
- Player and team records are derived only from verified results: games played, wins, losses, ties, and points (3 per win, 1 per tie, 0 per loss). Both golfers on a team receive its outcome. Ended duos keep their private records; scores for a round started before a duo ended can still be verified.
- Nationwide leaderboards rank by total points, then wins; equal values share the same rank. Players must have discoverable profiles; active ranked duos require both members to be discoverable. City/state text filters use the current profile city (either player's city for a duo). Personal records remain accessible to their owners even if they opt out of discovery. Each leaderboard displays up to 50 verified-result entries. No official rating, handicap, GPS radius search, prizes or wagers.
- **Trust limitation:** This is participant-confirmed, not independently verified proof that a round happened. There is no anti-collusion system, course validation, admin score correction, external scorecard integration, season-based ranking, or moderator dispute resolution yet. Public launch needs moderation and abuse review before competitive records are relied upon.

API (session required):

| Method | Path | Purpose |
|---|---|---|
| POST | /api/challenges/:id/result | Submit holes, challengerScore, opponentScore and expectedRevision (0 for the first score) |
| POST | /api/challenges/:id/result/action | confirm or dispute the current revision; dispute requires a reason |
| GET | /api/challenges | Participant-only score and verification status |
| GET | /api/records | My aggregate player and duo records |
| GET | /api/leaderboards?city= | Signed-in view of discoverable player and active duo rankings |

The result integration suite covers eligibility, gross/match-play score validation, outsider access denial, duplicate and competing submissions, stale revisions, dispute and correction, concurrent confirmations, immutable final scores, exact records, tie rankings, opt-out privacy, ended teams and audit history. The Docker PostgreSQL workflow also runs the result suite.

## Safety and moderation

- A signed-in golfer can block another known golfer from discovery, a duo, challenge, tournament roster/application, joined casual round or message. Only the blocker can remove their block. A block is private; either direction prevents new invitations, accepts, challenges, tournament recruitment, casual round joins and discovery/leaderboard exposure between affected golfers. Group matchmaking checks the whole proposed roster. Suspended accounts are similarly excluded.
- Existing shared duos, challenges and tournament chats become read-only when a block or suspension affects any member. Historical messages and commitments remain visible to their existing participants for context and reporting. Users can withdraw or decline requests, end a duo, cancel a future challenge/listing or leave a tournament/round where allowed. Hosts can cancel casual rounds; guests can leave. Existing verified records remain intact. Unblocking can reopen contact if no other restriction exists. A request already in flight when a block is committed may complete; later requests are checked against current restrictions.
- Users can report discovered or previously encountered golfers, visible tournament openings, or another participant's message. Reports are unique per reporter and target; evidence is stored as a bounded snapshot of the specific reported content, not unrelated private conversations. Existing chat reports are backfilled idempotently when the app starts.
- The **Moderator review** panel is displayed only for an account explicitly granted a database moderator role. The server enforces that role on every moderation endpoint. Moderators can dismiss a report, resolve it without removal, hide a reported message or cancel/redact a reported tournament listing, or suspend the reported account. They can restore an account from the suspension's originating report. Suspension revokes existing sessions and denies new sign-ins. A moderator cannot suspend themselves or other moderator accounts. Every review and side effect is recorded atomically with an audit event. Report snapshots remain available to authorized moderators after content removal.
- Message removal is server-side; the open chat poll invalidates previously cached pages when a removal version changes. Removed listings are no longer discoverable, and their original details are retained in the relevant report evidence rather than shown to regular participants.
- Moderator onboarding is **operator-only**. No role is created on signup and there is no default moderator. After independently verifying control of the intended staff account, an authorized database operator can provision it with a parameterized statement `INSERT INTO moderator_accounts(account_id) VALUES ($1) ON CONFLICT DO NOTHING`, binding the verified account ID. Revoke by deleting that exact role row. Never run this against an unverified account or expose database credentials. The CI suite provisions only its own disposable fixture in the local compose database.

| Method | Path | Purpose |
|---|---|---|
| GET | /api/safety | My blocks and moderator capability |
| POST | /api/safety/block | targetId plus block/unblock |
| POST | /api/safety/report | player/tournament, targetId and reason |
| POST | /api/matches/:id/action | leave or cancel a future casual round |
| GET | /api/moderation/reports?status=pending | Moderator-only review queue (50 most recent for the selected status) |
| POST | /api/moderation/reports/:id/action | Moderator-only dismiss, resolve, remove-content, suspend-account or restore-account |

The safety tests cover mutual contact restrictions, private blocks, nonmember denial, late invitation acceptance, roster checks, chat restriction, evidence snapshots and migration, report duplicates, moderator access restrictions, content removal, suspension/session revocation, role protection, restoration and audit events. Before a public beta, assign actual moderators and support contacts, define response/appeal procedures and retention, implement abuse/login/registration throttles and queue pagination, verify account recovery/deletion and complete privacy, security and operational reviews. This is a moderation tool, not a staffed moderation service or independently verified score/fraud system.
