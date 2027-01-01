# Shared infrastructure

Some settings exist only once in a Google Cloud project, and every Brainoid product in that project uses them. They are managed here, so that no product overwrites the settings of another. At the moment, this is sign-in. Everything else belongs to a product, such as [`notes/infra`](../notes/infra/).

This directory uses [OpenTofu](https://opentofu.org/), not Terraform, because OpenTofu can encrypt the state before it is stored. If you run `terraform` here by mistake, it stops with `Unsupported block type` and changes nothing.

- [What is managed here](#what-is-managed-here)
- [How the state is protected](#how-the-state-is-protected)
- [Set up a new environment](#set-up-a-new-environment)
- [Take over existing settings](#take-over-existing-settings)
- [Add or remove a domain](#add-or-remove-a-domain)
- [If the key is lost](#if-the-key-is-lost)

## What is managed here

| Setting                                                                                                 | Where                                                  |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| The domains where people can sign in (**Authorized domains**)                                           | OpenTofu, in `authorized_domains`                      |
| One account for each email address, and no sign-in with a password, a phone number, or anonymously      | OpenTofu, in `modules/sign-in/main.tf`                 |
| The app name, contact details, publishing status, and OAuth clients (**Google Auth Platform**)          | The Google Cloud console                               |
| The connections to Google and GitHub, with their client secrets (**Identity Platform** > **Providers**) | The Google Cloud console                               |
| Anything else in Identity Platform, such as multi-factor authentication                                 | The Google Cloud console. OpenTofu leaves it as it is  |

Two of these stay in the console for a reason:

- **Google Auth Platform cannot be changed from OpenTofu or Terraform.** Google shut down the API for it, and version 8 of the Google provider removed the resources ([upgrade guide](https://registry.terraform.io/providers/hashicorp/google/latest/docs/guides/version_8_upgrade)). `google_iam_oauth_client` is something else: it is for signing in to Google Cloud itself with the accounts of an organization.
- **Connections contain client secrets.** Here, the secrets would be stored in the state and could appear in plans on the screen. In the console, you copy them once, and Google Cloud keeps them.

## How the state is protected

The state contains what OpenTofu reads from Identity Platform. That includes the API key for browsers, which is public anyway, and the key that Identity Platform uses to check passwords, which matters only if people sign in with passwords.

- **The state is encrypted on your computer before it is stored**, and so are plans that you save with `-out`. Someone who can read the bucket but may not use the key sees nothing of the content.
- **Nothing is stored without encryption.** `enforced = true` refuses to read or write it, also when saving fails and OpenTofu leaves `errored.tfstate` on your computer.
- **The key stays in Cloud KMS**, and nobody can download it. People with the Owner role can use it. To let someone else run OpenTofu, also grant `roles/cloudkms.cryptoKeyEncrypterDecrypter` on the key.
- **A key that is destroyed by mistake can be restored for 120 days.** It costs about $0.06 per month for each environment ([Cloud KMS pricing](https://cloud.google.com/kms/pricing)).

Encryption does not cover what you print. Do not share the output of `tofu show`, and do not run `tofu plan` or `tofu show` in GitHub Actions: this repository is public, and anyone can read the logs. The CI for this directory has no access to Google Cloud.

## Set up a new environment

You need the Owner role on the Google Cloud project, `gcloud`, [OpenTofu](https://opentofu.org/docs/intro/install/) 1.13 or later, and the bucket for the state, which the setup of a product creates. For Brainoid Notes, finish [step 1 of its guide](../notes/docs/setup-google-cloud.md#1-create-the-infrastructure) first.

> [!WARNING]
> If Identity Platform is already enabled in the project, follow [Take over existing settings](#take-over-existing-settings) instead. Otherwise, domains that someone added in the console can be lost. If you are not sure, start with the import there. It only reads, and stops with an error if there is nothing to take over.

Run the commands in `infra/`. Replace `dev` with the environment.

```sh
gcloud auth login
gcloud auth application-default login
./bootstrap.sh <project-id>   # creates the key for the state

cd environments/dev
cp terraform.tfvars.example terraform.tfvars   # replace the values with your own
tofu init -backend-config="bucket=<project-id>-tfstate"
tofu apply
```

Git ignores `terraform.tfvars`, because this repository is public and the file contains the addresses of your environments. It contains no secrets, and you can write it again at any time from the settings in the console.

## Take over existing settings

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

If the plan turns off something under `sign_in` that one of your products uses, change `modules/sign-in/main.tf` first.

## Add or remove a domain

People sign in only at Brainoid Account, so a new product does not need a domain here. Add one when the address of Account changes or an environment gets its own domain.

Change `authorized_domains` in `terraform.tfvars`, run `tofu plan`, and read it before you apply. **The list replaces the one in Google Cloud.** A domain that you leave out is removed, also when someone added it in the console, and people can no longer sign in there.

Changes here are applied from your computer, not by GitHub Actions. They are rare, so there is no workflow for them.

## If the key is lost

Without the key, nobody can read the state. Sign-in keeps working, and no setting is lost, because the state is only a copy of what is in Google Cloud.

1. If the key was destroyed less than 120 days ago, [restore it](https://docs.cloud.google.com/kms/docs/destroy-restore#restore_a_key_version) and enable it again. Nothing else is needed.
2. Otherwise, delete `brainoid-shared/default.tfstate` from the bucket `<project-id>-tfstate`. Create a new version of the key with `gcloud kms keys versions create --primary`, and [take over the settings](#take-over-existing-settings) again.
