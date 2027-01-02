# Setting up Google Cloud

This guide deploys Brainoid to Google Cloud: Notes, Account, Drive, and the admin site. There are three environments, `dev`, `staging`, and `prod`, and each uses one Google Cloud project.

- [Before you begin](#before-you-begin)
- [1. Create the infrastructure](#1-create-the-infrastructure)
- [2. Enable Google sign-in](#2-enable-google-sign-in)
- [3. Enable the AI model](#3-enable-the-ai-model)
- [4. Connect GitHub](#4-connect-github)
- [5. Add staging and prod](#5-add-staging-and-prod)
- [6. Apply infrastructure changes with GitHub Actions](#6-apply-infrastructure-changes-with-github-actions)
- [Add GitHub sign-in](#add-github-sign-in)
- [Open the admin site](#open-the-admin-site)
- [Receive alerts in Slack](#receive-alerts-in-slack)
- [Get told when costs rise](#get-told-when-costs-rise)
- [Invite your first users](#invite-your-first-users)
- [Offer Brainoid Plus](#offer-brainoid-plus)
- [Accept card payments](#accept-card-payments)
- [Promote a version](#promote-a-version)
- [Scale up prod](#scale-up-prod)
- [Open sign-up to everyone](#open-sign-up-to-everyone)
- [Upgrade to a version that adds infrastructure](#upgrade-to-a-version-that-adds-infrastructure)
- [Use your own domain for dev or staging](#use-your-own-domain-for-dev-or-staging)
- [Troubleshooting](#troubleshooting)

## Before you begin

You need:

- `gcloud`, and [OpenTofu](https://opentofu.org/docs/intro/install/) 1.13 or later. Terraform does not work, because the state is encrypted with a feature that only OpenTofu has
- A Google Cloud project with billing enabled, and the Owner role on it
- A GitHub repository for the code. `gh api repos/<owner>/brainoid --jq .id` prints the repository ID that goes into `terraform.tfvars`
- If the repository is private, a paid GitHub plan: Pro for a personal account, or Team or higher for an organization. On the free plan, private repositories cannot use the environments that step 4 needs ([GitHub documentation](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment))

Each environment has its own database, so every environment adds to the cost. We recommend creating only `dev` with steps 1 to 4, checking that it works, and then adding `staging` and `prod` in step 5. While few people use the service, you can skip `staging` and promote from `dev` to `prod`.

### Names in the project

The names of everything that is created start with `brainoid`. What only one product uses has the product in its name, such as `brainoid-notes-sync`. The server for the pages and the API of every product but the admin site is `brainoid-app`, and the server of the admin site is `brainoid-admin`.

The project has only one list of users for sign-in, and one quota for AI models. If you run other services in the same project, they share both.

## 1. Create the infrastructure

Run the commands at the top of the repository.

```sh
gcloud auth login
gcloud auth application-default login
infra/bootstrap.sh <project-id>   # creates the bucket for the state, and the keys that encrypt it

cd infra/environments/dev
cp terraform.tfvars.example terraform.tfvars   # replace the values with your own
gcloud services enable iap.googleapis.com --project=<project-id>
gcloud beta services identity create --service=iap.googleapis.com --project=<project-id>
tofu init -backend-config="bucket=<project-id>-tfstate"
tofu apply
```

The first `tofu apply` creates the database and takes a while. If it stops with "API has not been used" or "it is disabled", wait a few minutes for the API to become available and run `tofu apply` again.

The two commands before `tofu init` create the identity that Google uses in front of the [admin site](#open-the-admin-site). OpenTofu cannot create it.

Git ignores `terraform.tfvars`, because it contains email addresses. OpenTofu reads it under that name, like Terraform.

## 2. Enable Google sign-in

A project has only one set of sign-in settings. Skip anything that is already done. The domains are managed in [`infra/sign-in`](../infra/README.md#sign-in). The rest is done in the Google Cloud console, because it cannot be changed from there or contains secrets.

> [!WARNING]
> Do not delete existing domains or clients. Other services in the project may use them.

1. Follow [Set up sign-in for a new environment](../infra/README.md#set-up-sign-in-for-a-new-environment). It enables Identity Platform and sets the domains where people can sign in. In `authorized_domains`, include the domain of Brainoid Account. It is the URL printed by `tofu output account_url` in step 1, without `https://`. People sign in only there, so the domain of Notes is not needed.
2. In the console, open **Google Auth Platform** and register the app name and contact details. The app name appears when people sign in to any of the products, so choose a name such as "Brainoid". While the publishing status is **Testing**, only registered test users can sign in. Change it to **In production** once you know who will use the service.
3. Under **Clients**, create a client of the type **Web application**. Set the authorized redirect URI to `https://<project-id>.firebaseapp.com/__/auth/handler`. The client secret is shown only once, so keep the page open until you finish the next item.
4. In another tab, open **Identity Platform**. Under **Providers**, add Google, and copy the client ID and secret from the previous item into it.
5. On the **Providers** page, open the application setup details and check that `authDomain` is `<project-id>.firebaseapp.com`. If it differs, change `auth_domain` in `infra/modules/environment/main.tf` and the redirect URI from item 3 to match it.

## 3. Enable the AI model

Do this step in the console too, because you have to accept terms of use.

1. In Model Garden on Google Cloud, open **Claude Sonnet 5.6** and enable it. See the [Google Cloud documentation](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude) for the steps.
2. On the quotas page, check that the number of requests allowed for this model is not 0. If it is, request an increase.
3. Only if the project belongs to a Google Cloud organization: the web search used by `@AI` and agents is blocked by an organization policy at first. While it is blocked, AI answers from the notes alone. Ask an organization policy administrator to add `publishers/anthropic:web_search` to `constraints/vertexai.allowedPartnerModelFeatures` ([Google Cloud documentation](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/claude/web-search)). Projects created with a personal account need no change.

[Minutes from recordings](../notes/docs/ai.md#minutes-from-recordings) also use **Gemini 3.5 Transcribe**, a model by Google. Check its quota in the same way. If it cannot be used, only the minutes fail.

To use Opus 5.6 instead, you must also agree on the same page to share inputs and outputs. Until you do, requests are refused with 403 ([Claude documentation](https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed)).

### Cost limits

To charge each person for what they use, set a price in `terraform.tfvars`. [AI balances](administration.md#ai-balances) describes how balances behave.

```hcl
ai_balance = {
  yen_per_usd = 250
  trial_yen   = 300
}
```

`yen_per_usd` is how many yen are taken from a balance for one dollar of AI. Set it above the exchange rate to cover tax and fees. `trial_yen` is given once to each new person. If you leave `ai_balance` out, people have no balance, and each of them can use AI up to `person_month`.

`ai_limits_usd` limits the cost of AI. The defaults are:

| Limit                                                     | Name                                     | Default                                          |
| --------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------ |
| One reply                                                 | `reply`                                  | $0.30                                            |
| One run of an agent                                       | `agent_run`                              | $0.50                                            |
| One run that tidies a note                                | `tidy_run`                               | $0.02                                            |
| Minutes from one recording                                | Not set here. It follows from the length | About $0.42 per hour, plus $0.08                 |
| One person per month, only without `ai_balance`           | `person_month`                           | $5                                               |
| All AI that runs by itself for one person, per day        | `agent_day`                              | $1                                               |
| Everyone together, per month                              | `total_month`                            | $10 for `dev`, $20 for `staging`, $50 for `prod` |
| The trials of everyone together, per month, as part of it | `trial_total_month`                      | 40% of `total_month`, which is $20 for `prod`    |

When `total_month` is reached, AI stops for everyone who uses a trial or a received balance. Balances that people bought keep working. As you give out more coupons, adjust it: coupons of 10,000 yen in total can cost up to $40 at 250 yen per dollar. When `trial_total_month` is reached, AI stops only for people who have nothing but the trial.

An agent that looks up the news every morning is expected to cost about $0.20 per run, or about $6 per month. This covers three searches and reading the results, and the actual cost depends on how much the agent looks up. Web searches cost $10 per 1,000 and count toward the limits above.

As an extra precaution, [get told when costs rise](#get-told-when-costs-rise). To see what one product costs, filter by the label `product`: `brainoid-notes`, `brainoid-drive`, or `brainoid-admin`. What all of them share has the value `brainoid`.

### Where data goes

- **Search terms go to an external search service.** When `@AI` or an agent searches the web, the terms are sent to a search service chosen by Anthropic. The region setting below does not apply to them. To prevent this, turn off "Also search the web" (`Webも調べる`) when you approve an agent, and turn off AI in the project settings for `@AI`.
- **Text used for questions is processed outside Japan.** Claude cannot currently be limited to Tokyo. With the default, `ai_location = "global"`, it runs in any region with free capacity. Set `us` or `eu` to keep processing inside that region, at a price 10% higher.
- **Images and recordings are stored in the region of the service**, Tokyo by default, and stay there until someone deletes them. Images are not sent to AI. For the transcription, recordings are sent to Gemini on Google Cloud, which runs in any region with free capacity, even if you connect directly to Anthropic. The text of the conversation goes to the same place as the text used for questions.
- **Apps that people connect receive the notes they read.** When a person connects [an AI app](../notes/docs/outside-ai.md) such as Claude or ChatGPT, the text goes to the company behind that app, under the terms between that person and the company. Check that your privacy policy covers this.
- **Tidying sends notes without being asked.** In projects where an owner turned it on, the text of a note is sent to Claude each time people stop writing. It is processed in the same place as questions, and nothing goes to a search service. Before you make it available, check that your privacy policy covers this.

### Tidying notes automatically

AI can fill in types and properties after people write. [Tidying notes automatically](../notes/docs/ai.md#tidying-notes-automatically) explains what it does. It uses Claude Haiku 5.5, so enable that model in the same way as the one above.

To make it available, write `ai_tidying = true` in the module of the environment's `main.tf` under `environments/`. Owners can then turn it on in the settings of each project. [Measure how well it does](development.md#measuring-how-well-the-ai-fills-in-notes) first. To stop it everywhere at once, remove the line. Values that are already filled in stay, and their marks can still be confirmed or undone.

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

5. Check that the environment runs a version that includes this feature. Then write the four IDs in `terraform.tfvars` and run `tofu apply`. The organization ID is under **Settings** > **Organization**.

   ```hcl
   ai_anthropic = {
     organization_id    = "00000000-0000-0000-0000-000000000000"
     federation_rule_id = "fdrl_..."
     service_account_id = "svac_..."
     workspace_id       = "wrkspc_..."
   }
   ```

To switch back, remove `ai_anthropic` and run `tofu apply` again. Reading an article costs only as much as its length. Long articles are cut at 20,000 tokens, or about $0.05. PDF files cannot be cut, so they can exceed the limit for one reply or run.

### Turning AI off

To run without AI, write `ai_enabled = false` in the module of the environment's `main.tf` under `environments/`. Nothing related to AI then appears on the screen.

## 4. Connect GitHub

GitHub Actions proves its identity to Google Cloud with its own tokens, so you do not create a key file.

1. In the repository, go to **Settings** > **Environments** and create `dev`.
2. Add the seven values from `tofu output github_variables` to that environment: `WORKLOAD_IDENTITY_PROVIDER` under **Environment secrets**, and the other six under **Environment variables**. None of them is a key, but `WORKLOAD_IDENTITY_PROVIDER` contains the project number, and the logs of a public repository show variables to everyone. The deployment stops if it is not a secret.
3. Add the variable `DEPLOY_ENABLED` with the value `true` to the repository.
4. Block direct pushes to `main`, and allow only pull requests that passed CI. Select these required checks: `shared / repository`, `app / migrations`, `app / image`, `infra / check`, and the checks of every product, such as `notes / changes`, `notes / check`, `notes / e2e`, and `notes / infra`. When a pull request changes only documents, most of them are skipped and count as passed. They are also skipped when `changes` fails, so do not leave it out.

Security updates then reach `dev` without you. `updates.yml` merges what Dependabot proposes once it has passed every check, and refreshes the packages of the image when Debian has fixed one. If `main` accepts only pull requests, let GitHub Actions bypass that rule, or the refresh fails and you get an alert each week. [A vulnerability could not be fixed automatically](incidents.md#a-vulnerability-could-not-be-fixed-automatically) explains the rest.

For the first deployment, open **Actions** on GitHub, select the workflow `devへデプロイ` (`deploy.yml`), and run it on `main`. After that, every change to the code that reaches `main` is deployed to `dev` automatically.

Open the URL from `tofu output notes_url` and sign in with an account listed in `allowed_emails` or `admin_emails`.

## 5. Add staging and prod

For each environment, repeat steps 1 to 3 and items 1 and 2 of step 4. The directories are `infra/environments/staging` and `infra/environments/prod`, and the GitHub environments are `staging` and `prod`. Items 3 and 4 of step 4 are already done.

`prod` runs on its own domain. Before you run `tofu apply` in step 1, read [Prepare the domain for prod](#prepare-the-domain-for-prod).

Next, let the new environment receive versions from the previous one. The previous environment is `dev` for `staging`, and `staging` for `prod`. If you skip `staging`, it is `dev` for `prod`.

1. Run `tofu output deployer` in the new environment. In the previous environment, write the value as `next_deployer` in `terraform.tfvars` and run `tofu apply`.
2. Add two values to the GitHub environment of the new environment:

   | Name                      | Where    | Value                                                            |
   | ------------------------- | -------- | ---------------------------------------------------------------- |
   | `SOURCE_URL`              | Secret   | The same value as `NOTES_URL` in the previous environment        |
   | `SOURCE_IMAGE_REPOSITORY` | Variable | The same value as `IMAGE_REPOSITORY` in the previous environment |

3. For `prod`, open the environment `prod` in GitHub, add yourself to **Required reviewers**, and allow only `main` under **Deployment branches and tags**. Nothing then reaches `prod` without your approval. Also add the variable `PROD_ENABLED` with the value `true` to the repository, so that you hear about security fixes that wait in `dev`.

To add `staging` in between later, do both steps for `staging`, and then do them again for `prod` with `staging` as the previous environment.

### Prepare the domain for prod

`prod` runs on its own domains from the start: one for Notes, one for Brainoid Account, where people sign in, one for [Brainoid Drive](../drive/README.md), and one for the [admin site](#open-the-admin-site). The domain of Notes remains in the links you share and in the URLs of public notes.

> [!WARNING]
> If you change the domain of Notes after people start using the service, none of those links will open.

1. Write the domains in `terraform.tfvars` for `prod` and run `tofu apply`.

   ```hcl
   notes_domain   = "notes.example.com"
   account_domain = "account.example.com"
   drive_domain   = "drive.example.com"
   admin_domain   = "admin.example.com"
   ```

2. Run `tofu output domain_ip_address` and add the IP address to DNS as an A record for each of the four domains.
3. Open `https://<domain>` in a browser for each of them. A domain is ready when the certificate error is gone and the Cloud Run sample page appears, or, for the admin site, the sign-in page of Google. The certificate can take several tens of minutes.
4. Add the domain of Account to `authorized_domains`, as in item 1 of step 2. Add the values from `tofu output github_variables` to GitHub as in item 2 of step 4, without changing them.

**Promote the first version only after the sample page appears at Notes, Account, and Drive.** Before that, the deployment cannot check that the server responds, and fails.

The load balancer in front of the domains costs roughly $18 per month, and Cloud Armor $7, even when nobody uses it.

## 6. Apply infrastructure changes with GitHub Actions

GitHub Actions now deploys the app. It can also apply changes to the infrastructure (`infra/`) and its values (`terraform.tfvars`). You then have a record of who changed what and when, and you no longer depend on the computer that holds `terraform.tfvars`.

A change is applied in this order. If nothing has changed, the process ends after the plan.

1. **Plan:** list the changes, using read-only permissions.
2. **Wait for approval:** stop until a reviewer approves on GitHub.
3. **Apply:** plan again, and apply only if the result is the same as what was approved.

> [!IMPORTANT]
> The apply job gets powerful permissions that can change almost anything in the Google Cloud project. Only approved runs of `infra-apply.yml` on `main` of this repository can use them. Forks, pull requests, and other branches cannot. Even so, let only people you trust write to `main` or approve runs.

If the repository is public, anyone can read the logs of GitHub Actions. The logs show only how many things are added, changed, or deleted. What they are, their values, and error details go to a place that only people with access to the Google Cloud project can open, and they are deleted after 90 days. The project number, the addresses on `run.app`, and the email addresses of service accounts appear as `***`. The project ID does appear. It is not a secret, because the sign-in page sends it to every browser.

### Set it up

Do this for each environment. Item 4 is needed only once.

1. On your computer, check that `tofu plan` for the environment says "No changes". If changes remain, run `tofu apply` first.
2. At the top of the repository on your computer, run the following. It creates the permissions for GitHub Actions and stores your `terraform.tfvars` in Secret Manager.

   ```sh
   infra/bootstrap-actions.sh dev
   ```

3. In the repository, go to **Settings** > **Environments** and set up two environments:
   - `dev`: add `INFRA_IDENTITY_PROVIDER`, printed at the end of item 2, to its secrets. `GCP_PROJECT_ID` is the variable you already added in step 4.
   - `dev-infra`: create it, and add `INFRA_IDENTITY_PROVIDER` to its secrets too. Add the people who approve to **Required reviewers**. Set **Deployment branches and tags** to **Selected branches and tags**, and add only `main`. If you work alone, leave **Prevent self-review** off.
4. Add the variable `INFRA_ENABLED` with the value `true` to the repository.
5. Open **Actions** on GitHub, select the workflow `構成を適用する` (`infra-apply.yml`), and run it on `main` for the environment. The move is complete when it reports that there are no changes (`変更はありません`).
6. Delete `terraform.tfvars` from your computer. If you keep it and it later differs from the stored one, you cannot tell which is right.

From now on, do not run `tofu apply` on your computer.

### Change values or infrastructure

Where this guide says to write something in `terraform.tfvars` and run `tofu apply`, do this instead:

1. In Secret Manager on Google Cloud, open `brainoid-tfvars`, copy the current value, and add the edited text as a new version. Or use these commands:

   ```sh
   cd infra/environments/dev
   gcloud secrets versions access latest --secret=brainoid-tfvars --project=<project-id> --out-file=terraform.tfvars
   # edit terraform.tfvars
   gcloud secrets versions add brainoid-tfvars --project=<project-id> --data-file=terraform.tfvars
   rm terraform.tfvars
   ```

2. Run the workflow `構成を適用する` (`infra-apply.yml`) on GitHub.
3. Open the details (`詳細`) and read them. If they are right, approve under **Review deployments**. **Take extra care when something is deleted or recreated.**

When a change to `infra/` reaches `main`, the same process runs for `dev` automatically before the deployment. For `staging` and `prod`, run it by hand before you promote a version.

While a run waits for approval, deployments to the same environment wait too. If you do not want the change, reject it. As long as the stored values or `infra/` still differ, the next deployment asks for approval again.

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

## Open the admin site

[Brainoid Admin](administration.md#admin-site) is where you suspend people, create coupons, and stop public pages. Identity-Aware Proxy (IAP) lets only the Google accounts in `admin_emails` reach it. Finish [step 2](#2-enable-google-sign-in) first, and then do this for each environment.

1. Check whether you need an OAuth client of your own. If the project belongs to a Google Cloud organization and every administrator has an account in it, you do not, so skip to item 4. The following prints nothing if the project has no organization.

   ```sh
   gcloud projects describe <project-id> --format='value(parent.type)'
   ```

2. Otherwise, create the client, because the one that Google provides lets in only people in the organization ([Google Cloud documentation](https://docs.cloud.google.com/iap/docs/custom-oauth-configuration)). In the console, open **Google Auth Platform** > **Clients** and create a client of the type **Web application** with a name such as "Brainoid Admin". Then open the client, add this authorized redirect URI, and save:

   ```
   https://iap.googleapis.com/v1/oauth/clientIds/<client-id>:handleRedirect
   ```

3. Give the client to IAP. Run this on your own computer. It asks for the ID and the secret, and does not show or keep the secret.

   ```sh
   admin/infra/set-oauth-client.sh <project-id>
   ```

   > [!WARNING]
   > Never put the secret in `terraform.tfvars`, the repository, a GitHub variable, or a chat.

4. Write the Google accounts of the administrators as `admin_emails` in `terraform.tfvars` and apply it. Each of them must be an existing Google account. If one is not, applying fails.

   ```hcl
   admin_emails = ["you@example.com"]
   ```

5. Each administrator signs in to Notes once with that account and registers. Then open the URL from `tofu output admin_url`. Google asks for the account the first time. After you apply a change, it can take a few minutes to take effect.

## Receive alerts in Slack

When a server stops responding or reports an error, an alert goes to the address in `alert_email`. If you set `alert_slack`, it also goes to Slack. You can use either one alone.

You connect Slack in the Google Cloud console. Google Cloud keeps the Slack credentials, so they appear neither in `terraform.tfvars` nor in the state of OpenTofu. To connect, you must be an owner or administrator of the Slack workspace ([Google Cloud documentation](https://docs.cloud.google.com/monitoring/support/notification-options)).

Finish [step 1](#1-create-the-infrastructure) first, and then do this for each environment:

1. In Slack, create a channel for the alerts.
2. In Google Cloud, open **Monitoring** > **Alerting** and select **Edit notification channels**. In the Slack section, select **Add new**, choose the workspace, and select **Allow**.
3. Back in Google Cloud, enter the channel in **Slack Channel Name** and a name in **Cloud Alerting Display Name**. The display name must differ from those of other Slack channels in the same project.
4. If the channel is private, send `/invite @Google Cloud Monitoring` in it. Select **Send test notification**, and save once the message arrives.
5. Add the display name to `terraform.tfvars` and apply it. Do not remove `alert_email` yet.

   ```hcl
   alert_slack = "Brainoid"
   ```

6. To stop the emails, remove `alert_email` and apply again.

Apply items 5 and 6 separately. If the environment was created by a version without `alert_slack`, changing both at once tries to delete the email channel while it is still in use, and the change fails. If that happens, restore `alert_email` and start again from item 5. Alerts keep arriving by email until then.

GitHub Actions also sends alerts here when it cannot fix a vulnerability by itself. To check that they arrive, open **Actions**, select the workflow `脆弱性を修正する` (`updates.yml`), and run it on `main` with the checkbox for the test selected. It sends one message and updates nothing. If the step fails, run `infra/bootstrap-actions.sh` again, which lets the deployment account write the log entry that becomes the alert.

## Get told when costs rise

Set a monthly amount, and a message arrives when the Google Cloud costs of the environment reach 100%, 150%, or 200% of it, or when they are heading for 150%. Pick an amount a little above an ordinary month. Costs take hours to show up, sometimes more than a day, and nothing stops when the amount is reached.

Google Cloud can send these messages only by email, not through the Slack channel you connected above ([Google Cloud documentation](https://docs.cloud.google.com/billing/docs/how-to/budgets-notification-recipients)). On a paid Slack plan, a channel can have its own email address, and what you send there appears in the channel.

1. In Slack, [create an email address for the alerts channel](https://slack.com/help/articles/206819278-Send-emails-to-Slack). Keep it private, because anyone who knows it can post to the channel.
2. Add the amount and the address to `terraform.tfvars` and apply it. The amount is in the currency of the billing account.

   ```hcl
   budget = {
     monthly = 10000
     email   = "budget-alerts@example.com"
   }
   ```

Without `email`, the messages go to the administrators of the billing account.

Google Cloud does not tell you when such an email cannot be delivered, so check it once. In **Billing** > **Budgets & alerts**, create a second budget for the same project with an amount of 1 and a threshold of 100% of the actual cost. Leave discounts and credits out of the cost, and select the same email notification channel. A message usually arrives within a day. Then delete that budget.

If GitHub Actions applies your changes, run `infra/bootstrap-actions.sh` again first. It lets GitHub Actions manage the budget of this one project, and nothing else on the billing account. If you run `tofu apply` yourself, enable `cloudbilling.googleapis.com` and `billingbudgets.googleapis.com` in the project first, and [set the project to charge for API calls](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/billing_budget) with `GOOGLE_BILLING_PROJECT=<project-id>` and `USER_PROJECT_OVERRIDE=true`.

## Invite your first users

Each environment has its own users and projects, and nothing moves from `dev` to `prod`. **Give people a coupon for `prod` from the start.** This section assumes that you have finished step 5 and promoted a version to `prod`.

1. Set up the admin site for `prod`, as described in [Open the admin site](#open-the-admin-site).
   - If people will publish notes, also set `contact_email`, the address for reporting problems. It appears below public notes where anyone can see it, so check first that it receives mail.
   - If people should accept your terms of service and privacy policy, also set `terms`, as described in [Ask users to accept your terms](#ask-users-to-accept-your-terms).

2. Check that the publishing status from item 2 of step 2 is **In production**. While it is **Testing**, Google refuses to sign your users in.
3. On the admin site of `prod`, open "Coupons" (`クーポンを開く`), choose what to give and the number of people, and create a coupon. Send the link to the people you invite. You can see the link only now.
4. They open the link, sign in, and choose "Use coupon" (`クーポンを使う`). This registers them, and they can create their own projects.

If you set `ai_balance`, administrators start with the same trial as everyone else. To use AI more, add to your own balance from "People" (`利用者を開く`) on the admin site. The same applies to `dev`.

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
    changes     = "The price of AI will change"
  },
```

As soon as you apply this, a notice at the top of the screen shows the date, the text in `changes`, and links to the new documents. On that day, in Japan time, the new version takes effect and everyone is asked to accept it. Follow your own terms on how many days of notice to give. Keep the earlier documents readable at their URLs until then.

People who do not accept can still open the project settings and their account page, where they can export their notes and delete their account.

## Offer Brainoid Plus

[Brainoid Plus](administration.md#brainoid-plus) is a monthly plan with more space, a longer history, and larger recordings. This is optional. Add it to `terraform.tfvars` and apply it:

```hcl
plus = {
  storage_gb   = 30
  history_days = 365
  recording_mb = 2048
  yen          = 680
}
```

The account page then explains it, and you can give free months with [coupons](administration.md#coupons). People can pay for it only after you [accept card payments](#accept-card-payments).

If everyone fills 30 GB, one person costs you about $0.70 per month in Tokyo ([Cloud Storage pricing](https://cloud.google.com/storage/pricing)). If you remove `plus` later, no file is deleted, but everyone returns to the free space, and versions of notes older than 30 days are deleted the next day. Cancel the subscriptions in the Stripe Dashboard first, because people keep being charged otherwise.

## Accept card payments

People can pay for Brainoid Plus and buy an AI balance by card, through [Stripe](https://stripe.com). This is optional: without it, no button for paying appears. [Card payments](administration.md#card-payments) describes how payments behave. This section assumes that you have finished step 1 and set `plus`, `ai_balance`, or both.

Do this for `dev` first. A **sandbox** in Stripe behaves like the real thing but moves no money, and you can use one as soon as you have a Stripe account, before your business details are reviewed. `dev` and `staging` accept only sandbox keys, and `prod` accepts only live keys.

> [!IMPORTANT]
> Anyone who has a Stripe key can act on your account. Copy keys only into the prompts of `account/infra/stripe.sh`. Do not put them in files, `terraform.tfvars`, chats, or issues.

1. Create a [Stripe account](https://dashboard.stripe.com/register), and open a sandbox from the account picker in the Dashboard.
2. On the [API keys](https://dashboard.stripe.com/apikeys) page, get two keys. Keep the page open so that you can copy them in item 3.
   - **The setup key** creates the products and the pages, and is stored nowhere. In a sandbox, use the full-access key that already exists (`sk_test_...`).
   - **The service key** stays in use. Select **Create secret key**, choose custom permissions, and search for and add only these six: `customer_write`, `subscription_write`, `checkout_session_write`, `customer_portal_write`, `charge_write`, and `dispute_read`. It starts with `rk_test_`.
3. At the top of the repository on your computer, run the following and paste the two keys when it asks. What you paste does not appear on the screen. You need `gcloud`, `curl`, and `jq`, and the Owner role on the project.

   ```sh
   account/infra/stripe.sh dev <project-id>
   ```

   The script checks the permissions of the service key, creates what Stripe needs, and stores the service key and the key that verifies messages from Stripe in Secret Manager. `brainoid-app` can read both. `brainoid-admin` can read only the service key, which it needs to stop the payments of a suspended person. You can run the script again at any time.

4. Write the `payments` block that the script prints in `terraform.tfvars` and apply it. It contains no secrets.

   ```hcl
   payments = {
     portal         = "bpc_..."
     disclosure_url = ""
   }
   ```

5. In the Stripe Dashboard, set what happens after a payment fails. Under **Billing** > **Revenue recovery** > [Retries](https://dashboard.stripe.com/revenue_recovery/retries), retry for up to 1 week and then cancel the subscription. Brainoid Plus continues for 7 days after a failure, so a longer period would charge people who are already back on the free space.
6. Open the account page and try the whole flow with [test cards](https://docs.stripe.com/testing): `4242 4242 4242 4242` succeeds, and `4000 0000 0000 0341` can be registered but fails when it is charged. Use any future date and any CVC.
   - Sign up for Brainoid Plus, cancel, undo the cancellation, and change the card.
   - While it is being paid, use a coupon with free months, and check that the next payment moves back.
   - Buy a balance, and refund part of it in the Dashboard. Check that the balance goes down.
   - Delete the account, and check in the Dashboard that the rest was refunded.

### Take real payments

For `prod`, repeat the steps above outside the sandbox, with these differences:

- Activate your Stripe account first. Stripe asks about you, your business, and your bank account.
- Publish a page with the disclosures that your law requires, and write its URL as `disclosure_url`. In Japan, this is the disclosure under the Act on Specified Commercial Transactions ([what to include](https://support.stripe.com/questions/how-to-create-and-display-a-commerce-disclosure-page)). It has to cover both the monthly plan and the balance. OpenTofu refuses `payments` in `prod` without it. People see the link before they pay.
- There is no ready-made setup key. Create one with `product_write`, `customer_portal_write`, and `webhook_write`, and expire it on the API keys page when the script has finished.
- Live keys are shown only once. Paste them into the script right away.
- Under **Settings** > **Business** > [Customer emails](https://dashboard.stripe.com/settings/emails), turn on **Successful payments** to send receipts, and **Refunds**. In the [revenue recovery settings](https://dashboard.stripe.com/revenue_recovery/emails), turn on the emails about failed payments and expiring cards.
- Under **Settings** > **Billing** > [Subscriptions and emails](https://dashboard.stripe.com/settings/billing/automatic), turn on the reminder before a free trial ends. Stripe treats free months from a coupon as a trial when the person also pays by card, and [card networks require](https://docs.stripe.com/billing/subscriptions/trials/manage-trial-compliance) that people hear about the next payment in advance. Stripe does not send these emails in a sandbox.
- Pay with your own card once, cancel, and refund the payment in the Dashboard. Do this before you invite people to pay.

### Change the price or the keys

- **To change the price,** edit `yen` in `plus` and apply. People who already pay keep their price.
- **To replace a key,** create a new service key and run `account/infra/stripe.sh` again. Servers read keys only when they start, so run the commands that the script prints at the end. Then expire the old key on the API keys page. The script also replaces the key that verifies messages. If a message arrives in between and is refused, Stripe sends it again later.
- **To stop accepting payments,** cancel the subscriptions in the Stripe Dashboard before you remove `payments`. Otherwise, Stripe keeps charging people who can no longer cancel here.

## Promote a version

Open **Actions** on GitHub, select the workflow `stagingかprodへ昇格する` (`promote.yml`), and run it on `main` with the environment to promote to.

This takes the version that is running in the previous environment. It is not built again: the image that you tried is the one that is deployed. A version whose deployment did not finish in the previous environment cannot be promoted. Promoting the same version twice does no harm.

A version is the last commit that changed anything but GitHub settings and documents.

## Scale up prod

`prod` starts as small as `dev`. The database is the smallest one (`db-f1-micro`), and servers stop while nobody uses them, so the first request after a break takes a moment.

> [!WARNING]
> `db-f1-micro` is meant for testing and is not covered by the Cloud SQL service level agreement ([Google Cloud documentation](https://docs.cloud.google.com/sql/docs/postgres/instance-settings)). Scale up before people outside your circle use the service, or when it starts to feel slow.

1. In `infra/environments/prod/main.tf`, replace the lines from `database_tier` to `database_pool` with these two. Everything you leave out gets its value from `infra/modules/environment/variables.tf`.

   ```hcl
   database_tier = "db-custom-1-3840"
   min_instances = 1
   ```

2. At a quiet time, merge the change to `main` and run `構成を適用する` (`infra-apply.yml`) for `prod`. If you have not done step 6, run `tofu apply`. The database is not recreated and keeps its data, but it is unreachable for about a minute.

After this, `prod` costs roughly more than $100 per month even when nobody uses it. Setting `min_instances` to 1 also starts monitoring whether the sync server responds. The small setup does not do this, because the checks would keep waking the sync server and add to the cost. If you change only the number of servers or connections, stay within the limit explained at `database_pool` in `variables.tf`.

## Open sign-up to everyone

At first, only people with an invitation or a coupon can sign up. Before you let anyone sign up, do the following:

1. [Scale up prod](#scale-up-prod). With the small setup, connections start to fail as soon as more people join.
2. Set `alert_email` or `alert_slack`, so that you hear about heavy use and floods of requests.
3. [Get told when costs rise](#get-told-when-costs-rise). This only informs you and does not stop costs.
4. Set `trial_total_month` and `total_month` in `ai_limits_usd` to amounts you are willing to pay.
5. Add this line inside `module` in `infra/environments/prod/main.tf` and apply it:

   ```hcl
   signup_mode = "open"
   ```

To close sign-up again, remove the line and apply. People who have already signed up can keep using the service.

[Limits for each person and network](administration.md#usage-limits) always apply. However, a flood of requests from many networks costs money for every request that arrives, even if it is refused: about $0.40 per million requests ([Cloud Run pricing](https://cloud.google.com/run/pricing)). Cloud Armor, which comes with your own domain, refuses a network that sends more than 6,000 requests per minute before the requests reach Cloud Run.

## Upgrade to a version that adds infrastructure

If the notes for a version say that it adds infrastructure, run `tofu apply` in each environment before that version arrives: before merging to `main` for `dev`, and before promoting for `staging` and `prod`. If the version is deployed first, the deployment fails because it targets a server that does not exist yet.

If you have done step 6, `dev` needs nothing. Merging to `main` applies the infrastructure first and then deploys. For `staging` and `prod`, run `構成を適用する` (`infra-apply.yml`) before you promote.

If the notes say that GitHub Actions needs more permissions, run `infra/bootstrap-actions.sh` again for each environment first. It needs `terraform.tfvars`, and prints how to get it if it is missing.

### Upgrade from an environment that was set up in `notes/infra`

Until January 2027, the infrastructure was in `notes/infra/terraform`, and the names in Google Cloud started with `brainoid-notes`. Google Cloud cannot rename a server or a database, so this version creates a new environment beside the old one. **The old one keeps running until you delete it, and your data stays there until you move it.**

1. Create the new environment with steps 1 to 6 of this guide, in the same project. Use `dev` instead of `notes-dev` for the environments in GitHub. In `terraform.tfvars`, rename `domain` to `notes_domain`.
2. Stop the old servers, so that nobody writes while you copy.
3. Copy the database with `pg_dump` and `pg_restore`, and the two buckets with `gcloud storage rsync`. Compare the number of rows and files before you go on.
4. Deploy, and check that people can sign in and see their notes and images. Then delete the old environment.

## Use your own domain for dev or staging

The `run.app` URL is enough for `dev` and `staging`. Brainoid Account and Brainoid Drive then get the same URL with `account---` and `drive---` in front, which `infra/deploy.sh` sets up with [traffic tags](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration). To use your own domains, follow [Prepare the domain for prod](#prepare-the-domain-for-prod). The admin site has a `run.app` URL of its own. `NOTES_URL` and `SYNC_URL` change, so update them in GitHub, and set `SOURCE_URL` of the next environment to the same value. Each environment adds the cost of a load balancer.

## Troubleshooting

Messages from the app, the scripts, and the workflows are in Japanese. They are quoted here as they appear.

### Deployment and promotion

**A deployment failed.**
The API, sync, AI, and admin servers return to the previous version automatically. Database tables do not.

**Promotion stops with `mainに見つかりません` ("not found in main").**
The previous environment is not responding, or `SOURCE_URL` is wrong. Open `<SOURCE_URL>/api/ready` and check that it shows a `version`.

**Promotion stops at the step `イメージをコピー` ("copy the image").**
If the error is `not found`, the deployment in the previous environment did not finish. Run that deployment again. If it is a permission error, check `next_deployer` from item 1 of step 5.

**You want to return to an earlier version by hand.**
Run `gcloud run services update-traffic brainoid-app --region asia-northeast1 --to-revisions <revision>=100`. Without your own domains, add `--update-tags account=<revision>,drive=<revision>`, so that Account and Drive return to the same version. For the sync server, leave out the tag and replace `brainoid-app` with `brainoid-notes-sync`. The next deployment switches to the latest version again. If you return from a version that [changed the document format](development.md#changing-the-document-format), notes opened before the return cannot be opened until you deploy the new version again.

**The deployment stops with `IAPを経由せずに応答しました` ("answered without going through IAP").**
Identity-Aware Proxy is turned off for `brainoid-admin`. The server itself still refuses everyone, so nothing is exposed. Apply the infrastructure again, which turns it back on.

### Admin site

**Google says that you do not have access.**
Check that you are using the account in `admin_emails`, and that the change was applied. An account outside the organization of the project also needs items 2 and 3 of [Open the admin site](#open-the-admin-site). If you are signed in to several accounts, add `?gcp-iap-mode=CLEAR_LOGIN_COOKIE` to the URL once to choose another one.

**Google says that the OAuth client is invalid, or `redirect_uri_mismatch` appears.**
The project has no organization, or the account is outside it, and the client is missing or its redirect URI is wrong. Do items 2 and 3 of [Open the admin site](#open-the-admin-site) again.

**The page says `画面を開けませんでした` ("could not open the page").**
The text below it gives the reason: the address is not registered in Notes, or is not in `admin_emails` of the version that is running.

### Sign-in and sync

**The sign-in window opens and closes at once with `ログインできませんでした` ("could not sign in").**
Check that the domain of Brainoid Account is in `authorized_domains`, as in item 1 of step 2, and that the change was applied. If only GitHub fails, check that it is enabled under **Providers** in Identity Platform, and that its callback URL is `https://<project-id>.firebaseapp.com/__/auth/handler`.

**`オフラインです` ("offline") does not go away.**
Open `<SYNC_URL>/health` and check that it responds, and look at the logs of `brainoid-notes-sync` in Cloud Run. What people wrote stays in their browsers and is sent once the problem is fixed.

**Many people see `短時間に多くの操作がありました` ("too many actions in a short time").**
Search the logs of `brainoid-app` in Cloud Run for `利用上限を超えた操作を拒否しました` ("refused a heavy user") and check whether the same `uid` appears repeatedly.

- If it does, search for that `uid` under "People" (`利用者を開く`) on the admin site. You can see who it is and suspend them.
- If nobody is using the service heavily, the server cannot tell IP addresses apart and counts everyone together. Check whether another device was added in front of Cloud Run. If so, set `CLIENT_IP_HEADER` to match it.

### AI and agents

**AI says that it cannot connect (`接続できません`).**
Look at the logs of `brainoid-notes-worker` in Cloud Run.

- On 403 or 404, the model is not enabled yet.
- On `Token exchange failed` after you set `ai_anthropic`, the history on the **Workload identity** page of the Claude Console shows why the request was refused. Compare the values with item 4 of [Reading whole articles](#reading-whole-articles). Also check that you have credits left.

**AI says that it cannot read an article.**
AI cannot read articles for members only, sites that refuse automated reading, or sites that load their content after the page opens. Also check that the URL in the note is a link and not inside code.

**`@AI` and agents do not search the web.**
If the logs of `brainoid-notes-worker` contain `Web検索を拒否されたため、Webなしで続行しました` ("web tools were refused, continued without them") and `FAILED_PRECONDITION`, an organization policy blocks web search. See item 3 of step 3. If you set `ai_anthropic`, check **Capabilities** in the Claude Console.

**An agent does not work at its time.**
Check whether the agent's note shows a reason for the pause below the text. If it shows nothing, check that `brainoid-notes-agents` is running in Cloud Scheduler, and that the logs of `brainoid-notes-worker` contain `/tick`. When many agents are due at the same time, they run four at a time, so some start late.

**An image or a recording cannot be sent (`送信できませんでした`).**
The buckets accept uploads only from the URLs printed by `tofu output notes_url` and, for images, `tofu output drive_url`. If the console of the browser shows a CORS error, check that you opened the service at one of those URLs. If the logs of `brainoid-app` contain `signBlob` and 403, run `tofu apply` again, because the API is not allowed to sign URLs.

**Minutes cannot be made (`議事録を作成できませんでした`).**
Look for `文字起こしの応答` ("response of the transcription") in the logs of `brainoid-notes-worker`. On 403 or 404, the transcription model cannot be used in this project.

**AI keeps saying that it is busy (`混み合っているため`).**
The quota in Model Garden is used up. Request an increase. If you set `ai_anthropic`, check the current limits under **Limits** in the Claude Console.

### Card payments

**`現在、支払いの画面を開けません` ("cannot open the payment page now") appears.**
Search the logs of `brainoid-app` in Cloud Run for `Stripeとの通信に失敗しました` ("failed to talk to Stripe"). The `requestId` finds the same request in the logs of the Stripe Dashboard. On 401 or 403, the service key was expired or lacks a permission. Run `account/infra/stripe.sh` again.

**Someone paid, but Brainoid Plus or the balance did not arrive.**
Ask them to open the account page again, which makes the server ask Stripe about Brainoid Plus. If that helps, or if only the balance is missing, messages from Stripe do not arrive: open [Webhooks](https://dashboard.stripe.com/webhooks) in the Stripe Dashboard, look at the failed deliveries of the destination `Brainoid`, and send them again from there.

**A server does not start after you add `payments`.**
Cloud Run says that a secret does not exist, or that the server may not read it. Run `account/infra/stripe.sh` for this environment, and apply again.

### Database

**`remaining connection slots are reserved` appears.**
The database has run out of connections. Read the description of `database_pool` in `variables.tf`, and then reduce the number of servers or connections, or use a larger database.

**You want to return data to an earlier point in time.**
Use point-in-time recovery in Cloud SQL, choose a time within the last 7 days, and restore to a new instance. The original is not overwritten, so you can check the data before you switch.

### Infrastructure changes

**The workflow stops with `承認者（Required reviewers）を登録してください` ("add required reviewers").**
**Required reviewers** is not set on `<environment>-infra`, from item 3 of [Set it up](#set-it-up). Also check the name of the environment.

**The details (`詳細`) do not open.**
Check that you are using an account with access to the Google Cloud project. If you are signed in to several accounts, add `?authuser=1` to the end of the URL to use the second one.

**The workflow says `承認を待つ間に変更の内容が変わった` ("the changes became different while waiting for approval").**
Nothing was applied. Select **Re-run all jobs** to plan again, and approve the new changes.

**Applying stops because of missing permissions.**
When you add a new kind of resource or permission, add the role to the list in `infra/bootstrap-actions.sh` too, and have an owner run the script again. It needs `terraform.tfvars`, so download that first.

**Applying stops with `No NotificationChannel found`.**
Google Cloud has no Slack notification channel with the display name in `alert_slack`. Correct the name, or connect Slack again from item 2 of [Receive alerts in Slack](#receive-alerts-in-slack).

**`Error acquiring the state lock` appears.**
A run stopped partway and left its lock behind. Check that nothing else is being applied, and run `tofu force-unlock <lock-id>` with the ID from the message, in the directory of the environment on your computer.

**You want to delete the infrastructure.**
The database is protected both in its own settings and in OpenTofu. Set both `deletion_protection` settings in `infra/modules/environment/database.tf` to `false`, apply, and then delete.
