# Deploy and test

## Prerequisites

- AWS account + credentials with admin rights (first deploy only; afterwards CI deploys via OIDC)
- Node.js 22, Docker (CDK builds the Fargate image), AWS CLI v2
- A GitHub repository for this code

## 1. One-time AWS setup

```bash
export AWS_REGION=ap-south-1
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)

# Prepare CDK in the account/region (creates the cdk-* roles the pipeline will use)
cd infra && npm ci && npx cdk bootstrap aws://$ACCOUNT/$AWS_REGION

# Let GitHub Actions deploy via OIDC (no access keys)
aws cloudformation deploy --stack-name github-oidc-tasks \
  --template-file bootstrap/github-oidc.yaml --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides GitHubOrg=<your-org-or-user> GitHubRepo=<your-repo>aws cloudformation describe-stacks --stack-name github-oidc-tasks \
  --query "Stacks[0].Outputs[?OutputKey=='DeployRoleArn'].OutputValue" --output text
```

Set `CreateOidcProvider=false` if the account already has the GitHub OIDC provider.

## 2. Configure GitHub

Create two **environments**, `dev` and `prod`. On `prod`, enable **Required reviewers** (manual approval gate).

| Where | Name | Value |
|---|---|---|
| each environment, *secret* | `AWS_DEPLOY_ROLE_ARN` | role ARN from step 1 |
| each environment, *variable* | `AWS_REGION` | e.g. `ap-south-1` |
| each environment, *variable* | `ALERT_EMAIL` | where CloudWatch alarms are sent |
| optional, *variable* | `DOMAIN_NAME` + `CERTIFICATE_ARN` | custom domain + ACM cert **in us-east-1** |

No database passwords or API keys go in GitHub - they are generated inside AWS Secrets Manager.

## 3. Deploy

**Via CI/CD (normal path):** push to `main`. See [CICD.md](CICD.md).

**Manually from your laptop:**

```bash
npm ci --prefix services/resolvers
npm ci --prefix frontend && npm run build --prefix frontend
cd infra && npm ci
npx cdk deploy --all -c stage=dev -c alertEmail=you@example.com
```

First deploy takes ~20 min (RDS + NAT + CloudFront). Confirm the SNS subscription email.
Outputs: `SiteUrl` (frontend), `GraphqlUrl` (AppSync), `UserPoolId`, `UserPoolClientId`.

Optional context flags: `-c codeDeploy=true` (canary Lambda rollback; needs CodeDeploy activated on the account), `-c readReplica=true`, `-c provisionedConcurrency=true`, `-c reservedConcurrency=20`.

## 4. Test

1. **Unit / infra tests:** `npm test` in `services/resolvers`, `services/graphql-server`, `infra`.
2. **Open the site** (`SiteUrl`), create an account (email verification code), add tasks.
3. **Realtime:** open the site in two browsers - changes appear in both through AppSync subscriptions.
4. **Private GraphQL server:** the stats bar (total / in progress / done / avg age) comes from Lambda → internal ALB → Fargate → RDS. If it renders, the whole private path works.
5. **Auth:** an unauthenticated call must fail:
   ```bash
   curl -s -X POST "$GRAPHQL_URL" -H 'content-type: application/json' -d '{"query":"{ listTasks { id } }"}'
   # -> 401 UnauthorizedException
   ```
6. **Authenticated API call** (replace the token with an ID token from the browser's local storage, or use the AppSync console *Queries* tab):
   ```bash
   curl -s -X POST "$GRAPHQL_URL" -H "authorization: $ID_TOKEN" -H 'content-type: application/json' \
     -d '{"query":"mutation { createTask(input:{title:\"hello\"}) { id title owner } }"}'
   ```
7. **Alarms:** `aws cloudwatch describe-alarms --alarm-name-prefix tasks-dev-` and open the `tasks-dev` dashboard.

## Local frontend development

```bash
cp frontend/public/config.example.json frontend/public/config.json   # fill with stack outputs
cd frontend && npm ci && npm run dev
```

## Tear down

```bash
cd infra && npx cdk destroy --all -c stage=dev
```

`prod` has deletion protection and snapshot-on-delete for RDS - disable protection first if you really want it gone.

## Cost notes (us-east-1, approximate, dev)

NAT gateway ≈ $33/mo, internal ALB ≈ $17/mo, RDS t4g.micro ≈ $13/mo, Fargate 0.25 vCPU ≈ $9/mo; Lambda, AppSync, Cognito, S3 and CloudFront are pay-per-use and near zero at low traffic. **Run `cdk destroy` when you finish demoing.** Cutting NAT cost further (VPC endpoints instead) is the first optimisation if this runs long term.
