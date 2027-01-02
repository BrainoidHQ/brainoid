# Infrastructure

The Google Cloud infrastructure that all Brainoid products share, and the scripts that set it up and deploy to it. [Setting up Google Cloud](../docs/setup-google-cloud.md) is the guide to creating an environment. What only one product needs is in the `infra` of that product, such as [`notes/infra`](../notes/infra/), and is put together here.

| Path                                           | Contents                                                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environments/`                                | The values of `dev`, `staging`, and `prod`. You run OpenTofu in these directories                                                                   |
| `modules/environment/`                         | One whole environment: the network, the database, the server for the pages and the API, deployment, and alerts. It uses the `infra` of each product |
| `modules/database-client/`                     | A server's identity, with permission to use the database                                                                                            |
| `sign-in/`                                     | The settings for signing in, which exist only once in a project. They have a state of their own ([Sign-in](#sign-in))                               |
| `bootstrap.sh`                                 | Creates the bucket for the state, and the keys that encrypt it. Run it once for each environment, before OpenTofu                                   |
| `bootstrap-actions.sh`                         | Lets GitHub Actions apply changes, after someone approves them                                                                                      |
| `apply.sh`, `deploy.sh`                        | What GitHub Actions runs to change the infrastructure, and to deploy a version                                                                      |
| `check-image.sh`                               | Checks that a container image starts and answers                                                                                                    |
| `alarm.sh`, `mask-logs.sh`, `merge-updates.sh` | Used by GitHub Actions: send an alert, keep private values out of public logs, and merge security updates                                           |

This directory uses [OpenTofu](https://opentofu.org/), not Terraform, because OpenTofu can encrypt the state before it is stored. If you run `terraform` here by mistake, it stops with `Unsupported block type` and changes nothing.

- [How the state is protected](#how-the-state-is-protected)
- [Sign-in](#sign-in)
  - [Set up sign-in for a new environment](#set-up-sign-in-for-a-new-environment)
  - [Take over existing settings](#take-over-existing-settings)
  - [Add or remove a domain](#add-or-remove-a-domain)
- [If a key is lost](#if-a-key-is-lost)

## How the state is protected

The state is a copy of everything that OpenTofu manages. It contains email addresses, project numbers, and settings that are nobody else's business.

- **The state is encrypted on your computer before it is stored**, and so are plans that you save with `-out`. Someone who can read the bucket but may not use the key sees nothing of the content.
- **Nothing is stored without encryption.** `enforced = true` refuses to read or write it, also when saving fails and OpenTofu leaves `errored.tfstate` on your computer.
- **There are two keys, and both stay in Cloud KMS**, where nobody can download them: `state` for sign-in, and `environment` for everything else. People with the Owner role can use both. GitHub Actions can use only `environment`. To let someone else run OpenTofu, grant `roles/cloudkms.cryptoKeyEncrypterDecrypter` on the key that they need.
- **A key that is destroyed by mistake can be restored for 120 days.** Each key costs about $0.06 per month ([Cloud KMS pricing](https://cloud.google.com/kms/pricing)).

Encryption does not cover what you print. This repository is public, and so are the logs of GitHub Actions. Never print `tofu plan` or `tofu show` there. `apply.sh` writes them to a private bucket and prints only how many things change.

## Sign-in

A Google Cloud project has only one set of sign-in settings, so they are kept apart from the environment. Applying a change to the environment never touches them.

| Setting                                                                                                 | Where                                                 |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| The domains where people can sign in (**Authorized domains**)                                           | OpenTofu, in `authorized_domains`                     |
| One account for each email address, and no sign-in with a password, a phone number, or anonymously      | OpenTofu, in `infra/sign-in/main.tf`                  |
| The app name, contact details, publishing status, and OAuth clients (**Google Auth Platform**)          | The Google Cloud console                              |
| The connections to Google and GitHub, with their client secrets (**Identity Platform** > **Providers**) | The Google Cloud console                              |
| Anything else in Identity Platform, such as multi-factor authentication                                 | The Google Cloud console. OpenTofu leaves it as it is |

Two of these stay in the console for a reason:

- **Google Auth Platform cannot be changed from OpenTofu or Terraform.** Google shut down the API for it, and version 8 of the Google provider removed the resources ([upgrade guide](https://registry.terraform.io/providers/hashicorp/google/latest/docs/guides/version_8_upgrade)). `google_iam_oauth_client` is something else: it is for signing in to Google Cloud itself with the accounts of an organization.
- **Connections contain client secrets.** Here, the secrets would be stored in the state and could appear in plans on the screen. In the console, you copy them once, and Google Cloud keeps them.

### Set up sign-in for a new environment

You need the Owner role on the Google Cloud project. Finish [step 1 of the guide](../docs/setup-google-cloud.md#1-create-the-infrastructure) first, which creates the bucket and the keys.

> [!WARNING]
> If Identity Platform is already enabled in the project, follow [Take over existing settings](#take-over-existing-settings) instead. Otherwise, domains that someone added in the console can be lost. If you are not sure, start with the import there. It only reads, and stops with an error if there is nothing to take over.

Run the commands at the top of the repository. Replace `dev` with the environment.

```sh
cd infra/sign-in/environments/dev
cp terraform.tfvars.example terraform.tfvars   # replace the values with your own
tofu init -backend-config="bucket=<project-id>-tfstate"
tofu apply
```

Git ignores `terraform.tfvars`, because this repository is public and the file contains the addresses of your environments. It contains no secrets, and you can write it again at any time from the settings in the console.

### Take over existing settings

Do this once if someone already set up sign-in in the console. It needs [`jq`](https://jqlang.org/).

1. Run the commands above, except for the last one. In `terraform.tfvars`, write only `<project-id>.firebaseapp.com` in `authorized_domains` for now.
2. Import the settings. This only reads them from Google Cloud, and stores the encrypted state.

   ```sh
   tofu import module.sign_in.google_identity_platform_config.this <project-id>
   ```

3. Print the domains that are authorized now, and copy **all of them** into `authorized_domains`.

   ```sh
   tofu show -json |
     jq '.values.root_module.child_modules[].resources[].values.authorized_domains // empty'
   ```

4. Run `tofu plan`. `authorized_domains` must not appear in it, and nothing may be destroyed. It is normal that `google_project_service` is created and that `anonymous` is added with `enabled = false`.
5. Run `tofu apply`. Then run `tofu plan` again and check that it says "No changes".

If the plan turns off something under `sign_in` that one of your products uses, change `infra/sign-in/main.tf` first.

### Add or remove a domain

People sign in only at Brainoid Account, so a new product does not need a domain. Add one when the address of Account changes or an environment gets its own domain.

Change `authorized_domains` in `terraform.tfvars`, run `tofu plan`, and read it before you apply. **The list replaces the one in Google Cloud.** A domain that you leave out is removed, also when someone added it in the console, and people can no longer sign in there.

Changes here are applied from your computer, not by GitHub Actions. They are rare, so there is no workflow for them.

## If a key is lost

Without its key, nobody can read a state. The service keeps working, and nothing in Google Cloud is lost, because the state is only a copy.

1. If the key was destroyed less than 120 days ago, [restore it](https://docs.cloud.google.com/kms/docs/destroy-restore#restore_a_key_version) and enable it again. Nothing else is needed.
2. For sign-in, delete `brainoid-shared/default.tfstate` from the bucket `<project-id>-tfstate`. Create a new version of the key `state` with `gcloud kms keys versions create --primary`, and [take over the settings](#take-over-existing-settings) again.
3. For everything else, delete `brainoid/default.tfstate`, create a new version of the key `environment` in the same way, and bring each resource back with `tofu import`. Nothing is changed in Google Cloud while you do this. `tofu plan` shows what is still missing.
