#!/usr/bin/env node
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { BackendStack } from '../lib/backend-stack';
import { FrontendStack } from '../lib/frontend-stack';
import { MonitoringStack } from '../lib/monitoring-stack';

const app = new cdk.App();

const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;
const flag = (k: string, dflt = false) => (ctx(k) === undefined ? dflt : String(ctx(k)) === 'true');

const stage = ctx('stage') ?? 'dev';
if (!/^[a-z][a-z0-9-]{1,10}$/.test(stage)) throw new Error(`Invalid stage "${stage}"`);
const isProd = stage === 'prod';

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? 'ap-south-1',
};
const prefix = `tasks-${stage}`;

const backend = new BackendStack(app, `${prefix}-backend`, {
  env,
  stage,
  isProd,
  // Cost vs. availability: 1 NAT gateway in non-prod, one per AZ in prod.
  natGateways: isProd ? 2 : 1,
  readReplica: flag('readReplica', isProd),
  reservedConcurrency: ctx('reservedConcurrency') ? Number(ctx('reservedConcurrency')) : undefined,
  provisionedConcurrency: flag('provisionedConcurrency', false),
  // Off by default: brand-new AWS accounts must be activated for CodeDeploy first.
  codeDeploy: flag('codeDeploy', false),
  // Free-plan AWS accounts reject backup retention above 1 day (use -c backupDays=14 on paid plans).
  backupDays: ctx('backupDays') ? Number(ctx('backupDays')) : 1,
});

const frontend = new FrontendStack(app, `${prefix}-frontend`, {
  env,
  stage,
  isProd,
  distPath: path.join(__dirname, '../../frontend/dist'),
  graphqlEndpoint: backend.api.graphqlUrl,
  userPoolId: backend.userPool.userPoolId,
  userPoolClientId: backend.userPoolClient.userPoolClientId,
  domainName: ctx('domainName'),
  certificateArn: ctx('certificateArn'), // ACM certificate in us-east-1
});

// Separate website for the GraphQL backend (query editor + live events), on its own CloudFront URL.
new FrontendStack(app, `${prefix}-backend-ui`, {
  env,
  stage,
  isProd,
  distPath: path.join(__dirname, '../../frontend/dist-backend'),
  graphqlEndpoint: backend.api.graphqlUrl,
  userPoolId: backend.userPool.userPoolId,
  userPoolClientId: backend.userPoolClient.userPoolClientId,
});

new MonitoringStack(app, `${prefix}-monitoring`, {
  env,
  stage,
  alertEmail: ctx('alertEmail'),
  backend,
});

cdk.Tags.of(app).add('project', 'graphql-serverless');
cdk.Tags.of(app).add('stage', stage);
void frontend;
