# Setting up Google Cloud

This guide deploys Brainoid Notes to Google Cloud. There are three environments, `dev`, `staging`, and `prod`, and each uses one Google Cloud project.

- [Before you begin](#before-you-begin)
- [1. Create the infrastructure](#1-create-the-infrastructure)
- [2. Enable Google sign-in](#2-enable-google-sign-in)
- [3. Enable the AI model](#3-enable-the-ai-model)
- [4. Connect GitHub](#4-connect-github)
- [5. Add staging and prod](#5-add-staging-and-prod)
- [6. Apply infrastructure changes with GitHub Actions](#6-apply-infrastructure-changes-with-github-actions)
- [Add GitHub sign-in](#add-github-sign-in)
- [Receive alerts in Slack](#receive-alerts-in-slack)
- [Invite your first users](#invite-your-first-users)
- [Accept card payments](#accept-card-payments)
- [Promote a version](#promote-a-version)
- [Scale up prod](#scale-up-prod)
- [Open sign-up to everyone](#open-sign-up-to-everyone)
- [Upgrade to a version that adds infrastructure](#upgrade-to-a-version-that-adds-infrastructure)
- [Use your own domain for dev or staging](#use-your-own-domain-for-dev-or-staging)
- [Troubleshooting](#troubleshooting)

## Before you begin

You need:

- `gcloud`, and Terraform 1.11 or later
- A Google Cloud project with billing enabled, and the Owner role on it
- A GitHub repository for the code. `gh api repos/<owner>/brainoid --jq .id` prints the repository ID that goes into `terraform.tfvars`
- If the repository is private, a paid GitHub plan: Pro for a personal account, or Team or higher for an organization. On the free plan, private repositories cannot use the environments that step 4 needs ([GitHub documentation](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment))

Each environment has its own database, so every environment adds to the cost. We recommend creating only `dev` with steps 1 to 4, checking that it works, and then adding `staging` and `prod` in step 5. While few people use the service, you can skip `staging` and promote from `dev` to `prod`.

### Sharing a project with other Brainoid products

A Google Cloud project can be shared with other Brainoid products. The names of everything Notes creates start with `brainoid-notes`, and permissions for deployment and databases cover only Notes. Two things are shared:

- **Sign-in:** the list of users, and the app name on the sign-in screen. Notes checks for itself whether a person may use it. People who delete their Notes account stay in the list, because they may use another product.
- **The quota for AI models:** if another product makes many requests, replies in Notes can be delayed.

## 1. Create the infrastructure

Run the commands in `notes/`.

```sh
gcloud auth login
gcloud auth application-default login
infra/bootstrap.sh <project-id>

cd infra/terraform/environments/dev
cp terraform.tfvars.example terraform.tfvars   # replace the values with your own
terraform init -backend-config="bucket=<project-id>-tfstate"
terraform apply
```

The first `terraform apply` creates the database and takes a while. If it stops with "API has not been used" or "it is disabled", wait a few minutes for the API to become available and run `terraform apply` again.

Commit the generated `.terraform.lock.hcl`. Git ignores `terraform.tfvars`, because it contains email addresses.

## 2. Enable Google sign-in

Do this step in the Google Cloud console. A project has only one set of sign-in settings, and it is shared with other products. Skip anything that is already done.

> [!WARNING]
> Do not delete existing domains or clients. Other products use them.

1. In **Google Auth Platform**, register the app name and contact details. The app name appears when people sign in to any of the products, so choose a name such as "Brainoid". While the publishing status is **Testing**, only registered test users can sign in. Change it to **In production** once you know who will use the service.
2. Under **Clients**, create a client of the type **Web application**. Set the authorized redirect URI to `https://<project-id>.firebaseapp.com/__/auth/handler`.
3. Open **Identity Platform** and enable it if necessary. Under **Providers**, add Google, and enter the client ID and secret from the previous step.
4. In **Identity Platform**, go to **Settings** > **Security** and add the domain of Notes to **Authorized domains**. It is the URL printed by `terraform output app_url`, without `https://`.
5. On the **Providers** page, open the application setup details and check that `authDomain` is `<project-id>.firebaseapp.com`. If it differs, change `auth_domain` in `infra/terraform/modules/environment/main.tf` and the redirect URI from step 2 to match it.

## 3. Enable the AI model

Do this step in the console too, because you have to accept terms of use.

1. In Model Garden on Google Cloud, open **Claude Sonnet 5.6** and enable it. See the [Google Cloud documentation](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude) for the steps.
2. On the quotas page, check that the number of requests allowed for this model is not 0. If it is, request an increase.
3. Only if the project belongs to a Google Cloud organization: the web search used by `@AI` and agents is blocked by an organization policy at first. While it is blocked, AI answers from the notes alone. Ask an organization policy administrator to add `publishers/anthropic:web_search` to `constraints/vertexai.allowedPartnerModelFeatures` ([Google Cloud documentation](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/web-search)). Projects created with a personal account need no change.

[Minutes from recordings](ai.md#minutes-from-recordings) also use **Gemini 3.5 Transcribe**, a model by Google. Check its quota in the same way. If it cannot be used, only the minutes fail.

To use Opus 5.6 instead, you must also agree on the same page to share inputs and outputs. Until you do, requests are refused with 403 ([Claude documentation](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)).

### Cost limits

`ai_limits_usd` limits the cost of AI. The defaults are:

| Limit                                                        | Name                                     | Default                                          |
| ------------------------------------------------------------ | ---------------------------------------- | ------------------------------------------------ |
| One reply                                                    | `reply`                                  | $0.30                                            |
| One run of an agent                                          | `agent_run`                              | $0.50                                            |
| Minutes from one recording                                   | Not set here. It follows from the length | About $0.42 per hour, plus $0.08                 |
| One person per month, on the free plan                       | `free_month`                             | $0.50                                            |
| One person per month, on the AI plan                         | `plan_month`                             | $5                                               |
| All agents approved by one person, per day                   | `agent_day`                              | $1, counted as part of the monthly limit above   |
| Everyone together, per month                                 | `total_month`                            | $10 for `dev`, $20 for `staging`, $50 for `prod` |
| Everyone on the free plan together, per month, as part of it | `free_total_month`                       | 40% of `total_month`, which is $20 for `prod`    |

When `total_month` is reached, AI stops for everyone, including people on the AI plan. As you give out more coupons, use the number of people × `plan_month` as a guide and adjust it. When `free_total_month` is reached, AI stops only for people on the free plan.

An agent that looks up the news every morning is expected to cost about $0.20 per run, or about $6 per month. This covers three searches and reading the results, and the actual cost depends on how much the agent looks up. Web searches cost $10 per 1,000 and count toward the limits above.

As an extra precaution, set up a budget alert in Google Cloud Billing. To see costs separately from other products, filter by the label `product` with the value `brainoid-notes`.

### Where data goes

- **Search terms go to an external search service.** When `@AI` or an agent searches the web, the terms are sent to a search service chosen by Anthropic. The region setting below does not apply to them. To prevent this, turn off "Also search the web" (`Webも調べる`) when you approve an agent, and turn off AI in the project settings for `@AI`.
- **Text used for questions is processed outside Japan.** Claude cannot currently be limited to Tokyo. With the default, `ai_location = "global"`, it runs in any region with free capacity. Set `us` or `eu` to keep processing inside that region, at a price 10% higher.

- **Recordings are stored in the region of the service**, Tokyo by default, and stay there until someone deletes them. For the transcription, they are sent to Gemini on Google Cloud, which runs in any region with free capacity, even if you connect directly to Anthropic. The text of the conversation goes to the same place as the text used for questions.

### Reading whole articles

The steps above connect to Claude through Google Cloud. AI can then search the web and read excerpts from the results, but not whole articles. If you connect directly to Anthropic instead, `@AI` and agents can read the whole text of articles that they find by searching or that your notes link to. You can switch at any time.

Three things change:

- **Text used for questions is sent directly to Anthropic** and is not processed inside Google Cloud.
- **AI is billed separately from Google Cloud.** You buy credits in advance in the Claude Console.
- **The location can only be `global` or `us`**, not `eu`.

You do not create an API key. The AI server identifies itself as a Google Cloud service account and receives a token that is valid for a short time ([Claude documentation](https://platform.claude.com/docs/en/manage-claude/wif-providers/gcp)). Follow these steps for each environment:

1. Look up the ID that the server identifies itself with.

   ```sh
   gcloud iam service-accounts describe \
     brainoid-notes-worker@<project-id>.iam.gserviceaccount.com \
     --project=<project-id> --format='value(uniqueId)'
   ```

2. Create an organization in the [Claude Console](https://platform.claude.com/) and buy credits under **Billing**. Create a workspace for each environment and set a monthly limit on it.
3. Under **Settings** > **Capabilities**, check that web search and web fetch are not turned off.
4. On the [Workload identity page](https://platform.claude.com/keys/workload-identity), select **Connect workload** and then **Google Cloud**. Enter these values and connect them to the workspace from step 2.

   | Field       | Value                                                        |
   | ----------- | ------------------------------------------------------------ |
   | Issuer      | `https://accounts.google.com`                                |
   | Audience    | `https://api.anthropic.com`                                  |
   | `sub`       | The ID from step 1                                           |
   | `email`     | `brainoid-notes-worker@<project-id>.iam.gserviceaccount.com` |
   | OAuth scope | `workspace:developer`                                        |

5. Check that the environment runs a version that includes this feature. Then write the four IDs in `terraform.tfvars` and run `terraform apply`. The organization ID is under **Settings** > **Organization**.

   ```hcl
   ai_anthropic = {
     organization_id    = "00000000-0000-0000-0000-000000000000"
     federation_rule_id = "fdrl_..."
     service_account_id = "svac_..."
     workspace_id       = "wrkspc_..."
   }
   ```

To switch back, remove `ai_anthropic` and run `terraform apply` again. Reading an article costs only as much as its length. Long articles are cut at 20,000 tokens, or about $0.05. PDF files cannot be cut, so they can exceed the limit for one reply or run.

### Turning AI off

To run without AI, write `ai_enabled = false` in the module of the environment's `main.tf` under `environments/`. Nothing related to AI then appears on the screen.

## 4. Connect GitHub

GitHub Actions proves its identity to Google Cloud with its own tokens, so you do not create a key file.

1. In the repository, go to **Settings** > **Environments** and create `notes-dev`. The whole repository shares one list of environments, so the name starts with the product.
2. Add the seven values from `terraform output github_variables` to the variables of that environment.
3. Add the variable `NOTES_DEPLOY_ENABLED` with the value `true` to the repository.
4. Block direct pushes to `main`, and allow only pull requests that passed CI. Select five required checks: `notes-changes`, `notes-check`, `notes-e2e`, `notes-image`, and `notes-terraform`. When a pull request does not change `notes/`, all of them except `notes-changes` are skipped and count as passed.

For the first deployment, open **Actions** on GitHub, select the workflow `Notes: devへ配備` (`notes-deploy.yml`), and run it on `main`. After that, every change to `notes/` that reaches `main` is deployed to `dev` automatically.

Open the URL from `terraform output app_url` and sign in with an account listed in `allowed_emails` or `admin_emails`.

## 5. Add staging and prod

For each environment, repeat steps 1 to 3 and items 1 and 2 of step 4. The directories are `environments/staging` and `environments/prod`, and the GitHub environments are `notes-staging` and `notes-prod`. Items 3 and 4 of step 4 are already done.

`prod` runs on its own domain. Before you run `terraform apply` in step 1, read [Prepare the domain for prod](#prepare-the-domain-for-prod).

Next, let the new environment receive versions from the previous one. The previous environment is `dev` for `staging`, and `staging` for `prod`. If you skip `staging`, it is `dev` for `prod`.

1. Run `terraform output deployer` in the new environment. In the previous environment, write the value as `next_deployer` in `terraform.tfvars` and run `terraform apply`.
2. Add two variables to the GitHub environment of the new environment:

   | Name                      | Value                                                            |
   | ------------------------- | ---------------------------------------------------------------- |
   | `SOURCE_APP_URL`          | The same value as `APP_URL` in the previous environment          |
   | `SOURCE_IMAGE_REPOSITORY` | The same value as `IMAGE_REPOSITORY` in the previous environment |

To add `staging` in between later, do both steps for `staging`, and then do them again for `prod` with `staging` as the previous environment.

### Prepare the domain for prod

`prod` runs on its own domain from the start. The domain remains in the links you share and in the URLs of public notes.

> [!WARNING]
> If you change the domain after people start using the service, none of those links will open.

1. Write the domain in `terraform.tfvars` for `prod` and run `terraform apply`.

   ```hcl
   domain = "notes.example.com"
   ```

2. Run `terraform output domain_ip_address` and add the IP address to DNS as an A record for the domain.
3. Open `https://<domain>` in a browser. The domain is ready when the certificate error is gone and the Cloud Run sample page appears. The certificate can take several tens of minutes.
4. Add the domain to **Authorized domains**, as in item 4 of step 2. Add the values from `terraform output github_variables` to the GitHub variables without changing them.

**Promote the first version only after the sample page appears.** Before that, the deployment cannot check that the server responds, and fails.

The load balancer in front of the domain costs roughly $18 per month even when nobody uses it.

## 6. Apply infrastructure changes with GitHub Actions

GitHub Actions now deploys the app. It can also apply changes to the infrastructure (`infra/terraform`) and its values (`terraform.tfvars`). You then have a record of who changed what and when, and you no longer depend on the computer that holds `terraform.tfvars`.

A change is applied in this order. If nothing has changed, the process ends after the plan.

1. **Plan:** list the changes, using read-only permissions.
2. **Wait for approval:** stop until a reviewer approves on GitHub.
3. **Apply:** plan again, and apply only if the result is the same as what was approved.

> [!IMPORTANT]
> The apply job gets powerful permissions that can change almost anything in the Google Cloud project. Only approved runs of `notes-terraform.yml` on `main` of this repository can use them. Forks, pull requests, and other branches cannot. Even so, let only people you trust write to `main` or approve runs.

If the repository is public, anyone can read the logs of GitHub Actions. The logs show only the types and names of what changes. Email addresses, other values, and error details go to a place that only people with access to the Google Cloud project can open, and they are deleted after 90 days.

### Set it up

Do this for each environment. Item 4 is needed only once.

1. On your computer, check that `terraform plan` for the environment says "No changes". If changes remain, run `terraform apply` first.
2. In `notes/` on your computer, run the following. It creates the permissions for GitHub Actions and stores your `terraform.tfvars` in Secret Manager.

   ```sh
   infra/bootstrap-actions.sh dev
   ```

3. In the repository, go to **Settings** > **Environments** and set up two environments:
   - `notes-dev`: add the two values printed at the end of item 2 to its variables. `GCP_PROJECT_ID` is the one you already added in step 4.
   - `notes-dev-terraform`: create it. Add the people who approve to **Required reviewers**. Set **Deployment branches and tags** to **Selected branches and tags**, and add only `main`. If you work alone, leave **Prevent self-review** off.
4. Add the variable `NOTES_TERRAFORM_ENABLED` with the value `true` to the repository.
5. Open **Actions** on GitHub, select the workflow `Notes: 構成を反映する` (`notes-terraform.yml`), and run it on `main` for the environment. The move is complete when it reports that there are no changes (`変更はありません`).
6. Delete `terraform.tfvars` from your computer. If you keep it and it later differs from the stored one, you cannot tell which is right.

From now on, do not run `terraform apply` on your computer.

### Change values or infrastructure

Where this guide says to write something in `terraform.tfvars` and run `terraform apply`, do this instead:

1. In Secret Manager on Google Cloud, open `brainoid-notes-tfvars`, copy the current value, and add the edited text as a new version. Or use these commands:

   ```sh
   cd infra/terraform/environments/dev
   gcloud secrets versions access latest --secret=brainoid-notes-tfvars --project=<project-id> --out-file=terraform.tfvars
   # edit terraform.tfvars
   gcloud secrets versions add brainoid-notes-tfvars --project=<project-id> --data-file=terraform.tfvars
   rm terraform.tfvars
   ```

2. Run the workflow `Notes: 構成を反映する` (`notes-terraform.yml`) on GitHub.
3. Open the details (`くわしい内容`) and read them. If they are right, approve under **Review deployments**. **Take extra care when something is deleted or recreated.**

When a change to `infra/terraform` reaches `main`, the same process runs for `dev` automatically before the deployment. For `staging` and `prod`, run it by hand before you promote a version.

While a run waits for approval, deployments to the same environment wait too. If you do not want the change, reject it. As long as the stored values or `infra/terraform` still differ, the next deployment asks for approval again.

## Add GitHub sign-in

People can sign in with GitHub in addition to Google. This is optional. [Ways to sign in](administration.md#ways-to-sign-in) explains how accounts work.

You register an app on GitHub and enter its ID and secret in the Google Cloud console. Google Cloud keeps the secret. **Copy it straight from one page to the other**, and never put it in `terraform.tfvars`, the repository, or a chat.

Finish [step 2](#2-enable-google-sign-in) first, and then do this for each environment. The settings in the console are shared with other products, so if GitHub is already there, go to item 4.

1. On GitHub, open **Settings** > **Developer settings** > **OAuth apps** of the account or organization that will own the app, and select **New OAuth app** ([GitHub documentation](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)). An OAuth app has only one callback URL, so create one for each environment.
2. Enter a name such as "Brainoid" and the URL of Notes. People see both when they sign in. Set **Authorization callback URL** to `https://<project-id>.firebaseapp.com/__/auth/handler`. Leave **Enable Device Flow** off.
3. Create a client secret. In another tab, open **Identity Platform** > **Providers** in Google Cloud and add **GitHub**. Copy the client ID and the client secret into it, check that the provider is enabled, and save.
4. Add this line to `terraform.tfvars` and apply it. The button for GitHub appears below the one for Google.

   ```hcl
   sign_in_providers = ["google", "github"]
   ```

Before you remove GitHub from the list, tell the people who use it to add Google on the account page. Without another way to sign in, they cannot open their account until you put GitHub back.

## Receive alerts in Slack

When a server stops responding or reports an error, an alert goes to the address in `alert_email`. If you set `alert_slack`, it also goes to Slack. You can use either one alone.

You connect Slack in the Google Cloud console. Google Cloud keeps the Slack credentials, so they appear neither in `terraform.tfvars` nor in the Terraform state. To connect, you must be an owner or administrator of the Slack workspace ([Google Cloud documentation](https://docs.cloud.google.com/monitoring/support/notification-options)).

Finish [step 1](#1-create-the-infrastructure) first, and then do this for each environment:

1. In Slack, create a channel for the alerts.
2. In Google Cloud, open **Monitoring** > **Alerting** and select **Edit notification channels**. In the Slack section, select **Add new**, choose the workspace, and select **Allow**.
3. Back in Google Cloud, enter the channel in **Slack Channel Name** and a name in **Cloud Alerting Display Name**. The display name must differ from those of other Slack channels in the same project.
4. If the channel is private, send `/invite @Google Cloud Monitoring` in it. Select **Send test notification**, and save once the message arrives.
5. Add the display name to `terraform.tfvars` and apply it. Do not remove `alert_email` yet.

   ```hcl
   alert_slack = "Brainoid Notes"
   ```

6. To stop the emails, remove `alert_email` and apply again.

Apply items 5 and 6 separately. If the environment was created by a version without `alert_slack`, changing both at once tries to delete the email channel while it is still in use, and the change fails. If that happens, restore `alert_email` and start again from item 5. Alerts keep arriving by email until then.

## Invite your first users

Each environment has its own users and projects, and nothing moves from `dev` to `prod`. **Give people a coupon for `prod` from the start.** This section assumes that you have finished step 5 and promoted a version to `prod`.

1. Write your email address as `admin_emails` in `terraform.tfvars` for `prod` and apply it. Only the people listed there can create coupons, suspend people, and stop public pages.

   ```hcl
   admin_emails = ["you@example.com"]
   ```

   - If people will publish notes, also set `contact_email`, the address for reporting problems. It appears below public notes where anyone can see it, so check first that it receives mail.
   - If people should accept your terms of service and privacy policy, also set `terms`, as described in [Ask users to accept your terms](#ask-users-to-accept-your-terms).

2. Check that the publishing status from item 1 of step 2 is **In production**. While it is **Testing**, Google refuses to sign your users in.
3. Add `/admin` to the URL of Notes in `prod` to open the admin page. Open "Coupons" (`クーポンを開く`), choose the period and the number of people, and create a coupon. Send the link to the people you invite. You can see the link only now.
4. They open the link, sign in, and choose "Use coupon" (`クーポンを使う`). This registers them, and they can create their own projects.

Administrators do not get the AI plan automatically. Create a coupon for yourself and use it. The same applies to `dev`.

If you sent a link to the wrong person, cancel it on the same page (`取り消す`).

### Ask users to accept your terms

Put your terms of service and privacy policy where anyone can read them without signing in, write them as `terms` in `terraform.tfvars`, and apply it. People are asked to accept them before they register. The service records who accepted which version, and when.

```hcl
terms = [
  {
    version     = "2027-01-15"
    url         = "https://example.com/terms"
    privacy_url = "https://example.com/privacy"
    points = [
      "Only people aged 18 or over can use this service",
      "When you use AI, text needed for the answer is sent to Anthropic, PBC, a company in the United States",
    ]
  },
]
```

- `version` is the day the terms take effect.
- `points` are shown next to the accept button, for people who do not open the documents. Always include the minimum age, and that AI sends text to a company abroad. Which company receives it depends on how you connected AI in step 3. The app shows these texts as they are, so write them in the language of your users.

To change the terms, keep the current version and add the new one below it:

```hcl
  {
    version     = "2027-06-01"
    url         = "https://example.com/terms/2027-06-01"
    privacy_url = "https://example.com/privacy"
    points      = ["Only people aged 18 or over can use this service"]
    changes     = "The price of the AI plan will change"
  },
```

As soon as you apply this, a notice at the top of the screen shows the date, the text in `changes`, and links to the new documents. On that day, in Japan time, the new version takes effect and everyone is asked to accept it. Follow your own terms on how many days of notice to give. Keep the earlier documents readable at their URLs until then.

People who do not accept can still open the project settings and their account page, where they can export their notes and delete their account.

## Accept card payments

People can pay for the AI plan by card, through [Stripe](https://stripe.com). This is optional: without it, nothing about payment appears on the screen. [Card payments](administration.md#card-payments) describes how payments behave. This section assumes that you have finished step 1.

Do this for `dev` first. A **sandbox** in Stripe behaves like the real thing but moves no money, and you can use one as soon as you have a Stripe account, before your business details are reviewed. `dev` and `staging` accept only sandbox keys, and `prod` accepts only live keys.

> [!IMPORTANT]
> Anyone who has a Stripe key can act on your account. Copy keys only into the prompts of `infra/stripe.sh`. Do not put them in files, `terraform.tfvars`, chats, or issues.

1. Create a [Stripe account](https://dashboard.stripe.com/register), and open a sandbox from the account picker in the Dashboard.
2. On the [API keys](https://dashboard.stripe.com/apikeys) page, get two keys. Keep the page open so that you can copy them in item 3.
   - **The setup key** creates the product and the pages, and is stored nowhere. In a sandbox, use the full-access key that already exists (`sk_test_...`).
   - **The service key** stays in use. Select **Create secret key**, choose custom permissions, and search for and add only these four: `customer_write`, `subscription_write`, `checkout_session_write`, and `customer_portal_write`. It starts with `rk_test_`.
3. In `notes/` on your computer, run the following and paste the two keys when it asks. What you paste does not appear on the screen. You need `gcloud`, `curl`, and `jq`, and the Owner role on the project.

   ```sh
   infra/stripe.sh dev <project-id>
   ```

   The script checks the permissions of the service key, creates what Stripe needs, and stores the service key and the key that verifies messages from Stripe in Secret Manager. Only the API server can read them. You can run it again at any time.

4. Write the `payments` block that the script prints in `terraform.tfvars` and apply it. It contains no secrets. `yen` is the price per month, including tax.

   ```hcl
   payments = {
     yen            = 980
     portal         = "bpc_..."
     disclosure_url = ""
   }
   ```

5. In the Stripe Dashboard, set what happens after a payment fails. Under **Billing** > **Revenue recovery** > [Retries](https://dashboard.stripe.com/revenue_recovery/retries), retry for up to 1 week and then cancel the subscription. The AI plan continues for 7 days after a failure, so a longer period would charge people who are already back on the free plan.
6. Open the account page as a person on the free plan and try the whole flow with [test cards](https://docs.stripe.com/testing): `4242 4242 4242 4242` succeeds, and `4000 0000 0000 0341` can be registered but fails when it is charged. Use any future date and any CVC. Sign up, cancel, undo the cancellation, change the card, and delete the account.

### Take real payments

For `prod`, repeat the steps above outside the sandbox, with these differences:

- Activate your Stripe account first. Stripe asks about you, your business, and your bank account.
- Publish a page with the disclosures that your law requires, and write its URL as `disclosure_url`. In Japan, this is the disclosure under the Act on Specified Commercial Transactions ([what to include](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page)). Terraform refuses `payments` in `prod` without it. People see the link before they pay.
- There is no ready-made setup key. Create one with `product_write`, `customer_portal_write`, and `webhook_write`, and expire it on the API keys page when the script has finished.
- Live keys are shown only once. Paste them into the script right away.
- Under **Settings** > **Business** > [Customer emails](https://dashboard.stripe.com/settings/emails), turn on **Successful payments** to send receipts. In the [revenue recovery settings](https://dashboard.stripe.com/revenue_recovery/emails), turn on the emails about failed payments and expiring cards.
- Pay with your own card once, cancel, and refund the payment in the Dashboard. Do this before you invite people to pay.

### Change the price or the keys

- **To change the price,** edit `yen` and apply. People who already pay keep their price.
- **To replace a key,** create a new service key and run `infra/stripe.sh` again. Servers read keys only when they start, so run the `gcloud` command that the script prints at the end. Then expire the old key on the API keys page. The script also replaces the key that verifies messages. If a message arrives in between and is refused, Stripe sends it again later.
- **To stop accepting payments,** cancel the subscriptions in the Stripe Dashboard before you remove `payments`. Otherwise, Stripe keeps charging people who can no longer cancel here.

## Promote a version

Open **Actions** on GitHub, select the workflow `Notes: stagingかprodへ進める` (`notes-promote.yml`), and run it on `main` with the environment to promote to.

This takes the version that is running in the previous environment. It is not built again: the image that you tried is the one that is deployed. A version whose deployment did not finish in the previous environment cannot be promoted. Promoting the same version twice does no harm.

A version is the last commit that changed `notes/`. Changes to other products on `main` do not change the version.

## Scale up prod

`prod` starts as small as `dev`. The database is the smallest one (`db-f1-micro`), and servers stop while nobody uses them, so the first request after a break takes a moment.

> [!WARNING]
> `db-f1-micro` is meant for testing and is not covered by the Cloud SQL service level agreement ([Google Cloud documentation](https://docs.cloud.google.com/sql/docs/postgres/instance-settings)). Scale up before people outside your circle use the service, or when it starts to feel slow.

1. In `infra/terraform/environments/prod/main.tf`, replace the lines from `database_tier` to `database_pool` with these two. Everything you leave out gets its value from `modules/environment/variables.tf`.

   ```hcl
   database_tier = "db-custom-1-3840"
   min_instances = 1
   ```

2. At a quiet time, merge the change to `main` and run `Notes: 構成を反映する` (`notes-terraform.yml`) for `prod`. If you have not done step 6, run `terraform apply`. The database is not recreated and keeps its data, but it is unreachable for about a minute.

After this, `prod` costs roughly more than $100 per month even when nobody uses it. Setting `min_instances` to 1 also starts monitoring whether the sync server responds. The small setup does not do this, because the checks would keep waking the sync server and add to the cost. If you change only the number of servers or connections, stay within the limit explained at `database_pool` in `variables.tf`.

## Open sign-up to everyone

At first, only people with an invitation or a coupon can sign up. Before you let anyone sign up, do the following:

1. [Scale up prod](#scale-up-prod). With the small setup, connections start to fail as soon as more people join.
2. Set `alert_email` or `alert_slack`, so that you hear about heavy use and floods of requests.
3. Set up a budget alert in Google Cloud Billing. It only informs you and does not stop costs.
4. Set `free_total_month` and `total_month` in `ai_limits_usd` to amounts you are willing to pay.
5. If you take card payments, go through [Take real payments](#take-real-payments) in `prod`, from paying to canceling.
6. Add this line inside `module` in `infra/terraform/environments/prod/main.tf` and apply it:

   ```hcl
   signup_mode = "open"
   ```

To close sign-up again, remove the line and apply. People who have already signed up can keep using the service.

[Limits for each person and network](administration.md#usage-limits) always apply. However, a flood of requests from many networks costs money for every request that arrives, even if it is refused: about $0.40 per million requests ([Cloud Run pricing](https://cloud.google.com/run/pricing)). To protect against that too, add Cloud Armor to the load balancer, which refuses requests before they reach Cloud Run. Together with the load balancer, this costs roughly $25 per month even when nobody uses it.

## Upgrade to a version that adds infrastructure

If the notes for a version say that it adds infrastructure, run `terraform apply` in each environment before that version arrives: before merging to `main` for `dev`, and before promoting for `staging` and `prod`. If the version is deployed first, the deployment fails because it targets a server that does not exist yet.

If you have done step 6, `dev` needs nothing. Merging to `main` applies the infrastructure first and then deploys. For `staging` and `prod`, run `Notes: 構成を反映する` (`notes-terraform.yml`) before you promote.

### Upgrade to the version with recordings

This version adds a bucket for recordings. If you have done step 6, GitHub Actions is not allowed to create it yet. Before you merge, run `infra/bootstrap-actions.sh` again for each environment to add the permission. It needs `terraform.tfvars`, and prints how to get it if it is missing.

## Use your own domain for dev or staging

The `run.app` URL is enough for `dev` and `staging`. To use your own domain, follow [Prepare the domain for prod](#prepare-the-domain-for-prod). `APP_URL` and `SYNC_URL` change, so update the GitHub variables, and set `SOURCE_APP_URL` of the next environment to the same value. Each environment adds the cost of a load balancer.

## Troubleshooting

Messages from the app, the scripts, and the workflows are in Japanese. They are quoted here as they appear.

### Deployment and promotion

**A deployment failed.**
The API, sync, and AI servers return to the previous version automatically. Database tables do not.

**Promotion stops with `mainの中に見つかりません` ("not found in main").**
The previous environment is not responding, or `SOURCE_APP_URL` is wrong. Open `<SOURCE_APP_URL>/api/ready` and check that it shows a `version`.

**Promotion stops at the step `イメージを写す` ("copy the image").**
If the error is `not found`, the deployment in the previous environment did not finish. Run that deployment again. If it is a permission error, check `next_deployer` from item 1 of step 5.

**You want to return to an earlier version by hand.**
Run `gcloud run services update-traffic brainoid-notes --region asia-northeast1 --to-revisions <revision>=100`. For the sync server, replace `brainoid-notes` with `brainoid-notes-sync`. The next deployment switches to the latest version again. If you return from a version that [changed the document format](development.md#changing-the-document-format), notes opened before the return cannot be opened until you deploy the new version again.

### Sign-in and sync

**The sign-in window opens and closes at once with `ログインできませんでした` ("could not sign in").**
Check that the domain of Notes is in **Authorized domains**, as in item 4 of step 2. If only GitHub fails, check that it is enabled under **Providers** in Identity Platform, and that its callback URL is `https://<project-id>.firebaseapp.com/__/auth/handler`.

**`オフラインです` ("offline") does not go away.**
Open `<SYNC_URL>/health` and check that it responds, and look at the logs of `brainoid-notes-sync` in Cloud Run. What people wrote stays in their browsers and is sent once the problem is fixed.

**Many people see `短い間に多くの操作がありました` ("too many actions in a short time").**
Search the logs of `brainoid-notes` in Cloud Run for `使いすぎている人を断りました` ("refused a heavy user") and check whether the same `uid` appears repeatedly.

- If it does, search for that `uid` under "People" (`利用者を開く`) on the admin page. You can see who it is and suspend them.
- If nobody is using the service heavily, the server cannot tell IP addresses apart and counts everyone together. Check whether another device was added in front of Cloud Run. If so, set `CLIENT_IP_HEADER` to match it.

### AI and agents

**AI says that it cannot connect (`つながりません`).**
Look at the logs of `brainoid-notes-worker` in Cloud Run.

- On 403 or 404, the model is not enabled yet.
- On `Token exchange failed` after you set `ai_anthropic`, the history on the **Workload identity** page of the Claude Console shows why the request was refused. Compare the values with item 4 of [Reading whole articles](#reading-whole-articles). Also check that you have credits left.

**AI says that it cannot read an article.**
AI cannot read articles for members only, sites that refuse automated reading, or sites that load their content after the page opens. Also check that the URL in the note is a link and not inside code.

**`@AI` and agents do not search the web.**
If the logs of `brainoid-notes-worker` contain `Webの道具を断られたので、Webなしで続けました` ("web tools were refused, continued without them") and `FAILED_PRECONDITION`, an organization policy blocks web search. See item 3 of step 3. If you set `ai_anthropic`, check **Capabilities** in the Claude Console.

**An agent does not work at its time.**
Check whether the agent's note shows a reason for the pause below the text. If it shows nothing, check that `brainoid-notes-agents` is running in Cloud Scheduler, and that the logs of `brainoid-notes-worker` contain `/tick`. When many agents are due at the same time, they run four at a time, so some start late.

**A recording cannot be sent (`送れませんでした`).**
The bucket accepts uploads only from the URL printed by `terraform output app_url`. If the console of the browser shows a CORS error, check that you opened the service at that URL. If the logs of `brainoid-notes` contain `signBlob` and 403, run `terraform apply` again, because the API is not allowed to sign URLs.

**Minutes cannot be made (`議事録を作れませんでした`).**
Look for `文字起こしの応答` ("response of the transcription") in the logs of `brainoid-notes-worker`. On 403 or 404, the transcription model cannot be used in this project.

**AI keeps saying that it is busy (`混み合っていて`).**
The quota in Model Garden is used up. Request an increase. If you set `ai_anthropic`, check the current limits under **Limits** in the Claude Console.

### Card payments

**`いまは、支払いの画面を開けません` ("cannot open the payment page now") appears.**
Search the logs of `brainoid-notes` in Cloud Run for `Stripeとのやり取りに失敗しました` ("failed to talk to Stripe"). The `requestId` finds the same request in the logs of the Stripe Dashboard. On 401 or 403, the service key was expired or lacks a permission. Run `infra/stripe.sh` again.

**Someone paid but is still on the free plan.**
Ask them to open the account page again, which makes the server ask Stripe. If that helps, messages from Stripe do not arrive: open [Webhooks](https://dashboard.stripe.com/webhooks) in the Stripe Dashboard and look at the failed deliveries of the destination `Brainoid Notes`.

**The API does not start after you add `payments`.**
Cloud Run says that a secret does not exist, or that the API may not read it. Run `infra/stripe.sh` for this environment, and apply again.

### Database

**`remaining connection slots are reserved` appears.**
The database has run out of connections. Read the description of `database_pool` in `variables.tf`, and then reduce the number of servers or connections, or use a larger database.

**You want to return data to an earlier point in time.**
Use point-in-time recovery in Cloud SQL, choose a time within the last 7 days, and restore to a new instance. The original is not overwritten, so you can check the data before you switch.

### Infrastructure changes

**The workflow stops with `承認する人（Required reviewers）を登録してください` ("add required reviewers").**
**Required reviewers** is not set on `notes-<environment>-terraform`, from item 3 of [Set it up](#set-it-up). Also check the name of the environment.

**The details (`くわしい内容`) do not open.**
Check that you are using an account with access to the Google Cloud project. If you are signed in to several accounts, add `?authuser=1` to the end of the URL to use the second one.

**The workflow says `承認を待つ間に変更の内容が変わった` ("the changes became different while waiting for approval").**
Nothing was applied. Select **Re-run all jobs** to plan again, and approve the new changes.

**Applying stops because of missing permissions.**
When you add a new kind of resource or permission to Terraform, add the role to the list in `infra/bootstrap-actions.sh` too, and have an owner run the script again. It needs `terraform.tfvars`, so download that first.

**Applying stops with `No NotificationChannel found`.**
Google Cloud has no Slack notification channel with the display name in `alert_slack`. Correct the name, or connect Slack again from item 2 of [Receive alerts in Slack](#receive-alerts-in-slack).

**`Error acquiring the state lock` appears.**
A run stopped partway and left its lock behind. Check that nothing else is being applied, and run `terraform force-unlock <lock-id>` with the ID from the message, in the directory of the environment on your computer.

**You want to delete the infrastructure.**
The database is protected both in its own settings and in Terraform. Set both `deletion_protection` settings in `database.tf` to `false`, apply, and then delete.
