import * as cdk from 'aws-cdk-lib';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { Api } from './api';
import { Database } from './database';
import { GraphqlServer } from './graphql-server';
import { Network } from './network';

export interface BackendStackProps extends cdk.StackProps {
  stage: string;
  isProd: boolean;
  natGateways: number;
  readReplica: boolean;
  reservedConcurrency?: number;
  provisionedConcurrency: boolean;
  codeDeploy: boolean;
  backupDays: number;
}

/**
 * Everything stateful + the API in ONE stack on purpose: a failed update rolls the whole
 * backend back atomically (CloudFormation), and security-group rules never cross stack boundaries.
 */
export class BackendStack extends cdk.Stack {
  readonly network: Network;
  readonly database: Database;
  readonly server: GraphqlServer;
  readonly apiConstruct: Api;
  readonly api: Api['api'];
  readonly userPool: Api['userPool'];
  readonly userPoolClient: Api['userPoolClient'];

  constructor(scope: Construct, id: string, props: BackendStackProps) {
    super(scope, id, props);

    this.network = new Network(this, 'Network', { natGateways: props.natGateways });

    this.database = new Database(this, 'Database', {
      vpc: this.network.vpc,
      securityGroup: this.network.dbSg,
      isProd: props.isProd,
      readReplica: props.readReplica,
      backupDays: props.backupDays,
    });

    // Random 48-char key shared by the resolver Lambda and the private GraphQL server.
    const internalKey = new secretsmanager.Secret(this, 'InternalApiKey', {
      description: 'Shared key for Lambda -> private GraphQL server calls',
      generateSecretString: { passwordLength: 48, excludePunctuation: true },
    });

    this.server = new GraphqlServer(this, 'GraphqlServer', {
      vpc: this.network.vpc,
      albSg: this.network.albSg,
      serviceSg: this.network.serviceSg,
      dbSecret: this.database.secret,
      internalKey,
      readHost: this.database.replica?.dbInstanceEndpointAddress,
      isProd: props.isProd,
    });

    this.apiConstruct = new Api(this, 'Api', {
      stage: props.stage,
      isProd: props.isProd,
      vpc: this.network.vpc,
      lambdaSg: this.network.lambdaSg,
      dbSecret: this.database.secret,
      internalKey,
      graphqlServerUrl: this.server.url,
      reservedConcurrency: props.reservedConcurrency,
      provisionedConcurrency: props.provisionedConcurrency,
      codeDeploy: props.codeDeploy,
    });
    this.api = this.apiConstruct.api;
    this.userPool = this.apiConstruct.userPool;
    this.userPoolClient = this.apiConstruct.userPoolClient;

    new cdk.CfnOutput(this, 'GraphqlUrl', { value: this.api.graphqlUrl });
    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'PrivateGraphqlServerUrl', { value: this.server.url, description: 'Internal ALB (VPC only)' });
    new cdk.CfnOutput(this, 'DbSecretArn', { value: this.database.secret.secretArn });
  }
}
