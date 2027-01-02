# When something goes wrong

This is for the person who runs a Brainoid Notes service, for the moment when an alert arrives or a problem is found. The commands assume `prod`. Set these first, in a terminal signed in to Google Cloud:

```sh
project=<project-id of prod>
region=asia-northeast1
```

- [What an alert means](#what-an-alert-means)
- [Stop something first](#stop-something-first)
- [Someone reached the admin site](#someone-reached-the-admin-site)
- [An administrator account is taken over](#an-administrator-account-is-taken-over)
- [Someone changed Google Cloud](#someone-changed-google-cloud)
- [One person attacks the service](#one-person-attacks-the-service)
- [A secret or sign-in information leaked](#a-secret-or-sign-in-information-leaked)
- [A flaw lets people see what they should not](#a-flaw-lets-people-see-what-they-should-not)
- [Data is lost or damaged](#data-is-lost-or-damaged)
- [The balances do not add up](#the-balances-do-not-add-up)
- [A vulnerability could not be fixed automatically](#a-vulnerability-could-not-be-fixed-automatically)
- [Tell people](#tell-people)
- [After it is over](#after-it-is-over)

## What an alert means

Alerts about safety arrive under a name that ends in `のセキュリティに関する通知`. The text says what happened and whether you have to do anything. Most attacks are refused, and you need to do nothing.

| The alert says                                                         | What to do                                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| It ends with `対応は不要です` ("no action needed")                     | Nothing                                                                                                                                           |
| Someone was suspended automatically                                    | Nothing. It ends after 24 hours. If it was a mistake, lift it ([One person attacks](#one-person-attacks-the-service))                             |
| The automatic suspension stopped, because too many people were refused | The cause may be ours. Check "People" on the admin site, and [roll back](#a-flaw-lets-people-see-what-they-should-not) if a new version caused it |
| The admin site was reached around its entrance                         | [Someone reached the admin site](#someone-reached-the-admin-site)                                                                                 |
| Something was done on the emergency page                               | If it was not you, [An administrator account is taken over](#an-administrator-account-is-taken-over)                                              |
| Someone changed the configuration or permissions directly              | If it was not you, [Someone changed Google Cloud](#someone-changed-google-cloud)                                                                  |

## Stop something first

Open "Emergency" (`緊急ページを開く`) on the [admin site](administration.md#admin-site). You can stop one thing at a time, and it takes effect in a few seconds. Nothing is deleted, and you can undo it at any time.

| Stop                                         | When                                                      | What still works                                                                             |
| -------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| AI                                           | The cost of AI rises suddenly                             | Reading and writing                                                                          |
| Other AI apps (`外部のAIとの連携`)           | Someone reads notes in bulk through a connected app       | Everything in Notes itself. The connections remain                                           |
| New sign-ups (`新規登録`)                    | Fake accounts keep appearing                              | Everything for people who already registered                                                 |
| Card payments (`カードでの支払い`)           | Someone seems to pay with stolen cards                    | Brainoid Plus for those who have it, monthly payments, and canceling                         |
| Adding files (`ファイルの追加`)              | Floods of files arrive                                    | Viewing the files that are there                                                             |
| Public notes (`公開ノート`)                  | Public notes are abused in large numbers                  | Everything for members                                                                       |
| The whole service (`サービス全体`)           | People can see what belongs to others, or data is damaged | The admin site. Text being written stays in each browser and is sent later                   |
| Sign everyone out (`全員をログアウトさせる`) | Sign-in information may have leaked                       | Everything, after signing in again and connecting other AI apps again. This cannot be undone |

If the admin site does not open, stop the whole service in Google Cloud. This closes Notes, Account, and Drive for everyone outside:

```sh
for service in brainoid-app brainoid-notes-sync; do
  gcloud run services update $service --ingress internal --project $project --region $region
done
```

To undo it, run the same commands with `--ingress internal-and-cloud-load-balancing`.

## Someone reached the admin site

The server refuses these requests by itself, but they mean that the entrance (Identity-Aware Proxy) is off, or that someone is allowed through who should not be.

1. Check that the entrance is on. `iapEnabled` must be `true`:

   ```sh
   gcloud run services describe brainoid-admin --project $project --region $region --format json | grep -i iap
   ```

2. Check who may pass. Only the people in `admin_emails` should appear:

   ```sh
   gcloud iap web get-iam-policy --resource-type cloud-run --service brainoid-admin --project $project --region $region
   ```

3. If either is wrong, run `構成を適用する` (`infra-apply.yml`) for the environment. It puts both back. Then find out who changed them ([Someone changed Google Cloud](#someone-changed-google-cloud)).

## An administrator account is taken over

The attacker can suspend people, add to balances, and stop features, but cannot read private notes from the admin site.

1. Change the password of the Google account, and sign out all its devices at <https://myaccount.google.com/device-activity>. If you cannot get in, use <https://accounts.google.com/signin/recovery>.
2. If you still have another owner account, remove the lost one from the project: `gcloud projects remove-iam-policy-binding $project --member user:<address> --role roles/owner`.
3. Remove the address from `admin_emails`, and apply ([Change values or infrastructure](setup-google-cloud.md#change-values-or-infrastructure)).
4. Continue with [Someone changed Google Cloud](#someone-changed-google-cloud), because the same account usually reaches it too.
5. On the admin site, look for balances and coupons that you did not add, and cancel the coupons.

## Someone changed Google Cloud

In `prod`, only the approved workflow changes anything. The alert arrives when a person does it directly, or when a program other than the workflow changes permissions or keys.

1. See what the account did:

   ```sh
   gcloud logging read 'logName:"cloudaudit.googleapis.com%2Factivity" AND protoPayload.authenticationInfo.principalEmail="<who>"' \
     --project $project --freshness 7d --format 'table(timestamp, protoPayload.methodName, protoPayload.resourceName)'
   ```

2. If it was not you, secure the account as in [An administrator account is taken over](#an-administrator-account-is-taken-over).
3. Look for what the attacker may have left behind, and remove it. There should be no key that a person made, and no member you do not know:

   ```sh
   gcloud projects get-iam-policy $project --format 'table(bindings.role, bindings.members)' --flatten bindings
   for account in $(gcloud iam service-accounts list --project $project --format 'value(email)'); do
     gcloud iam service-accounts keys list --iam-account $account --managed-by user --project $project
   done
   ```

4. Run `構成を適用する` (`infra-apply.yml`) and read the details. Everything that differs is something the attacker changed. Approve to put it back.
5. If the database or a backup was touched, go to [Data is lost or damaged](#data-is-lost-or-damaged).

## One person attacks the service

Someone who is refused for 60 minutes in one day is suspended automatically for 24 hours. At most three people a day are suspended this way, and never an administrator. More than that usually means a fault of our own.

- **To lift it**, open "People" (`利用者を開く`) on the admin site, choose `停止中の利用者`, and select `再開`. The same person is not suspended again on that day.
- **To keep it**, select `停止し続ける`. It then no longer ends by itself.
- **To find the person in an alert**, search for the number at the end of the alert.

If the attack comes from many networks or accounts, stop new sign-ups. Cloud Armor already refuses a network that sends more than 6,000 requests per minute.

## A secret or sign-in information leaked

- **Sign-in information:** sign everyone out on the emergency page. This also disconnects [other AI apps](../notes/docs/outside-ai.md), because someone who got in could have connected one of their own. The database holds only hashes, so a copy of the database alone does not let anyone sign in.
- **A key for Stripe:** stop card payments, and [replace the key](setup-google-cloud.md#change-the-price-or-the-keys) at once. Then look for refunds and customers that you do not know in the Stripe Dashboard.
- **A secret in the repository:** GitHub refuses the push when it recognizes a secret. If one got through, revoke it where it was issued **before** removing it from the repository. Everyone can read the history, so removing it is not enough.
- **Access to GitHub:** change the password, and revoke tokens and sessions at <https://github.com/settings/security>. Then check the [audit log](https://docs.github.com/en/organizations/keeping-your-organization-secure/managing-security-settings-for-your-organization/reviewing-the-audit-log-for-your-organization) and the latest commits on `main`. `prod` changes only when someone promotes a version.

## A flaw lets people see what they should not

1. Stop the whole service, or only public notes if the flaw is there.
2. If the latest version caused it, go back to the previous one. The database keeps its shape, and the previous version can read it:

   ```sh
   for service in brainoid-app brainoid-notes-sync brainoid-notes-worker brainoid-admin; do
     gcloud run revisions list --service $service --project $project --region $region --limit 3
   done
   gcloud run services update-traffic <service> --to-revisions <revision>=100 --project $project --region $region
   ```

3. Otherwise, fix it. Do not describe the flaw in a commit, a pull request, or an issue until the fix runs in `prod`. Use a [draft security advisory](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/creating-a-repository-security-advisory) instead.
4. Undo the stop, and [tell people](#tell-people) if anyone could have seen something.

## Data is lost or damaged

A backup is made every day and kept for 30 days. You can also go back to any moment in the last 7 days. Both remain even if the database itself is deleted. Images and recordings that were deleted cannot be restored, so that what people delete is really gone.

Going back also removes what people wrote after that moment. If only one note is damaged, use its history in the app first. Deleted notes and projects can be restored in the app for 30 days.

> [!NOTE]
> Going back takes a while. When we practiced with a small database, item 3 alone took 28 minutes. `gcloud` stops waiting after 10 minutes and shows `ERROR`, but the work continues. Do not start it again. Wait with the command in item 3 until it ends.

1. Stop the whole service on the emergency page, so that nothing more is written.
2. Back up the current state, in case you need it later:

   ```sh
   gcloud sql backups create --instance brainoid --description "before restoring" --project $project
   ```

3. Make a copy of the database as it was just before the damage. This does not touch the running database. The time is in UTC, and cannot be later than what the first command shows, which is usually a few minutes ago:

   ```sh
   gcloud sql instances get-latest-recovery-time brainoid --project $project
   gcloud sql instances clone brainoid brainoid-restored --point-in-time '2027-01-31T18:00:00Z' --project $project
   ```

   Wait until the copy is finished. It restarts near the end, so it refuses connections for some minutes even when its status is already `RUNNABLE`:

   ```sh
   gcloud sql operations list --instance brainoid-restored --filter operationType=CLONE --project $project
   gcloud sql operations wait <operation-id> --timeout unlimited --project $project
   ```

4. Check the copy in Cloud SQL Studio, for example that the lost rows are there.
5. Put the copy in place of the running database. **This replaces everything in it.** It also ends the stop from item 1, because the stop is stored in the database:

   ```sh
   gcloud sql backups create --instance brainoid-restored --project $project
   gcloud sql backups list --instance brainoid-restored --project $project
   gcloud sql backups restore <backup-id> --restore-instance brainoid --backup-instance brainoid-restored --project $project
   ```

6. If people pay by card, open [Webhooks](https://dashboard.stripe.com/webhooks) in the Stripe Dashboard, and resend the messages from after that moment. Balances that people bought since then come back, and nothing is added twice.
7. Open the app and check a few notes. Then delete the copy, which costs money while it exists. The first command also makes its backups go away with it. Otherwise they stay, and they contain people's notes. Check that the name is `brainoid-restored` in both commands:

   ```sh
   gcloud sql instances patch brainoid-restored --no-deletion-protection --no-retain-backups-on-delete --no-final-backup --project $project
   gcloud sql instances delete brainoid-restored --project $project
   ```

To go back to a daily backup instead, skip items 3 and 4, and restore an ID from `gcloud sql backups list --instance brainoid`. If the instance itself was deleted, apply the configuration to create it again under the same name, and restore one of its backups into it ([Cloud SQL documentation](https://docs.cloud.google.com/sql/docs/postgres/backup-recovery/restoring)).

**Practice items 2 to 4 once before you open the service**, and once a year after that. They do not affect anyone. Delete the copy afterwards.

## The balances do not add up

Every night, the service compares each balance with the record of what was added and used. The app always writes both together, so a difference means that someone changed the database directly, or that our calculation is wrong.

1. Find the rows in Cloud SQL Studio:

   ```sql
   select c.id, c.person_id, c.kind, c.amount, c.remaining, coalesce(sum(e.yen), 0) as recorded
   from account.credits c left join account.entries e on e.credit_id = c.id
   group by c.id having c.remaining <> coalesce(sum(e.yen), 0);
   ```

2. Check who opened the database, as in [Someone changed Google Cloud](#someone-changed-google-cloud). If nobody did, the calculation is wrong: stop AI, and fix it before you correct the balances.
3. The record is right. The app cannot change or delete it, only add to it.

## A vulnerability could not be fixed automatically

Once a day, `updates.yml` merges the security updates from Dependabot that passed every check, and deploys them to `dev`. Once a week, it rebuilds the image if Debian has fixed something in it. You hear about it only when it needs you:

- **An update waits** (label `needs-maintainer`): it is a large version change, or it failed the checks twice. Read the log of the failed check, fix the code on the same pull request, and merge it.
- **A serious vulnerability remains**: there is no fixed version yet, or another package insists on the old one. In the second case, add the fixed version to `overrides` in `pnpm-workspace.yaml` and run all tests.
- **A fixed version runs in `dev`**: check it, and promote it to `prod`.

## Tell people

Write only what you know for sure, and say when you will write again. Do not wait until you know everything. Post it where people already look, and email the people concerned if their data was seen.

When something does not work:

> Brainoid Notesは、いま一時的に止まっています。不具合を見つけ、広がらないようにするためです。書いている途中の文章は、お使いの端末に残っていて、再開すると送られます。ブラウザのデータは消さないでください。次のお知らせは、◯時ごろに出します。

When someone may have seen data:

> ◯月◯日、Brainoid Notesで、ほかの人が一部の情報を見られる状態になっていたことがわかりました。
>
> - 見られた可能性がある情報：◯◯
> - 期間：◯月◯日◯時から◯月◯日◯時まで
> - 対象の方：◯◯（対象の方には、個別にもお知らせします）
> - 見られていない情報：◯◯
>
> 原因は直し、いまは見られません。お客さまにしていただくことは、◯◯です（ありません）。ご迷惑をおかけして、申し訳ありません。お問い合わせは ◯◯ へお願いします。

When it is over:

> Brainoid Notesを再開しました。原因は◯◯で、◯◯によって直しました。同じことが起きないように、◯◯をします。

In Japan, some leaks must be reported to the [Personal Information Protection Commission](https://www.ppc.go.jp/personalinfo/legal/leakAction/), for example leaks caused by an attack or leaks that concern more than 1,000 people. The first report is due within 3 to 5 days after you learn of it, and the final one within 30 days, or 60 days after an attack. Read their page, and ask a lawyer if you are not sure.

## After it is over

1. Undo every stop on the emergency page.
2. Write down what happened, how you noticed, and what would have made it shorter. Keep it out of the public repository if it describes a flaw that others could still use.
3. If you noticed it by chance, add an alarm for it in `account/core/src/guard/`. Alarms are only for what needs a person, or for what was done automatically. Everything else is an ordinary log.
