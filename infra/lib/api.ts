import * as path from 'node:path';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as appsync from 'aws-cdk-lib/aws-appsync';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as codedeploy from 'aws-cdk-lib/aws-codedeploy';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export interface ApiProps {
  stage: string;
  isProd: boolean;
  vpc: ec2.IVpc;
  lambdaSg: ec2.ISecurityGroup;
  dbSecret: secretsmanager.ISecret;
  internalKey: secretsmanager.ISecret;
  graphqlServerUrl: string;
  reservedConcurrency?: number;
  provisionedConcurrency: boolean;
  /** Canary traffic shifting + alarm rollback for Lambdas (needs CodeDeploy enabled on the account). */
  codeDeploy: boolean;
}

export interface ResolverFn {
  name: string;
  fn: lambda.IFunction;
  timeout: Duration;
}

/** Cognito + AppSync (GraphQL API) + the three resolver Lambdas behind a CodeDeploy-managed alias. */
export class Api extends Construct {
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly api: appsync.GraphqlApi;
  readonly functions: ResolverFn[] = [];

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);
    const removal = props.isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    // ---------- Authentication ----------
    this.userPool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: true,
      signInAliases: { username: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true } },
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: removal,
    });
    this.userPoolClient = this.userPool.addClient('Web', {
      generateSecret: false, // browser client: SRP, no secret
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(7),
    });

    // ---------- AppSync ----------
    this.api = new appsync.GraphqlApi(this, 'Api', {
      name: `tasks-${props.stage}`,
      definition: appsync.Definition.fromFile(path.join(__dirname, '../../schema/schema.graphql')),
      authorizationConfig: {
        defaultAuthorization: {
          authorizationType: appsync.AuthorizationType.USER_POOL,
          userPoolConfig: { userPool: this.userPool },
        },
      },
      logConfig: {
        fieldLogLevel: appsync.FieldLogLevel.ERROR,
        excludeVerboseContent: true,
        retention: logs.RetentionDays.ONE_MONTH,
      },
      xrayEnabled: true,
      queryDepthLimit: 10, // cheap protection against abusive deeply-nested queries
    });

    // ---------- Resolver Lambdas ----------
    const common = {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64, // ~20% cheaper than x86
      memorySize: 256,
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [props.lambdaSg],
      tracing: lambda.Tracing.ACTIVE,
      reservedConcurrentExecutions: props.reservedConcurrency,
      depsLockFilePath: path.join(__dirname, '../../services/resolvers/package-lock.json'),
      bundling: { minify: true, sourceMap: true, target: 'node24', externalModules: ['@aws-sdk/*', 'pg-native'] },
    };
    const entry = (f: string) => path.join(__dirname, '../../services/resolvers/src', f);

    const mk = (
      name: string,
      file: string,
      timeout: number,
      env: Record<string, string>,
      allowProvisioned = false,
    ) => {
      const fn = new nodejs.NodejsFunction(this, name, {
        ...common,
        entry: entry(file),
        handler: 'handler',
        timeout: Duration.seconds(timeout),
        environment: { NODE_OPTIONS: '--enable-source-maps', ...env },
        logGroup: new logs.LogGroup(this, `${name}Logs`, {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      });

      // Alias "live" is what AppSync calls. CodeDeploy shifts traffic to each new version and
      // rolls back automatically if the alias error alarm fires - this is the Lambda rollback path.
      const alias = new lambda.Alias(this, `${name}Live`, { aliasName: 'live', version: fn.currentVersion });
      const provisioned = allowProvisioned && props.provisionedConcurrency;
      // Opt-in (-c codeDeploy=true): the AWS account must be activated for CodeDeploy first.
      if (props.codeDeploy) {
        new codedeploy.LambdaDeploymentGroup(this, `${name}Deploy`, {
          alias,
          deploymentConfig:
            props.isProd && !provisioned // provisioned concurrency cannot be combined with weighted aliases
              ? codedeploy.LambdaDeploymentConfig.CANARY_10PERCENT_5MINUTES
              : codedeploy.LambdaDeploymentConfig.ALL_AT_ONCE,
          alarms: [
            new cloudwatch.Alarm(this, `${name}RollbackAlarm`, {
              alarmDescription: `Triggers automatic rollback of ${name} during a deployment`,
              metric: alias.metricErrors({ period: Duration.minutes(1), statistic: 'Sum' }),
              threshold: 1,
              evaluationPeriods: 1,
              treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
            }),
          ],
        });
      }

      if (provisioned) {
        // Warm capacity that follows utilisation (removes cold starts for the hot read path).
        alias
          .addAutoScaling({ minCapacity: 1, maxCapacity: 20 })
          .scaleOnUtilization({ utilizationTarget: 0.7 });
      }

      this.functions.push({ name, fn, timeout: Duration.seconds(timeout) });
      return alias;
    };

    const dbEnv = { DB_SECRET_ARN: props.dbSecret.secretArn };
    const queriesFn = mk('QueriesFn', 'queries.ts', 10, dbEnv, true);
    const mutationsFn = mk('MutationsFn', 'mutations.ts', 10, dbEnv);
    const statsFn = mk('StatsFn', 'stats.ts', 12, {
      GRAPHQL_SERVER_URL: props.graphqlServerUrl,
      INTERNAL_KEY_SECRET_ARN: props.internalKey.secretArn,
    });

    // ---------- Least-privilege grants (each function only gets what it needs) ----------
    for (const f of this.functions.filter((x) => x.name !== 'StatsFn')) props.dbSecret.grantRead(f.fn);
    props.internalKey.grantRead(this.functions.find((x) => x.name === 'StatsFn')!.fn);

    // ---------- Data sources + resolvers ----------
    const queriesDs = this.api.addLambdaDataSource('QueriesDs', queriesFn);
    const mutationsDs = this.api.addLambdaDataSource('MutationsDs', mutationsFn);
    const statsDs = this.api.addLambdaDataSource('StatsDs', statsFn);

    queriesDs.createResolver('GetTask', { typeName: 'Query', fieldName: 'getTask' });
    queriesDs.createResolver('ListTasks', { typeName: 'Query', fieldName: 'listTasks' });
    statsDs.createResolver('TaskStats', { typeName: 'Query', fieldName: 'taskStats' });
    mutationsDs.createResolver('CreateTask', { typeName: 'Mutation', fieldName: 'createTask' });
    mutationsDs.createResolver('UpdateTask', { typeName: 'Mutation', fieldName: 'updateTask' });
    mutationsDs.createResolver('DeleteTask', { typeName: 'Mutation', fieldName: 'deleteTask' });
  }
}
