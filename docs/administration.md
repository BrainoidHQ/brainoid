# Administration

This document is for the people who run a Brainoid Notes service. It covers the admin site, public pages, terms, account deletion, AI balances, the paid plan, card payments, coupons, and usage limits.

The user interface is in Japanese. Where it helps, this document gives the label on the screen in parentheses.

- [Admin site](#admin-site)
- [Public pages](#public-pages)
- [Consent to terms](#consent-to-terms)
- [Ways to sign in](#ways-to-sign-in)
- [Deleting an account](#deleting-an-account)
- [AI balances](#ai-balances)
- [Usage limits](#usage-limits)
- [Suspending a person](#suspending-a-person)
- [Emergency](#emergency)
- [Alerts about safety](#alerts-about-safety)

## Admin site

Brainoid Admin is where you suspend people, add to balances, create coupons, and stop public pages. It covers every Brainoid product and has an address of its own. `tofu output admin_url` prints it. No other page links to it, so keep it as a bookmark. [Open the admin site](setup-google-cloud.md#open-the-admin-site) explains how to set it up.

- **You open it with a Google account in `admin_emails`.** Google asks you to sign in before anything from Brainoid appears. Signing in to Notes or Account does not count, and a GitHub account does not work.
- **You must have registered in Notes with the same address first.** What you do is recorded under that registration. If it is missing or suspended, the admin site says so.
- **Two checks protect it.** Identity-Aware Proxy refuses everyone else before the request reaches the server. The server then checks, for every request, the signature that the proxy added and `ADMIN_EMAILS` (`admin/api/src/app.ts`). [The admin server](architecture.md#the-admin-server) explains how.
- **To remove an administrator, take them out of `admin_emails` and apply.** Both checks then refuse them.

## Public pages

Notes can be published one at a time. A public note keeps its URL (`/projects/<project>/notes/<title>`): members open the editor there, and everyone else can read the note without signing in, but cannot change it. The URL of the project (`/projects/<project>`) shows everyone else the list of its public notes. All notes start as private (`notes/core/src/notes/publishing.ts`).

- **Only owners can publish and unpublish**, just as only owners can create invitation links. Every member can see which notes are public, and the project settings list them all. Members can check what others see by adding `?view=public` to the URL.
- **AI and agents cannot publish.** They have no tool for it. They fill in the properties of a public note only when someone asks by mention, so nothing goes public unasked and unseen. Replies from `@AI` and agents are part of the text, so asking in a public note makes the reply public too.
- **Publishing one note also reveals the name of the project and puts the note in the public list.** There is no way to share a note only with people who know its URL. The dialog says so before an owner publishes.
- **Readers see only the current title, type, properties, and text.** Later edits appear within seconds. The list shows the title, the beginning of the text, and the cover image. The API never returns the members, the history, related notes, or the ID of a note. Everything it returns without sign-in comes from `notes/core/src/notes/public.ts`.
- **Links work only if the linked note is public too.** Other links become plain text. Nothing reveals whether a private note exists, but the name written in the link remains visible. For `[[/another-project/note]]`, the name of the project is removed.
- **Names of people in mentions and icons are replaced with "Member" (`メンバー`)**, including people who have left. Names written as plain text stay.
- **Everything that is not public gives the same answer.** To someone who is not a member, a private note, a missing note, a project without public notes, and a missing project look alike. The page offers to sign in, so that members who are signed out can continue.
- **Renaming keeps shared URLs working.** A title or project URL that was used while the note was public leads to the current one. Names from before the note was published are not revealed.
- **Deleting a note ends its publication.** A restored note stays private. While a project is deleted, none of its notes can be read.
- **Search engines are asked not to list public notes.** Both the page and the API send `noindex`.

- **Readers see only the smaller copy of an [image that was added to a note](../notes/docs/notes.md#images)**, in the text and in the properties. It does not contain the location where a photo was taken. They cannot open the original, and an image is readable only while a public note shows it. For images on other sites, the reader's browser connects directly to the sites that host them, as inside the app.

### Stopping a public page

If you receive a report, for example about a copyright violation, open "Public notes" (`公開ノートを開く`) on the [admin site](#admin-site) and paste the URL of the note. The page shows how to contact the owners and lets you stop the publication (`notes/core/src/notes/stopping.ts`).

- **The page becomes unreadable right away, and owners cannot publish it again.** Members can still read and edit the note in the project. This does not prevent someone from copying the text to another note and publishing that. If you find such a copy, stop it too.
- **Administrators see only what is public.** For a private note, the answer is the same as for a missing one, so a note that its owner has already unpublished cannot be stopped. While a publication is stopped, only the owners' contact details and the URL from the time of the stop are shown, so that you can hear their side.
- **A reason is required.** Every member can read it from the notice above the note (`公開が停止されています`).
- **Lifting the stop does not publish the note again.** The owners decide that.
- **The record outlives the note and the project.** `publication_stops` keeps the reason, when and by whom the publication was stopped, and when the stop was lifted. The URL contains the title, so it is kept in `stopped_urls` and deleted together with the note.

Set `CONTACT_EMAIL` to show a contact address below public notes and to owners whose publication was stopped. On Google Cloud, set `contact_email` in `terraform.tfvars`.

## Consent to terms

If `TERMS` contains a list of versions, people must accept your terms of service and privacy policy before they can use the service (`account/core/src/people/terms.ts`). If it is empty, nothing is asked. On Google Cloud, set `terms` in `terraform.tfvars`, as described in [Ask users to accept your terms](setup-google-cloud.md#ask-users-to-accept-your-terms).

- **Nobody is registered before they accept.** Neither their name nor their email address is stored. On the invitation and coupon pages, a notice below the button serves as consent.
- **The key points can be read without opening the documents.** Age requirements and where AI sends text depend on who runs the service and how it is connected. They come from `points` and are not in the code.
- **The service records who accepted which version, and when.** The records are in `agreements` and are deleted with the account. Consent to earlier versions is kept too.
- **A version is named after the day it takes effect.** If you add a version with a future date, a notice at the top of the screen says what will change. On that day, in Japan time, the version changes by itself, and everyone is asked to accept again the next time they open the app. The app asks, and the API does not refuse requests from people who have not accepted yet, so nobody loses text while they are writing.
- **People who do not accept are not locked in.** They can still open the project settings and their account page to export their notes, hand over ownership, and delete their account.

## Ways to sign in

People sign in at Brainoid Account, which has its own address and is shared by Brainoid products. [Products and signing in](architecture.md#products-and-signing-in) explains how it works. They sign in with Google. You can also offer GitHub, as described in [Add GitHub sign-in](setup-google-cloud.md#add-github-sign-in). `SIGN_IN_PROVIDERS` lists the services in use, and the server refuses all others (`account/api/src/verify.ts`).

- **Only verified email addresses count.** Google confirms that an address belongs to the person. Identity Platform treats addresses from GitHub as unverified, so Notes does not store them. They never match `ALLOWED_EMAILS` or `ADMIN_EMAILS`, and the screens for owners and administrators say that there is no verified address (`確認済みのメールアドレスなし`).
- **Accounts are never merged silently.** If the address of a GitHub account already belongs to someone who signed in with Google, the person is asked to sign in with Google first. After that, both ways open the same account.
- **People choose their own ways to sign in.** On the account page, under "Ways to sign in" (`ログイン方法`), they can add a service or remove one. The last one cannot be removed. Adding Google also gives an account that started with GitHub a verified address.
- **The name and photo start with those of the service, and people can change them.** They are copied once, when the person registers. After that, the person edits the name and decides whether to show the photo under "Name and photo" (`名前と写真`) on the account page. Changes made at the service are not copied.
- **People can see where they are signed in.** The account page lists the browsers under "Signed-in devices" (`ログインしている端末`) and can sign any of them out. Open pages there close at once. Signing out in one product signs that browser out of every product.
- **Two registered accounts cannot be combined.** A person who signed up twice has to choose one, share its projects with an invitation, and delete the other.

## Deleting an account

People delete their account with "Delete account" (`退会する`) on the account page, after signing in again with the same service. It signs them out on every device, takes effect immediately, without a waiting period, and cannot be undone (`account/api/src/withdrawal.ts`).

| What                                                                                          | What happens                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name, email address, photo, logins, consent, conversations with AI, and rewriting suggestions | Deleted                                                                                                                                                                                                                                                                                                                                     |
| Projects with no other members, including deleted ones that could still be restored           | Deleted with their notes and history                                                                                                                                                                                                                                                                                                        |
| Projects with other members where this person is the only owner                               | The account cannot be deleted while such a project exists. First make someone else an owner, or delete the project                                                                                                                                                                                                                          |
| Images and recordings they added to shared notes                                              | Kept with the note, without their name. They count toward the [space](../notes/docs/notes.md#storage) of an owner of the project, and the owners can delete them                                                                                                                                                                            |
| Text written in shared notes                                                                  | Kept. In the history and as the creator of a note, the name becomes "Former user" (`退会した人`)                                                                                                                                                                                                                                            |
| Invitation links they created                                                                 | Stop working                                                                                                                                                                                                                                                                                                                                |
| Apps they connected                                                                           | Can no longer read anything                                                                                                                                                                                                                                                                                                                 |
| Agents they approved                                                                          | Pause until a current owner approves them again                                                                                                                                                                                                                                                                                             |
| Username                                                                                      | The name is deleted, and only a hash of it is kept. Nobody can take the name again, not even the same person. Otherwise, someone else could pose as the person behind an `@username` that remains in shared notes                                                                                                                           |
| Sign-in record in the user list of Identity Platform                                          | Kept. The list is shared with other Brainoid products, and deleting the record would lock the person out of them                                                                                                                                                                                                                            |
| AI balance                                                                                    | What is left of the balance they bought is refunded to the card they paid with, except for less than 1 yen. Everything else is set to 0. The record of what was added and used is kept under an ID and a hash of the sign-in ID. It has no name, email address, or note title, and it prevents the same person from getting the trial twice |
| Brainoid Plus                                                                                 | Ends at once, including free time that was left. The record of used coupons is kept like the AI balance, so that signing up again does not give a coupon twice                                                                                                                                                                              |
| Card payments                                                                                 | End at once. The rest of the month is not refunded. The customer, including the card, is deleted from Stripe. Records of past payments stay there, and the invoices still contain the email address                                                                                                                                         |
| Amount written per day                                                                        | Today's amount is kept under a hash of the sign-in ID until the next day, so that signing up again does not reset the daily limit. For earlier days, only an ID and the amount are kept until the next cleanup                                                                                                                              |
| Database backups                                                                              | Replaced from the oldest, and gone after about 30 days                                                                                                                                                                                                                                                                                      |

Except when accepting an invitation or a coupon, a new account can be registered only within five minutes of signing in. This prevents a browser that someone left signed in from registering them just by being opened.

## AI balances

AI is charged by use. Each person has a balance in yen, and each use of AI takes what it cost from that balance. There is no monthly fee for AI, and [Brainoid Plus](#brainoid-plus) does not include any. Turn this on with `ai_balance` in `terraform.tfvars`, which sets how many yen one dollar of AI costs. The features for notes never depend on the balance.

- **The person who asked pays.** For `@AI`, rewriting, chat, minutes from a recording, a mention of an agent, and "Run now" (`今すぐ実行`), that is the person who asked. When an agent runs by itself, at a set time or because something happened to a note, the person who approved it pays. For [tidying notes automatically](../notes/docs/ai.md#tidying-notes-automatically), the owner who turned it on pays.
- **When the balance runs out, only AI stops.** People can keep writing, and nobody is charged for more.
- **A failure on our side is free.** If AI was busy, could not be reached, or was interrupted, nothing is taken from the balance. The cost still counts toward `total_month`, because you pay for it.
- **New people get a trial once.** Signing up again with the same sign-in account does not give it again. The trial and balances that people received expire after six months, and they are used before balances that were bought.
- **AI that runs by itself has its own limit.** It covers agents that run by themselves and tidying notes. It starts at 500 yen per month, and each person can set it between 0 and 10,000 yen on the account page. This AI also pauses when the balance is below 100 yen, so that some is left for questions. A notice at the top of the screen says so once.

The account page shows the balance, what it was used for this month, and each use. People who can no longer open a note do not see its title there.

If you [set up Stripe](setup-google-cloud.md#accept-card-payments), people can buy a balance of 500, 1,000, or 3,000 yen on the account page ([Card payments](#card-payments)). Otherwise, a balance comes from the trial, from [coupons](#coupons), and from administrators, who can add up to 10,000 yen at a time from "People" (`利用者を開く`) on the [admin site](#admin-site). Added balances cannot be taken back.

### Limits for everyone together

`total_month` in `ai_limits_usd` is a monthly limit for the whole service, and `trial_total_month` is the part of it that trials may use. However many people sign up, the cost of trials stops there. When `total_month` is reached, AI stops for everyone who uses a trial or a received balance. A balance that someone bought always works, and the server logs an error so that you notice.

### Without balances

If you run Notes for yourself or your team, leave `ai_balance` out. Each person can then use AI up to `person_month`, and the amount is renewed on the 1st of each month, in Japan time. The account page shows the share that is left, and people cannot buy or receive a balance. Deleting an account and signing up again does not reset it.

### Where the balance is kept

Balances belong to Brainoid Account, which other Brainoid products will share. The code is in `account/core`, at the top of the repository, and the tables are in the `account` schema of the same database. Product code calls `hold`, `settle`, and `cancel` from that package and never touches the tables (`notes/core/src/ai/spending.ts`). `account.entries` records every change, and the app can only add to it.

## Brainoid Plus

Brainoid Plus is a monthly plan for 680 yen including tax. It raises three limits and changes nothing else:

|                                                                                   | Free    | Brainoid Plus |
| --------------------------------------------------------------------------------- | ------- | ------------- |
| [Space for images and recordings](../notes/docs/notes.md#storage)                 | 1 GB    | 30 GB         |
| [Earlier versions of notes](../notes/docs/notes.md#history), in projects they own | 30 days | 1 year        |
| One [recording or video](../notes/docs/notes.md#recordings) for minutes           | 200 MB  | 2 GB          |

The features for notes are the same for everyone, and AI is always paid for by use. Turn it on with `plus` in `terraform.tfvars`, which sets the limits and the price. If you leave `plus` out, Brainoid Plus appears nowhere.

- **People get it by card or with a coupon.** Free time from coupons and paid time follow each other and never overlap, so nobody pays for a day that is already free.
- **Nobody is charged by surprise.** When free time ends, the person returns to the free space unless they signed up with a card themselves.
- **No file is deleted when it ends.** Someone who keeps more than the free space can still open, download, and delete everything, but cannot add anything until they make room.
- **Old versions of notes are deleted 30 days after it ends,** if no other owner of the project has Brainoid Plus. They are deleted the next day if the owner with Brainoid Plus leaves the project or deletes their account.
- **A notice appears in Notes** 7 days before free time ends, when Brainoid Plus has ended, and when a payment failed. It is shown until the person closes it or opens the account page.

The dates are kept by Brainoid Account: `plus_until` in `account.accounts` for free time, and `account.cards` for paid time. All the limits are settings of Brainoid Account (`plusShape` in `account/core/src/env.ts`), because they are decided together with the price. Product code asks `hasPlus` and `hadPlus` in `account/core` and never reads the tables (`notes/core/src/plus.ts`, `app/src/parts/storage.ts`).

## Card payments

If you [set up Stripe](setup-google-cloud.md#accept-card-payments), people can pay for Brainoid Plus and buy an AI balance by card on their account page. Until then, no button for paying appears. Everything that talks to Stripe is in `account/core/src/payments`.

- **Card numbers never reach Brainoid.** People enter their card, change it, cancel, and download receipts on pages hosted by Stripe. Brainoid sends Stripe their email address and an internal ID, or only the ID if the account has no email address, in which case Stripe asks for one. It stores only the IDs of the customer and the subscription, the price, and the dates.
- **Brainoid Plus is paid on the day someone signs up, and then once a month.** If they still have free time from a coupon, the first payment is on the day it ends. Stripe cannot wait for less than 2 days, so with less free time than that, the first payment is about 2 days after signing up, and the days in between are free.
- **People can cancel at any time and keep Brainoid Plus until the end of the month they paid for.** They can undo the cancellation until that day. Partial months are not refunded. If you decide to refund someone, do it in the Stripe Dashboard.
- **If a payment fails, Brainoid Plus continues for 7 days.** The account page and a notice show what happened and how to change the card. If the payment does not succeed within 7 days, the person returns to the free space. Until Stripe reports the failure, the server assumes that the payment succeeded, so that people who paid never have to wait for the report.
- **A new price applies only to people who sign up after the change.** Everyone else keeps paying the price they agreed to. To move them to the new price, tell them first, as your terms require, and then change their subscriptions in the Stripe Dashboard.
- **An AI balance is bought once, never by itself.** It has no expiry date. When the person deletes their account, what is left goes back to the card they paid with. If Stripe refuses a refund, or if the card does not accept it, the server writes an error to the log, and you have to return the money yourself.
- **People can hold up to 10,000 yen that they bought and have not used.** This limits the damage from mistakes and stolen cards. The balances that people received do not count.
- **The admin site shows how much is unused in total.** You may have to return this money later, so keep it. In Japan, you have to notify the Local Finance Bureau within two months if the total is over 10 million yen at the end of March or September. The server writes an error to the log when the total reaches 5 million yen.
- **Refund a balance in the Stripe Dashboard,** for example when someone bought it by mistake and has not used it. The balance goes down by the amount you refund, but never below what was already used. If a cardholder disputes a payment, the rest of it cannot be used anymore, until you win the dispute.
- **Suspending a person stops further payments.** The month they paid for is not refunded, and lifting the suspension does not start the payments again.
- **Stripe has the final say.** When Stripe reports a change, the server asks Stripe for the current state instead of trusting the order of reports. If a report is lost, the state is corrected when the person opens the account page.

## Coupons

A coupon gives an AI balance, free months of Brainoid Plus, or both. It is a link that also contains a code of 16 characters. People in `ADMIN_EMAILS` create coupons from "Coupons" (`クーポンを開く`) on the [admin site](#admin-site).

- **People can use a coupon at any time.** Someone new opens the link, which also lets them register without an invitation and create their own projects. They do not join the projects of the person who gave it to them. Someone who already uses Brainoid opens the link, or enters the code on their account page.
- **Choose what each person gets.** A balance of 500, 1,000, 3,000, or 5,000 yen can be used for six months from the day the coupon is used. Brainoid Plus is free for 1, 3, 6, or 12 months.
- **Free months are added to the time that is left,** up to about 12 months ahead. If someone pays by card, their next payment moves back by the same number of months. If they canceled, the free months follow the paid ones, and the payments do not start again. Someone whose last payment failed has to fix it first.
- **A coupon works for 30 days and for the number of people you set.** If the same person uses it twice, it counts once, even after deleting their account and signing up again. The server stores only a hash, so you can see the link and the code only right after you create it.
- **Canceling a coupon stops further use.** People who have already used it keep what they got.
- **Guessing codes is slow.** After 20 wrong codes from one network, only one attempt a minute is allowed.

## Usage limits

Limits for each person and each network keep heavy use by a few from stopping the service or driving up its cost. Ordinary use does not reach them. The values are in `account/core/src/limits/limits.ts`, and the environment variable `LIMITS_SCALE` multiplies them all at once.

| What is counted                                          | Limit                                                                                                                 | Beyond the limit                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Data sent to people who are not signed in                | 60 MB for each IP address, recovering at 100 KB per second                                                            | Refused with 429                                                  |
| Sign-ups without an invitation, when sign-up is open     | 50 people for each IP address, recovering at one every 5 minutes                                                      | Refused with 429                                                  |
| API calls by a signed-in person                          | 600 for each person, recovering at 10 per second. Up to 4 at the same time                                            | Refused with 429. Calls beyond 4 at the same time wait their turn |
| Actions such as creating or renaming notes, or asking AI | 300 for each person, recovering at one every 2 seconds. Heavy actions count as several                                | Refused with 429. Reading still works                             |
| Calls by [other AI apps](../notes/docs/outside-ai.md)    | The same as API calls and server time of a signed-in person, counted separately. 50 connected apps for each person    | Refused with 429. The person's own pages are not affected         |
| Server time spent on reading and writing text            | 20 seconds for each person, recovering at 0.1 seconds per second                                                      | The API refuses. Sync stays connected and waits                   |
| Connections to the sync server, and data sent to it      | 300 connections in a row for each IP address. 50 open pages and 200 MB for each person                                | Disconnected. The page waits about a minute and reconnects        |
| Size of one note                                         | 1 MB, or about 300,000 characters of ordinary Japanese text                                                           | Only that update is refused. Making the note smaller still works  |
| Amount written per day: updates, history, and imports    | 300 MB for each person                                                                                                | Nothing can be added until the next day, in Japan time            |
| Images and recordings that are kept                      | 1 GB for each person, in all projects together (`storage_gb_per_person`), or 30 GB with Brainoid Plus                 | Nothing can be added until the person deletes something           |
| AI costs, and AI requests at the same time               | See [AI and agents](../notes/docs/ai.md) and [AI balances](#ai-balances). 5 requests at the same time for each person | Only AI stops                                                     |

- **Refused text is not lost.** The web app keeps it in the browser, waits, and sends it again.
- **Counts exist only in the memory of a server.** They are forgotten when the server stops, and two servers allow twice as much. IP addresses are never stored. The database keeps only the amount written per day (`daily_writing`) and the time with refusals (`daily_refusals`, where any number of refusals within a minute counts as one minute). Both are kept for 30 days for administrators and then deleted by the daily cleanup.
- **The IP address is trusted only if the device in front of the server wrote it.** On Cloud Run, there is nothing to set. Behind another device, set `CLIENT_IP_HEADER` to the header that this device always writes.
- **Every new API route needs a limit.** Add `limited.visiting` to routes that work without signing in. `authenticated` counts routes that need sign-in. Also add `writing` to routes that add text, and `changing` to routes that add rows.
- **Sudden increases send an alert.** Heavy users are logged. Administrators are alerted when refusals rise suddenly and when the database grows beyond 20 GB (`database_alert_gb`). Alerts go to email (`alert_email`), Slack (`alert_slack`), or both.

With your own domain, Cloud Armor refuses a network that sends more than 6,000 requests per minute before the requests reach the app. Without one, every request reaches the app and costs a little, even if it is refused.

## Suspending a person

If someone causes trouble by using too much even within the limits, people in `ADMIN_EMAILS` can suspend them from "People" (`利用者を開く`) on the [admin site](#admin-site). The page lists AI costs, the amount written, and the time spent at the limits over the last 30 days, highest first (`account/core/src/people/people.ts`).

- **A suspended person can do nothing from that moment.** Open pages are disconnected, AI jobs stop, and agents they approved pause. They cannot delete their account either. If they pay by card, no further payment is taken. They cannot sign up again with any service they used for this account, but this does not prevent them from using a different account.
- **Nothing is deleted, and you can lift the suspension at any time.** What they wrote and their projects are unchanged, and their agents work again from the next scheduled time. Text that was not sent because of the suspension is sent when they open the app in the same browser, for up to 30 days.
- **A reason is required.** The person sees it when they open the app, together with the `CONTACT_EMAIL` address. If no address is set, the page warns you before you suspend them.
- **Their public notes stay readable.** Stop those one by one, as described in [Stopping a public page](#stopping-a-public-page).
- **Administrators see only the name, verified email address, balance, and amounts used.** What the person wrote and which projects they are in are not shown. Search terms can be email addresses, so they are kept out of the URL and therefore out of access logs.
- **An administrator cannot be suspended.** Remove them from `ADMIN_EMAILS` first. Who suspended whom, who lifted it, and when are logged by ID only.

**Someone who keeps hitting the limits is suspended automatically.** After being refused in 60 different minutes of one day, in Japan time, a person is suspended for 24 hours (`account/core/src/guard/suspending.ts`). You get an alert, and "People" shows when it ends. Select `再開` to end it now, or `停止し続ける` to keep it. At most three people a day are suspended this way, because more than that usually means that the refusals are our own fault. Calls from [other AI apps](../notes/docs/outside-ai.md) do not count, because the person cannot see what an app does. Card payments continue unless you select `停止し続ける`. Administrators are never suspended.

If a suspended person asks for what they wrote, lift the suspension, let them export it from the project settings, and suspend them again. Do the same if they ask to delete their account.

## Emergency

"Emergency" (`緊急ページを開く`) on the [admin site](#admin-site) stops one part of every product at a time: AI, [other AI apps](../notes/docs/outside-ai.md), new sign-ups, card payments, adding files, public notes, or the whole service. It can also sign everyone out, which disconnects other AI apps too. It needs no deployment and takes effect in a few seconds (`account/core/src/guard/`).

- **Nothing is deleted.** Select `再開` to undo a stop. Only signing everyone out cannot be undone, and people can sign in again right away.
- **Text being written is not lost.** It stays in each browser and is sent after the stop ends.
- **Every action sends an alert.** If you did not do it, someone else is using an administrator account.

[When something goes wrong](incidents.md) explains which one to use, and what to do next.

## Alerts about safety

Alerts about safety come separately from ordinary errors, and their text says what to do. There are few of them, so that you read each one:

- Signs of an attack that go beyond what ordinary use causes, such as forged sign-ins, one person trying to open other people's projects, or any request that reaches the admin site around its entrance (`shared/server/src/guard/signs.ts`). The same sign is reported at most once an hour.
- Automatic suspensions, and everything done on the emergency page.
- Balances that do not match their records, checked once a day.
- Security updates that could not be applied automatically.
- In `prod`, changes to Google Cloud that did not come from the approved workflow (`infra/modules/environment/monitoring.tf`).

To add one, call `alarm()` from `shared/server/src/guard/alarms.ts`. Never put an email address or the contents of a note in it.
