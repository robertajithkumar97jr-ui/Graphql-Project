# Security: IAM, secrets, database

## Network isolation

| Tier | Subnets | Contains | Internet |
|---|---|---|---|
| public | 2 AZs | NAT gateways only | yes |
| app | private, NAT egress | Lambdas, Fargate tasks, **internal** ALB | outbound only |
| data | isolated | RDS | **none** (no route) |

Security-group rules (all rules reference groups, never CIDRs):

| Destination | Port | Allowed source |
|---|---|---|
| RDS | 5432 | Lambda SG, Fargate SG |
| Internal ALB | 80 | Lambda SG |
| Fargate tasks | 3000 | ALB SG |

The database SG and ALB SG have **no outbound rules** except the ALB → tasks path. Nothing is publicly reachable except CloudFront and AppSync (both authenticated or static).

## IAM

| Principal | Permissions | How it is granted |
|---|---|---|
| queries / mutations Lambda role | `secretsmanager:GetSecretValue` on the **DB secret only**, X-Ray write, VPC ENI management, own log group | `secret.grantRead(fn)` |
| stats Lambda role | `GetSecretValue` on the **internal API key only**, plus the same basics. No database secret, no DB network path | `internalKey.grantRead(fn)` |
| Fargate task **execution** role | Pull the image, write logs, read the 5 injected secrets (DB secret + internal key) | automatic from `ecs.Secret.fromSecretsManager` |
| Fargate task role | none (app makes no AWS API calls) | default empty role |
| AppSync | Invoke the three Lambda **aliases** only | `addLambdaDataSource` |
| CodeDeploy | Shift Lambda alias traffic | managed service role |
| GitHub Actions role | `sts:AssumeRole` on `cdk-*` bootstrap roles + `cloudformation:DescribeStacks` on `tasks-*` | `infra/bootstrap/github-oidc.yaml` |

The CI role can't touch resources directly; CDK's bootstrap roles do the work, and they are the only thing that can create IAM roles.

### OIDC trust (no long-lived keys)

The deploy role trusts `token.actions.githubusercontent.com` only for tokens whose `sub` is `repo:<org>/<repo>:ref:refs/heads/main` or the `dev` / `prod` **environment** of that repo. Forks and other branches cannot assume it. Credentials last 1 hour.

### End users

Cognito User Pool: self sign-up with email verification, 12-char password policy, optional TOTP MFA, SRP auth (no client secret), `preventUserExistenceErrors`. AppSync authorises every operation with the pool's JWT; resolvers enforce **ownership** (only the creator can update/delete a task) using the verified identity, never client-supplied fields. Query depth is limited to 10.

## Secrets

| Secret | Created by | Contents | Consumers |
|---|---|---|---|
| RDS credentials | RDS (`fromGeneratedSecret`) | host, port, user, password, dbname | Lambdas (read at cold start, cached), Fargate (injected as env vars at task start) |
| Internal API key | Secrets Manager `generateSecretString` (48 chars) | random key | stats Lambda, Fargate |

- No secret appears in source, GitHub, CloudFormation templates (dynamic references), Docker images, or Lambda env vars - Lambdas get only the secret **ARN**.
- GitHub holds only a role ARN. DB credentials never pass through CI.
- Lambda caches secrets per warm container; Fargate reads them at task start. **If you rotate**, restart the tasks (`aws ecs update-service --force-new-deployment`) and let Lambdas recycle. Automatic rotation is intentionally not enabled because the Fargate injection model reads secrets only at start-up. Rotating means moving to a read-per-connection design or RDS Proxy.
- The internal key is compared in constant time (`crypto.timingSafeEqual`).

## Database best practices applied

- Private, **isolated** subnets, `publiclyAccessible: false`
- Encryption at rest (KMS), TLS enforced by `rds.force_ssl` (default for PostgreSQL 15+)
- Generated credentials; per-service least privilege is the next step (see below)
- Automated backups (1 day dev, 14 days prod), Multi-AZ + deletion protection + snapshot-on-delete in prod
- Storage autoscaling to 100 GiB, PostgreSQL + upgrade logs exported to CloudWatch
- Parameterised queries only (no string-built SQL); advisory-locked idempotent schema creation
- Small connection pools (`max: 2` per Lambda container) with reserved-concurrency cap available to protect `max_connections`

### Known tradeoffs and hardening backlog

1. Both Lambdas and Fargate use the admin (`appadmin`) credentials. Production hardening: create `app_rw` / `app_ro` roles and give the Fargate analytics service the read-only one.
2. TLS to RDS is encrypted but the server certificate is not verified (`rejectUnauthorized: false`). Bundle the RDS CA bundle and flip it to `true` for full verification.
3. The internal ALB listens on HTTP inside the VPC; add an ACM private cert + HTTPS listener if policy requires encryption in transit between tiers.
4. For high Lambda concurrency add **RDS Proxy** to pool connections.
5. Add AWS WAF on CloudFront / AppSync if the site is exposed to the public internet at scale (not enabled to keep cost low).
