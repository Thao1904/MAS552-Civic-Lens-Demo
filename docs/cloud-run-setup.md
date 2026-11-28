# Hosting the backend on Google Cloud Run

The website (GitHub Pages) is public, so it can't hold API keys. The backend (`server/`) holds
them and runs on Google Cloud Run. GitHub deploys it automatically
(`.github/workflows/deploy-backend.yml`) whenever `server/` changes on `main`, so teammates only
need access to the GitHub repo. The keys live in Google Secret Manager; nobody else ever sees
them.

This is a one-time setup, done by the owner of the Google Cloud project.

## 1. Open Cloud Shell

In the [Google Cloud console](https://console.cloud.google.com), pick the project at the top,
then click the **Activate Cloud Shell** button (the `>_` icon, top right). A terminal opens in
the browser with `gcloud` ready; nothing to install. Paste the commands below into it.

Set these first (use your project ID, shown on the console's home page):

```bash
PROJECT_ID=your-project-id
REGION=us-east1
REPO_ID=1445102035   # the GitHub repo's permanent ID (it survives renames)

gcloud config set project $PROJECT_ID
PROJECT_NUMBER=$(gcloud projects describe $PROJECT_ID --format='value(projectNumber)')
```

The repo ID is GitHub's number for `lucyyyLL/MAS552-Civic-Lens-Demo`
(`https://api.github.com/repos/lucyyyLL/MAS552-Civic-Lens-Demo` shows it as `"id"`). Google
trusts the repo by this number rather than its name, so renaming the repo or moving it to another
account keeps deploys working.

If Cloud Shell restarts (after about an hour without use, when you close its tab, or after a long
session), run this block again before continuing. It forgets these variables, but everything
already created in Google Cloud stays.

## 2. Turn on the services

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com secretmanager.googleapis.com \
  iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com
```

The last three are what lets GitHub sign in to Google: IAM, the IAM Service Account Credentials
API and the Security Token Service API.

## 3. Check the secrets

The workflow expects six secrets with these names:

| Secret name                | Contents                                                   |
|----------------------------|------------------------------------------------------------|
| `anthropic-api`            | the Anthropic API key                                      |
| `tripoai-api`              | the Tripo API key                                          |
| `polypizza-api`            | the Poly Pizza API key                                     |
| `supabase-projectid`       | the Supabase project ID (or its URL)                       |
| `supabase-publishable-key` | the Supabase publishable key                               |
| `supabase-key`             | the Supabase secret key                                    |

Each holds just the value. See what you have:

```bash
gcloud secrets list
```

If yours are named differently, add your names as repo variables in step 7 (`SECRET_ANTHROPIC`,
`SECRET_TRIPO`, `SECRET_POLYPIZZA`, `SECRET_SUPABASE_PROJECT`, `SECRET_SUPABASE_PUBLISHABLE`,
`SECRET_SUPABASE_SECRET`) and use your names in the line below. Set it for the next step:

```bash
SECRETS="anthropic-api tripoai-api polypizza-api supabase-projectid supabase-publishable-key supabase-key"
```

## 4. The account the backend runs as

It is the only thing that can read the secrets.

```bash
gcloud iam service-accounts create civic-lens-api --display-name="Civic Lens API (runtime)"
RUNTIME_SA=civic-lens-api@$PROJECT_ID.iam.gserviceaccount.com

for SECRET in $SECRETS; do
  gcloud secrets add-iam-policy-binding $SECRET \
    --member=serviceAccount:$RUNTIME_SA --role=roles/secretmanager.secretAccessor
done
```

## 5. The account GitHub deploys as

```bash
gcloud iam service-accounts create github-deployer --display-name="GitHub deployer"
DEPLOY_SA=github-deployer@$PROJECT_ID.iam.gserviceaccount.com

for ROLE in roles/run.admin roles/cloudbuild.builds.editor roles/artifactregistry.admin \
            roles/storage.admin roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding $PROJECT_ID \
    --member=serviceAccount:$DEPLOY_SA --role=$ROLE --condition=None
done

# It may start the backend as the runtime account, and builds run as the default compute account
COMPUTE_SA=$PROJECT_NUMBER-compute@developer.gserviceaccount.com
for SA in $RUNTIME_SA $COMPUTE_SA; do
  gcloud iam service-accounts add-iam-policy-binding $SA \
    --member=serviceAccount:$DEPLOY_SA --role=roles/iam.serviceAccountUser
done
gcloud projects add-iam-policy-binding $PROJECT_ID \
  --member=serviceAccount:$COMPUTE_SA --role=roles/run.builder --condition=None
```

## 6. Let only this GitHub repo sign in (Workload Identity Federation)

Only GitHub Actions runs of this one repo (by its ID) can deploy as the deployer account.

```bash
gcloud iam workload-identity-pools create github \
  --location=global --display-name="GitHub"

gcloud iam workload-identity-pools providers create-oidc civic-lens \
  --location=global --workload-identity-pool=github \
  --display-name="Civic Lens repo" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
  --attribute-condition="assertion.repository_id=='$REPO_ID'"

gcloud iam service-accounts add-iam-policy-binding $DEPLOY_SA \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID"

# The values for step 7
echo "GCP_REGION        $REGION"
echo "GCP_WIF_PROVIDER  projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/civic-lens"
echo "GCP_DEPLOY_SA     $DEPLOY_SA"
echo "GCP_RUNTIME_SA    $RUNTIME_SA"
```

## 7. Tell GitHub (repo variables)

On GitHub, open the repo → **Settings** → **Secrets and variables** → **Actions** →
**Variables** tab → **New repository variable**, and add the four values the last command
printed: `GCP_REGION`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCP_RUNTIME_SA`. None of them is a
secret. (Add `SECRET_…` variables too if your secrets have other names; see step 3.)

## 8. First deploy

On GitHub: **Actions** → **Deploy backend to Cloud Run** → **Run workflow**. The first build
takes a few minutes. The log's last step prints the backend's address, like
`https://civic-lens-api-xxxxx-ue.a.run.app`, and checks that it answers.

## 9. Point the website at it

Add one more repo variable: `BACKEND_URL` = that address (no slash at the end). Then
**Actions** → **Deploy to GitHub Pages** → **Run workflow**. The website now uses the hosted
backend, and your computer no longer needs to be running.

## 10. Spending limits

- Anthropic console → Settings → Limits: a monthly limit.
- Tripo: keep only the credit you are happy to spend.
- Google Cloud: Billing → Budgets & alerts → a small budget with email alerts.

The backend only does paid work for signed-in users of the app (`server/auth.py`), and runs at
most 3 copies at once.

## After that

- **Teammates:** add them as collaborators on the GitHub repo. A push to `main` that changes
  `server/` redeploys the backend; any push redeploys the website.
- **Changing a key:** add a new version of the secret in Secret Manager, then rerun
  **Deploy backend to Cloud Run** so the service picks it up.
- **Working locally:** `npm run api` and `npm run serve` still use the `secrets` folder on your
  computer. A teammate without keys can build the site against the hosted backend instead:
  `$env:BACKEND_URL="https://…run.app"; npm run serve` (PowerShell).
