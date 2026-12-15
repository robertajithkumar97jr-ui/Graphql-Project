# Operations: monitoring, scaling, rollback

## Monitoring (CloudWatch)

All logs have 1-month retention: Lambda (`/aws/lambda/...`), Fargate (`graphql-server` stream), AppSync (errors only), RDS (`postgresql`, `upgrade`). X-Ray tracing is on for AppSync and Lambda; ECS Container Insights is on.

Alarms (`tasks-<stage>-*`) notify the SNS topic (email via `ALERT_EMAIL`) on ALARM **and** OK:

| Area | Alarm | Threshold |
|---|---|---|
| Lambda (each of 3) | errors | ≥ 3 in 5 min × 2 periods |
| | p95 duration | ≥ 80 % of the function timeout |
| | throttles | ≥ 1 |
| AppSync | 5XX errors | ≥ 5 in 5 min |
| | p95 latency | ≥ 3 s |
| ECS Fargate | CPU / memory | ≥ 85 % for 15 min (means autoscaling is saturated) |
| ALB → tasks | target 5xx | ≥ 5 in 5 min |
| | unhealthy hosts | ≥ 1 |
| RDS | CPU | ≥ 80 % for 15 min |
| | connections | ≥ 80 (t4g.micro `max_connections` ≈ 112) |
| | free storage | < 2 GiB |
| | freeable memory | < 100 MiB |

The `tasks-<stage>` **dashboard** graphs invocations/errors/p95 per Lambda, AppSync 4xx/5xx/latency, Fargate CPU/memory, and RDS CPU/connections/storage/memory.

Useful queries (CloudWatch Logs Insights, Lambda log groups):
```
fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 50
```

## Scaling strategy

| Layer | Mechanism | Setting |
|---|---|---|
| AppSync / Cognito / CloudFront / S3 | fully managed, scale automatically | - |
| Lambda | scales out per request natively. Optional `-c provisionedConcurrency=true` adds **Application Auto Scaling** on the `queries` alias (1-20 warm environments, target 70 % utilisation). Optional `-c reservedConcurrency=N` caps each function to protect the DB | optional (new accounts have low concurrency quotas, so off by default) |
| ECS Fargate | target-tracking: CPU 60 %, memory 75 %, 500 requests per target. dev 1-3 tasks, prod 2-10. Fast scale-out (1 min), slow scale-in (5 min) | `graphql-server.ts` |
| RDS storage | storage auto scaling 20 → 100 GiB | `database.ts` |
| RDS reads | read replica (`-c readReplica=true`, always on in prod). The Fargate server reads from it (`DB_READ_HOST`) | `database.ts` |
| RDS compute | vertical (change instance class; Multi-AZ failover keeps downtime to ~1-2 min) | - |

> RDS (non-Aurora) cannot add or remove read replicas automatically. If you need elastic read capacity, switch the engine to **Aurora Serverless v2** (replica autoscaling + ACU scaling) - the VPC, security groups, secrets and application code stay the same.

Cost levers: ARM64 Lambdas, Fargate min 1 task in dev, CloudFront price class 100, single NAT in dev.

## Rollback strategy

Defence in depth - each layer catches a different failure:

| # | Failure | Automatic response |
|---|---|---|
| 1 | Any CloudFormation resource fails to create/update (bad template, quota, IAM) | **CloudFormation rolls the stack back** to the last good state; CI job fails |
| 2 | New Fargate image crashes or fails health checks | **ECS deployment circuit breaker** stops the rollout and restores the previous task definition |
| 3 | New Lambda version throws errors (**opt-in**: deploy with `-c codeDeploy=true`; the AWS account must be activated for CodeDeploy, otherwise stack creation fails with "needs a subscription for the service") | **CodeDeploy** shifts the `live` alias gradually (prod: 10 % canary for 5 min, dev: immediate) and **rolls back to the previous version** if the alias error alarm fires. AppSync always calls the alias, so a rollback needs no API change |
| 4 | Deployment succeeds but the smoke test fails (site down, auth broken) | `rollback-prod` job redeploys `github.event.before`, the previous commit, then smoke-tests it |
| 5 | Bug found later | **Manual rollback**: Actions → *Manual rollback* → pick stage + known-good commit SHA |

Immediate emergency options without CI:

```bash
# Lambda: point the alias back to the previous version
aws lambda list-versions-by-function --function-name <fn> --query 'Versions[-3:].Version'
aws lambda update-alias --function-name <fn> --name live --function-version <previous>

# ECS: redeploy the previous task definition revision
aws ecs update-service --cluster <cluster> --service <service> --task-definition <family>:<previous-rev>
```

### Database changes

Schema creation is idempotent (`CREATE ... IF NOT EXISTS`) and additive. Keep migrations **backwards compatible** (add columns/tables first, remove in a later release) so app rollbacks never need a DB rollback. RDS automated backups + (in prod) a final snapshot protect against data loss; restore with point-in-time recovery to a new instance.

## Runbook: common alerts

| Alert | First checks |
|---|---|
| Lambda errors | Logs for that function; recent deployment? (CodeDeploy may already be rolling back) |
| `StatsFn` errors / ALB 5xx | Fargate task logs; is the internal key secret changed? DB reachable? |
| RDS connections high | Lambda concurrency spike; set `reservedConcurrency` or add RDS Proxy |
| RDS storage low | Storage autoscaling max (100 GiB) reached; raise `maxAllocatedStorage` |
| Unhealthy hosts | `aws ecs describe-services` events; circuit breaker may be rolling back |
