# Serverless GraphQL on AWS (AppSync + Lambda + Fargate + RDS)

A "Team Tasks" app that demonstrates a production-style serverless GraphQL architecture:

- **React** SPA on S3 + CloudFront (HTTPS, caching, private bucket)
- **AWS AppSync** GraphQL API (queries, mutations, **subscriptions**) secured by **Cognito**
- **TypeScript Lambda** resolvers (VPC) → **RDS PostgreSQL** in isolated subnets
- **Private GraphQL server** (graphql-yoga) on **ECS Fargate** behind an internal ALB, called by a Lambda
- **CloudWatch** alarms + dashboard, **Secrets Manager**, least-privilege **IAM**
- **GitHub Actions** CI/CD (OIDC), auto scaling, multi-layer automatic rollback
- Infrastructure as code with **AWS CDK (TypeScript)** - AppSync replaces SAM

```
frontend/              React + Vite + Amplify client
schema/schema.graphql  AppSync schema
services/resolvers/    3 Lambda resolvers (queries, mutations, stats) - TypeScript
services/graphql-server/  Private GraphQL server (Fargate, Dockerfile)
infra/                 CDK app: network, database, graphql-server, api, frontend, monitoring
  bootstrap/           One-time GitHub OIDC role (CloudFormation)
.github/workflows/     ci, deploy, _deploy-stage, rollback
docs/                  Architecture, deployment, security, CI/CD, operations
```

## Documentation

| Doc | Covers |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Diagram, request flows, requirement → implementation map |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | How to deploy and test, cost notes, teardown |
| [docs/SECURITY.md](docs/SECURITY.md) | IAM policies, secrets, network, database security |
| [docs/CICD.md](docs/CICD.md) | Pipeline steps and configuration |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Monitoring/alarms, scaling, rollback strategy, runbook |

## Quick start

```bash
npm ci --prefix services/resolvers
npm ci --prefix frontend && npm run build --prefix frontend
cd infra && npm ci
npx cdk bootstrap            # once per account/region
npx cdk deploy --all -c stage=dev -c alertEmail=you@example.com
```

Then open the `SiteUrl` output. Full steps: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## GraphQL API

```graphql
query    { listTasks(status: TODO, limit: 50) { id title status owner } }
query    { taskStats { total todo inProgress done avgAgeHours } }   # via Fargate
mutation { createTask(input: { title: "Ship it" }) { id } }
mutation { updateTask(input: { id: "…", status: DONE }) { id status } }
mutation { deleteTask(id: "…") { id } }
subscription { onCreateTask { id title } }
```
