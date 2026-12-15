# Architecture

Serverless GraphQL on AWS. **AWS AppSync** is the public GraphQL API (instead of SAM/API Gateway);
infrastructure is defined with **AWS CDK (TypeScript)**.

## Diagram

```mermaid
flowchart LR
  user([Browser / React app])

  subgraph edge[Edge]
    cf[CloudFront<br/>TLS 1.2+, OAC, cache policies]
    s3[(S3 bucket<br/>private)]
  end

  subgraph auth[Identity]
    cog[Cognito User Pool]
  end

  subgraph api[API]
    as[AppSync GraphQL API<br/>queries / mutations / subscriptions]
  end

  subgraph vpc[VPC]
    subgraph app[Private subnets - app tier]
      lq[Lambda: queries]
      lm[Lambda: mutations]
      ls[Lambda: stats]
      alb[Internal ALB]
      ecs[ECS Fargate<br/>private GraphQL server<br/>autoscaling 1-10 tasks]
    end
    subgraph data[Isolated subnets - data tier]
      rds[(RDS PostgreSQL<br/>primary + read replica)]
    end
    nat[NAT gateway]
  end

  sm[[Secrets Manager<br/>DB credentials, internal API key]]
  cw[[CloudWatch<br/>Logs, Metrics, Alarms, Dashboard]]
  sns[SNS alerts -> email]

  subgraph cicd[CI/CD]
    gh[GitHub Actions<br/>OIDC, no stored keys]
    cfn[CloudFormation<br/>auto rollback]
    cd[CodeDeploy<br/>canary + alarm rollback]
  end

  user -->|HTTPS| cf --> s3
  user -->|sign in| cog
  user -->|GraphQL + WebSocket, JWT| as
  as -->|direct Lambda resolver| lq & lm & ls
  lq & lm --> rds
  ls -->|HTTP + x-internal-key| alb --> ecs
  ecs --> rds
  lq & lm & ls -.->|read secret| sm
  ecs -.->|secrets injected at start| sm
  app --- nat
  as & lq & lm & ls & ecs & rds -.-> cw
  cw --> sns
  gh --> cfn --> vpc
  cfn --> cd -.-> lq & lm & ls
  gh -->|build + upload| s3
```

## Request flows

| Operation | Path |
|---|---|
| Load the site | Browser → CloudFront → S3 (OAC). `index.html`/`config.json` never cached; hashed assets cached 1 year |
| Sign in | Browser ↔ Cognito (SRP). Returns a JWT |
| `listTasks`, `getTask` | AppSync (Cognito auth) → **queries Lambda** → RDS |
| `createTask`, `updateTask`, `deleteTask` | AppSync → **mutations Lambda** → RDS. Owner = caller's Cognito username |
| Subscriptions `onCreate/Update/DeleteTask` | AppSync WebSocket, triggered by the matching mutation |
| `taskStats` | AppSync → **stats Lambda** (in VPC) → internal ALB → **Fargate GraphQL server** → RDS read replica (or primary) |

## Components

| Requirement | Implementation | Code |
|---|---|---|
| React frontend, cost-optimised, caching, access control, SSL | S3 + CloudFront (price class 100, OAC, HTTPS redirect, TLS 1.2, security headers + CSP) | `infra/lib/frontend-stack.ts` |
| Lambda functions (TypeScript/Node) for GraphQL ops | 3 Lambdas bundled with esbuild, ARM64, behind AppSync direct resolvers | `services/resolvers`, `infra/lib/api.ts` |
| Serverless Framework / SAM | **Replaced by AppSync + CDK** (as requested) | `infra/` |
| Private GraphQL server on ECS Fargate | graphql-yoga on Fargate, internal ALB, no public IP, key-authenticated | `services/graphql-server`, `infra/lib/graphql-server.ts` |
| RDS in private subnet | PostgreSQL 16, isolated subnets (no internet route), SG allows only Lambda + Fargate SGs | `infra/lib/database.ts`, `infra/lib/network.ts` |
| CI/CD | GitHub Actions: verify → dev → smoke → prod (approval) → smoke → auto-rollback | `.github/workflows` |
| Monitoring | CloudWatch alarms (Lambda, AppSync, ECS, ALB, RDS) → SNS, plus a dashboard | `infra/lib/monitoring-stack.ts` |
| IAM | Per-function least-privilege grants, OIDC deploy role | see [SECURITY.md](SECURITY.md) |
| Secrets | RDS-generated secret + generated internal key in Secrets Manager | see [SECURITY.md](SECURITY.md) |
| Scaling | Lambda native scaling (+ optional provisioned-concurrency autoscaling), Fargate target-tracking, RDS storage autoscaling + read replica | see [OPERATIONS.md](OPERATIONS.md) |
| Rollback | CloudFormation, ECS circuit breaker, CodeDeploy alarms, Git redeploy | see [OPERATIONS.md](OPERATIONS.md) |

## Stacks

| Stack | Contents |
|---|---|
| `tasks-<stage>-backend` | VPC, security groups, RDS (+replica), Fargate service + internal ALB, Cognito, AppSync, Lambdas. One stack so a failed update rolls back atomically |
| `tasks-<stage>-frontend` | S3, CloudFront, content deployment, runtime `config.json` |
| `tasks-<stage>-monitoring` | SNS topic, alarms, dashboard |

`stage` = `dev` or `prod`; prod adds Multi-AZ RDS, a read replica, 2 NAT gateways, 2+ Fargate tasks, canary Lambda deployments and deletion protection.
