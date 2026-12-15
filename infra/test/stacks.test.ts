import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { BackendStack } from '../lib/backend-stack';
import { FrontendStack } from '../lib/frontend-stack';
import { MonitoringStack } from '../lib/monitoring-stack';

const env = { account: '111111111111', region: 'us-east-1' };

function build(isProd: boolean, codeDeploy = false) {
  const app = new cdk.App();
  const backend = new BackendStack(app, 'b', {
    env,
    stage: isProd ? 'prod' : 'dev',
    isProd,
    natGateways: 1,
    readReplica: isProd,
    provisionedConcurrency: false,
    codeDeploy,
    backupDays: isProd ? 7 : 1,
  });
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>');
  const frontend = new FrontendStack(app, 'f', {
    env,
    stage: 'dev',
    isProd,
    distPath: dist,
    graphqlEndpoint: backend.api.graphqlUrl,
    userPoolId: backend.userPool.userPoolId,
    userPoolClientId: backend.userPoolClient.userPoolClientId,
  });
  const monitoring = new MonitoringStack(app, 'm', { env, stage: 'dev', alertEmail: 'ops@example.com', backend });
  return {
    backend: Template.fromStack(backend),
    frontend: Template.fromStack(frontend),
    monitoring: Template.fromStack(monitoring),
  };
}

describe('stacks', { timeout: 120_000 }, () => {
  const { backend, frontend, monitoring } = build(false);

  it('database is private, encrypted, and not exposed', () => {
    backend.hasResourceProperties('AWS::RDS::DBInstance', {
      PubliclyAccessible: false,
      StorageEncrypted: true,
      Engine: 'postgres',
    });
  });

  it('database only accepts traffic from the lambda and fargate security groups', () => {
    const rules = backend.findResources('AWS::EC2::SecurityGroupIngress', {
      Properties: { FromPort: 5432, ToPort: 5432 },
    });
    expect(Object.keys(rules)).toHaveLength(2);
    for (const r of Object.values(rules)) {
      expect(r.Properties.CidrIp).toBeUndefined();
      expect(r.Properties.SourceSecurityGroupId).toBeDefined();
    }
  });

  it('GraphQL server load balancer is internal', () => {
    backend.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
  });

  it('AppSync API uses Cognito and has 6 Lambda resolvers', () => {
    backend.hasResourceProperties('AWS::AppSync::GraphQLApi', { AuthenticationType: 'AMAZON_COGNITO_USER_POOLS' });
    expect(Object.keys(backend.findResources('AWS::AppSync::Resolver'))).toHaveLength(6);
  });

  it('ECS service autoscales and rolls back on failed deployments', () => {
    backend.hasResourceProperties('AWS::ECS::Service', {
      DeploymentConfiguration: Match.objectLike({ DeploymentCircuitBreaker: { Enable: true, Rollback: true } }),
    });
    backend.resourceCountIs('AWS::ApplicationAutoScaling::ScalableTarget', 1);
  });

  it('CodeDeploy is off by default (account may not be activated for it)', () => {
    backend.resourceCountIs('AWS::CodeDeploy::DeploymentGroup', 0);
  });

  it('with codeDeploy=true every Lambda deployment is guarded by CodeDeploy', () => {
    build(false, true).backend.resourceCountIs('AWS::CodeDeploy::DeploymentGroup', 3);
  });

  it('frontend bucket is private and CloudFront redirects to HTTPS', () => {
    frontend.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }),
    });
    frontend.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    });
  });

  it('creates alarms for lambda, appsync, ecs and rds, wired to SNS', () => {
    const alarms = Object.values(monitoring.findResources('AWS::CloudWatch::Alarm'));
    expect(alarms.length).toBeGreaterThanOrEqual(15);
    expect(alarms.every((a) => (a.Properties.AlarmActions ?? []).length > 0)).toBe(true);
    monitoring.resourceCountIs('AWS::SNS::Subscription', 1);
  });

  it('prod gets Multi-AZ, deletion protection and a read replica', () => {
    const prod = build(true).backend;
    prod.hasResourceProperties('AWS::RDS::DBInstance', { MultiAZ: true, DeletionProtection: true });
    expect(Object.keys(prod.findResources('AWS::RDS::DBInstance'))).toHaveLength(2);
  });
});
