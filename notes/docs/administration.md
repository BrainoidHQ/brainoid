# Administration

This document is for the people who run a Brainoid Notes service. It covers the admin page, public pages, terms, account deletion, plans, coupons, card payments, and usage limits.

The user interface is in Japanese. Where it helps, this document gives the label on the screen in parentheses.

- [Admin page](#admin-page)
- [Public pages](#public-pages)
- [Consent to terms](#consent-to-terms)
- [Ways to sign in](#ways-to-sign-in)
- [Deleting an account](#deleting-an-account)
- [Plans and coupons](#plans-and-coupons)
- [Usage limits](#usage-limits)
- [Suspending a person](#suspending-a-person)

## Admin page

The admin page is at `/admin`. There you can suspend people, create coupons, and stop public pages. Only the people listed in `ADMIN_EMAILS` can open it. No other page links to it, so enter the URL directly.

- **The API enforces access.** Every route under `/api/admin/` checks that the person is an administrator before it even says whether something exists (`admin` in `apps/api/src/http/app.ts`). Someone else who knows the URL can neither see nor do anything.
- **Anyone else who opens the page returns to the list of projects**, as with a URL that does not exist.

## Public pages

Notes can be published one at a time. A public note keeps its URL (`/projects/<project>/notes/<title>`): members open the editor there, and everyone else can read the note without signing in, but cannot change it. The URL of the project (`/projects/<project>`) shows everyone else the list of its public notes. All notes start as private (`apps/api/src/notes/publishing.ts`).

- **Only owners can publish and unpublish**, just as only owners can create invitation links. Every member can see which notes are public, and the project settings list them all. Members can check what others see by adding `?view=public` to the URL.
- **AI and agents cannot publish.** They have no tool for it. They fill in the properties of a public note only when someone asks by mention, so nothing goes public unasked and unseen. Replies from `@AI` and agents are part of the text, so asking in a public note makes the reply public too.
- **Publishing one note also reveals the name of the project and puts the note in the public list.** There is no way to share a note only with people who know its URL. The dialog says so before an owner publishes.
- **Readers see only the current title, type, properties, and text.** Later edits appear within seconds. The list shows the title, the beginning of the text, and the cover image. The API never returns the members, the history, related notes, or the ID of a note. Everything it returns without sign-in comes from `apps/api/src/notes/public.ts`.
- **Links work only if the linked note is public too.** Other links become plain text. Nothing reveals whether a private note exists, but the name written in the link remains visible. For `[[/another-project/note]]`, the name of the project is removed.
- **Names of people in mentions and icons are replaced with "Member" (`メンバー`)**, including people who have left. Names written as plain text stay.
- **Everything that is not public gives the same answer.** To someone who is not a member, a private note, a missing note, a project without public notes, and a missing project look alike. The page offers to sign in, so that members who are signed out can continue.
- **Renaming keeps shared URLs working.** A title or project URL that was used while the note was public leads to the current one. Names from before the note was published are not revealed.
- **Deleting a note ends its publication.** A restored note stays private. While a project is deleted, none of its notes can be read.
- **Search engines are asked not to list public notes.** Both the page and the API send `noindex`.

As inside the app, the reader's browser loads images directly from the sites that host them.

### Stopping a public page

If you receive a report, for example about a copyright violation, open "Public notes" (`公開ノートを開く`) on the admin page and paste the URL of the note. The page shows how to contact the owners and lets you stop the publication (`apps/api/src/notes/stopping.ts`).

- **The page becomes unreadable right away, and owners cannot publish it again.** Members can still read and edit the note in the project. This does not prevent someone from copying the text to another note and publishing that. If you find such a copy, stop it too.
- **Administrators see only what is public.** For a private note, the answer is the same as for a missing one, so a note that its owner has already unpublished cannot be stopped. While a publication is stopped, only the owners' contact details and the URL from the time of the stop are shown, so that you can hear their side.
- **A reason is required.** Every member can read it from the notice above the note (`公開を止められています`).
- **Lifting the stop does not publish the note again.** The owners decide that.
- **The record outlives the note and the project.** `publication_stops` keeps the reason, when and by whom the publication was stopped, and when the stop was lifted. The URL contains the title, so it is kept in `stopped_urls` and deleted together with the note.

Set `CONTACT_EMAIL` to show a contact address below public notes and to owners whose publication was stopped. On Google Cloud, set `contact_email` in `terraform.tfvars`.

## Consent to terms

If `TERMS` contains a list of versions, people must accept your terms of service and privacy policy before they can use the service (`apps/api/src/auth/terms.ts`). If it is empty, nothing is asked. On Google Cloud, set `terms` in `terraform.tfvars`, as described in [Ask users to accept your terms](setup-google-cloud.md#ask-users-to-accept-your-terms).

- **Nobody is registered before they accept.** Neither their name nor their email address is stored. On the invitation and coupon pages, a notice below the button serves as consent.
- **The key points can be read without opening the documents.** Age requirements and where AI sends text depend on who runs the service and how it is connected. They come from `points` and are not in the code.
- **The service records who accepted which version, and when.** The records are in `agreements` and are deleted with the account. Consent to earlier versions is kept too.
- **A version is named after the day it takes effect.** If you add a version with a future date, a notice at the top of the screen says what will change. On that day, in Japan time, the version changes by itself, and everyone is asked to accept again the next time they open the app. The app asks, and the API does not refuse requests from people who have not accepted yet, so nobody loses text while they are writing.
- **People who do not accept are not locked in.** They can still open the project settings and their account page to export their notes, hand over ownership, and delete their account.

## Ways to sign in

People sign in with Google. You can also offer GitHub, as described in [Add GitHub sign-in](setup-google-cloud.md#add-github-sign-in). `SIGN_IN_PROVIDERS` lists the services in use, and the server refuses all others (`apps/api/src/auth/verify.ts`).

- **Only verified email addresses count.** Google confirms that an address belongs to the person. Identity Platform treats addresses from GitHub as unverified, so Notes does not store them. They never match `ALLOWED_EMAILS` or `ADMIN_EMAILS`, and the screens for owners and administrators say that there is no verified address (`確かめられたメールアドレスなし`).
- **Accounts are never merged silently.** If the address of a GitHub account already belongs to someone who signed in with Google, the person is asked to sign in with Google first. After that, both ways open the same account.
- **People choose their own ways to sign in.** On the account page, under "Ways to sign in" (`ログインの方法`), they can add a service or remove one. The last one cannot be removed. Adding Google also gives an account that started with GitHub a verified address.
- **The name and photo start with those of the service, and people can change them.** They are copied once, when the person registers. After that, the person edits the name and decides whether to show the photo under "Name and photo" (`名前と写真`) on the account page. Changes made at the service are not copied.
- **Two registered accounts cannot be combined.** A person who signed up twice has to choose one, share its projects with an invitation, and delete the other.

## Deleting an account

People delete their account with "Delete account" (`退会する`) on the account page, after signing in again with the same service. It takes effect immediately, without a waiting period, and cannot be undone (`apps/api/src/auth/withdrawal.ts`).

| What                                                                                                                                | What happens                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, email address, photo, records of consent, conversations with AI, rewriting suggestions, and the remaining time on the AI plan | Deleted                                                                                                                                                                                                           |
| Projects with no other members, including deleted ones that could still be restored                                                 | Deleted with their notes and history                                                                                                                                                                              |
| Projects with other members where this person is the only owner                                                                     | The account cannot be deleted while such a project exists. First make someone else an owner, or delete the project                                                                                                |
| Recordings they added to shared notes                                                                                               | Kept with the note, without their name. The owners of the project can delete them                                                                                                                                 |
| Text written in shared notes                                                                                                        | Kept. In the history and as the creator of a note, the name becomes "Former user" (`退会した人`)                                                                                                                  |
| Invitation links they created                                                                                                       | Stop working                                                                                                                                                                                                      |
| Agents they approved                                                                                                                | Pause until a current owner approves them again                                                                                                                                                                   |
| Username                                                                                                                            | The name is deleted, and only a hash of it is kept. Nobody can take the name again, not even the same person. Otherwise, someone else could pose as the person behind an `@username` that remains in shared notes |
| Sign-in record in the user list of Identity Platform                                                                                | Kept. The list is shared with other Brainoid products, and deleting the record would lock the person out of them                                                                                                  |
| AI costs of the current month                                                                                                       | Only the amount and a hash of the sign-in ID are kept until the next month, so that signing up again does not reset the allowance. For others who used AI in the deleted projects, until their next renewal       |
| Amount written per day                                                                                                              | Today's amount is kept under a hash of the sign-in ID until the next day, so that signing up again does not reset the daily limit. For earlier days, only an ID and the amount are kept until the next cleanup    |
| Card payments                                                                                                                       | End right away, without a refund. The customer, including the card, is deleted from Stripe. Records of past payments stay there, and the invoices still contain the email address                                 |
| Database backups                                                                                                                    | Replaced from the oldest, and gone after about 30 days                                                                                                                                                            |

Except when accepting an invitation or a coupon, a new account can be registered only within five minutes of signing in. Other devices of a person who deleted their account are still signed in, and this prevents them from registering the person again just by being opened.

## Plans and coupons

Each person is on one of two plans: the free plan or the AI plan. The features for notes are the same. Only the monthly AI allowance differs. Set the amounts with `ai_limits_usd` in Terraform.

- **AI costs come from the allowance of the person who asked.** For `@AI`, rewriting, and chat, that is the person who asked. For agents, it is the person who approved the agent. `agent_runs.payer_id` records whose allowance was used. Creating more projects does not increase the allowance.
- **When the allowance runs out, only AI stops.** People can keep writing, and nobody is charged for more. The allowance is renewed on the 1st of each month, in Japan time. For people who [pay by card](#card-payments), it is renewed on their billing day instead.
- **When the AI plan ends, the person returns to the free plan.** Everything they wrote and all their projects stay as they are. The current plan is the one in `plan_grants` that ends last, so no job is needed to switch plans (`apps/api/src/plans/plans.ts`).

There is also a monthly limit for everyone on the free plan together (`free_total_month`). However many people sign up for free, the cost stops there, and the allowance of people on the AI plan is safe.

### Card payments

If you [set up Stripe](setup-google-cloud.md#accept-card-payments), people can pay for the AI plan by card from their account page. Until then, nothing about payment appears on the screen. Everything that talks to Stripe is in `apps/api/src/plans/payments.ts` and `apps/api/src/plans/stripe.ts`.

- **Card numbers never reach Brainoid Notes.** People enter their card, change it, cancel, and download receipts on pages hosted by Stripe. Brainoid Notes sends Stripe their email address and an internal ID, or only the ID if the account has no email address, in which case Stripe asks for one. It stores only the IDs of the customer and the subscription, the price, the start of the paid month, and the next date.
- **The first payment is on the day they sign up, and then once a month.** Each payment comes with one month's AI allowance, counted from the billing day (`usageStart` in `apps/api/src/ai/runs.ts`). What they used before they signed up does not count. When the paid plan ends, their usage is counted from the 1st of the month again, including what they used while they paid.
- **People can cancel at any time and keep the plan until the end of the month they paid for.** They can undo the cancellation until that day. Partial months are not refunded. If you decide to refund someone, do it in the Stripe Dashboard.
- **If a payment fails, the plan continues for 7 days.** During that time they can use only what is left of the previous month's allowance, and the next month's allowance starts when the payment succeeds. Until Stripe reports the failure, the server assumes that the payment succeeded, so that people who paid never have to wait for the report. What they used before the report counts toward the previous month. The account page shows what happened and how to change the card. If the payment does not succeed within 7 days, the person returns to the free plan.
- **A new price applies only to people who sign up after the change.** Everyone else keeps paying the price they agreed to. To move them to the new price, tell them first, as your terms require, and then change their subscriptions in the Stripe Dashboard.
- **People who pay by card cannot use coupons**, because they would pay for a period that is already free. They can use one after they cancel, and the free period starts when the paid one ends.
- **Suspending a person stops further payments.** The month they paid for is not refunded. Lifting the suspension does not start the payments again.
- **Stripe has the final say.** When Stripe reports a change, the server asks Stripe for the current state instead of trusting the order of reports. If a report is lost, the state is corrected when the person opens the account page.

### Coupons

A coupon is a link that gives the AI plan for free. People in `ADMIN_EMAILS` create coupons from "Coupons" (`クーポンを開く`) on the admin page.

- **A coupon also lets people sign up.** Someone who receives one can register without an invitation and create their own projects. They do not join the projects of the person who gave it to them.
- **The period starts on the day the coupon is used.** Choose one month, three months, six months, one year, or no end. If the person is already on the AI plan, the period is added to the end of it.
- **A link works for 30 days and for the number of people you set.** If the same person uses it twice, it counts once. The server stores only a hash, so you can see the link only right after you create it.
- **Canceling a coupon stops further use.** People who have already used it keep their plan.

Deleting an account and signing up again with the same sign-in account does not restore the AI allowance used this month, the amount that can still be written today, or the number of uses of a coupon. Paying by card again starts a new month's allowance.

## Usage limits

Limits for each person and each network keep heavy use by a few from stopping the service or driving up its cost. Ordinary use does not reach them. The values are in `apps/api/src/limits/limits.ts`, and the environment variable `LIMITS_SCALE` multiplies them all at once.

| What is counted                                          | Limit                                                                                                               | Beyond the limit                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Data sent to people who are not signed in                | 60 MB for each IP address, recovering at 100 KB per second                                                          | Refused with 429                                                  |
| Sign-ups without an invitation, when sign-up is open     | 50 people for each IP address, recovering at one every 5 minutes                                                    | Refused with 429                                                  |
| API calls by a signed-in person                          | 600 for each person, recovering at 10 per second. Up to 4 at the same time                                          | Refused with 429. Calls beyond 4 at the same time wait their turn |
| Actions such as creating or renaming notes, or asking AI | 300 for each person, recovering at one every 2 seconds. Heavy actions count as several                              | Refused with 429. Reading still works                             |
| Server time spent on reading and writing text            | 20 seconds for each person, recovering at 0.1 seconds per second                                                    | The API refuses. Sync stays connected and waits                   |
| Connections to the sync server, and data sent to it      | 300 connections in a row for each IP address. 50 open pages and 200 MB for each person                              | Disconnected. The page waits about a minute and reconnects        |
| Size of one note                                         | 1 MB, or about 300,000 characters of ordinary Japanese text                                                         | Only that update is refused. Making the note smaller still works  |
| Amount written per day: updates, history, and imports    | 300 MB for each person                                                                                              | Nothing can be added until the next day, in Japan time            |
| AI costs, and AI requests at the same time               | See [AI and agents](ai.md) and [Plans and coupons](#plans-and-coupons). 5 requests at the same time for each person | Only AI stops                                                     |

- **Refused text is not lost.** The web app keeps it in the browser, waits, and sends it again.
- **Counts exist only in the memory of a server.** They are forgotten when the server stops, and two servers allow twice as much. IP addresses are never stored. The database keeps only the amount written per day (`daily_writing`) and the time with refusals (`daily_refusals`, where any number of refusals within a minute counts as one minute). Both are kept for 30 days for administrators and then deleted by the daily cleanup.
- **The IP address is trusted only if the device in front of the server wrote it.** On Cloud Run, there is nothing to set. Behind another device, set `CLIENT_IP_HEADER` to the header that this device always writes.
- **Every new API route needs a limit.** Add `limited.visiting` to routes that work without signing in. `authenticated` counts routes that need sign-in. Also add `writing` to routes that add text, and `changing` to routes that add rows.
- **Sudden increases send an alert.** Heavy users are logged. Administrators are alerted when refusals rise suddenly and when the database grows beyond 20 GB (`database_alert_gb`). Alerts go to email (`alert_email`), Slack (`alert_slack`), or both.

The app alone cannot stop a flood of requests from many networks. [Open sign-up to everyone](setup-google-cloud.md#open-sign-up-to-everyone) explains how to stop one before it reaches the app.

## Suspending a person

If someone causes trouble by using too much even within the limits, people in `ADMIN_EMAILS` can suspend them from "People" (`利用者を開く`) on the admin page. The page lists AI costs, the amount written, and the time spent at the limits over the last 30 days, highest first (`apps/api/src/auth/people.ts`).

- **A suspended person can do nothing from that moment.** Open pages are disconnected, AI jobs stop, and agents they approved pause. They cannot delete their account either. They cannot sign up again with any service they used for this account, but this does not prevent them from using a different account.
- **Nothing is deleted, and you can lift the suspension at any time.** What they wrote and their projects are unchanged, and their agents work again from the next scheduled time. Text that was not sent because of the suspension is sent when they open the app in the same browser, for up to 30 days.
- **A reason is required.** The person sees it when they open the app, together with the `CONTACT_EMAIL` address. If no address is set, the page warns you before you suspend them.
- **Their public notes stay readable.** Stop those one by one, as described in [Stopping a public page](#stopping-a-public-page).
- **Administrators see only the name, verified email address, plan, and amounts used.** What the person wrote and which projects they are in are not shown. Search terms can be email addresses, so they are kept out of the URL and therefore out of access logs.
- **An administrator cannot be suspended.** Remove them from `ADMIN_EMAILS` first. Who suspended whom, who lifted it, and when are logged by ID only.

If a suspended person asks for what they wrote, lift the suspension, let them export it from the project settings, and suspend them again. Do the same if they ask to delete their account.
