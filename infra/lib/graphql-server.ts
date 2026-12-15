import * as path from 'node:path';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export interface GraphqlServerProps {
  vpc: ec2.IVpc;
  albSg: ec2.ISecurityGroup;
  serviceSg: ec2.ISecurityGroup;
  dbSecret: secretsmanager.ISecret;
  /** Shared key the resolver Lambda must present. */
  internalKey: secretsmanager.ISecret;
  /** Optional read-replica endpoint for analytics reads. */
  readHost?: string;
  isProd: boolean;
}

/** Private GraphQL server: Fargate tasks behind an INTERNAL ALB - no public ingress at all. */
export class GraphqlServer extends Construct {
  readonly cluster: ecs.Cluster;
  readonly service: ecs.FargateService;
  readonly alb: elbv2.ApplicationLoadBalancer;
  readonly targetGroup: elbv2.ApplicationTargetGroup;
  readonly url: string;

  constructor(scope: Construct, id: string, props: GraphqlServerProps) {
    super(scope, id);

    this.cluster = new ecs.Cluster(this, 'Cluster', { vpc: props.vpc, containerInsights: true });

    const taskDef = new ecs.FargateTaskDefinition(this, 'Task', {
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.X86_64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });

    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    taskDef.addContainer('app', {
      image: ecs.ContainerImage.fromAsset(path.join(__dirname, '../../services/graphql-server'), {
        platform: Platform.LINUX_AMD64,
      }),
      portMappings: [{ containerPort: 3000 }],
      readonlyRootFilesystem: true,
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'graphql-server', logGroup }),
      environment: { PORT: '3000', NODE_ENV: 'production', ...(props.readHost ? { DB_READ_HOST: props.readHost } : {}) },
      // Injected by the ECS agent at start-up from Secrets Manager (via the task EXECUTION role).
      secrets: {
        DB_HOST: ecs.Secret.fromSecretsManager(props.dbSecret, 'host'),
        DB_USER: ecs.Secret.fromSecretsManager(props.dbSecret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(props.dbSecret, 'password'),
        DB_NAME: ecs.Secret.fromSecretsManager(props.dbSecret, 'dbname'),
        INTERNAL_API_KEY: ecs.Secret.fromSecretsManager(props.internalKey),
      },
      healthCheck: {
        command: ['CMD-SHELL', 'wget -qO- http://127.0.0.1:3000/health || exit 1'],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(15),
      },
    });

    const minTasks = props.isProd ? 2 : 1;
    this.service = new ecs.FargateService(this, 'Service', {
      cluster: this.cluster,
      taskDefinition: taskDef,
      desiredCount: minTasks,
      securityGroups: [props.serviceSg],
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      assignPublicIp: false,
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      // Failed deployments (tasks that never become healthy) roll back automatically.
      circuitBreaker: { rollback: true },
    });

    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: props.vpc,
      internetFacing: false,
      securityGroup: props.albSg,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      dropInvalidHeaderFields: true,
    });
    const listener = this.alb.addListener('Http', { port: 80, protocol: elbv2.ApplicationProtocol.HTTP, open: false });
    this.targetGroup = listener.addTargets('Tasks', {
      port: 3000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [this.service],
      deregistrationDelay: Duration.seconds(30),
      healthCheck: { path: '/health', healthyHttpCodes: '200', interval: Duration.seconds(30) },
    });

    // ---- Auto scaling: tasks follow CPU, memory and request rate ----
    const scaling = this.service.autoScaleTaskCount({ minCapacity: minTasks, maxCapacity: props.isProd ? 10 : 3 });
    scaling.scaleOnCpuUtilization('Cpu', {
      targetUtilizationPercent: 60,
      scaleOutCooldown: Duration.minutes(1),
      scaleInCooldown: Duration.minutes(5),
    });
    scaling.scaleOnMemoryUtilization('Memory', { targetUtilizationPercent: 75 });
    scaling.scaleOnRequestCount('Requests', { requestsPerTarget: 500, targetGroup: this.targetGroup });

    this.url = `http://${this.alb.loadBalancerDnsName}`;
  }
}
