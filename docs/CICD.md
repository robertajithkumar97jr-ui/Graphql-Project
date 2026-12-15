# CI/CD pipeline (GitHub Actions)

```
PR ─────────────► ci.yml                                   (tests + cdk synth, no AWS access)

push to main ───► deploy.yml
                    verify (ci.yml)
                      └► deploy-dev ──► smoke test
                           └► deploy-prod  (environment "prod" = manual approval)
                                ├─ deploy ─► smoke test
                                └─ on failure ► rollback-prod (redeploys previous commit)

manual ─────────► rollback.yml  (choose stage + known-good commit)
```

## Workflows

| File | Trigger | What it does |
|---|---|---|
| `ci.yml` | PRs, called by `deploy.yml` | Per service: `npm ci`, typecheck, unit tests. Frontend: typecheck + production build. Infra: typecheck, assertion tests (private DB, internal ALB, etc.), `cdk synth` for `dev` **and** `prod` |
| `deploy.yml` | push to `main` | Orchestrates verify → dev → prod → rollback-on-failure. `concurrency: deploy` ensures only one deployment runs at a time and a running one is never cancelled |
| `_deploy-stage.yml` | called | Assume AWS role via OIDC → install → build frontend → `cdk deploy --all` → smoke test |
| `rollback.yml` | manual | Redeploys any commit SHA/tag to a stage |

## Deploy job in detail

1. `actions/checkout` (the requested ref).
2. `aws-actions/configure-aws-credentials` with `role-to-assume` - short-lived OIDC credentials.
3. Build frontend → `frontend/dist`.
4. `cdk deploy --all` deploys backend → frontend → monitoring in dependency order. Docker builds the Fargate image and pushes it to the CDK asset repository; esbuild bundles the Lambdas; the frontend stack uploads `dist/` plus a generated `config.json` (API URL, Cognito IDs) and invalidates only `index.html` and `config.json` in CloudFront.
5. **Smoke test** (reads the stack outputs): site returns 200, `config.json` points at the deployed API, and an **unauthenticated GraphQL call returns 401** (proves auth is enforced).

## Secrets and variables

| Name | Scope | Type |
|---|---|---|
| `AWS_DEPLOY_ROLE_ARN` | environment | secret (role ARN - not a credential) |
| `AWS_REGION`, `ALERT_EMAIL`, `DOMAIN_NAME`, `CERTIFICATE_ARN` | environment | variables |

Application secrets (DB password, internal key) are **never** in GitHub: Secrets Manager generates them and services read them at runtime.

## Gates before production

1. All unit + infrastructure tests green.
2. `cdk synth` succeeds for both stages.
3. Deployed and smoke-tested in `dev`.
4. Required-reviewer approval on the `prod` environment.
5. Canary Lambda deployment in prod with alarm-driven rollback (see [OPERATIONS.md](OPERATIONS.md)).
6. Smoke test of prod; failure triggers `rollback-prod`.

Recommended repo settings: protect `main` (require the `CI` checks + 1 review), forbid force-push.
