import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import type { BackendStack } from './backend-stack';

export interface MonitoringStackProps extends cdk.StackProps {
  stage: string;
  alertEmail?: string;
  backend: BackendStack;
}

export class MonitoringStack extends cdk.Stack {
  readonly topic: sns.Topic;

  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    const b = props.backend;

    this.topic = new sns.Topic(this, 'Alerts', { displayName: `tasks-${props.stage} alerts` });
    if (props.alertEmail) this.topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
    const action = new cwActions.SnsAction(this.topic);

    const alarm = (
      name: string,
      metric: cloudwatch.IMetric,
      threshold: number,
      op: cloudwatch.ComparisonOperator,
      description: string,
      evaluationPeriods = 2,
    ) => {
      const a = new cloudwatch.Alarm(this, name, {
        alarmName: `tasks-${props.stage}-${name}`,
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods,
        comparisonOperator: op,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(action);
      a.addOkAction(action);
      return a;
    };
    const GT = cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD;
    const LT = cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD;
    const min5 = cdk.Duration.minutes(5);

    // ---------------- Lambda: errors, latency, throttles, invocations ----------------
    const lambdaWidgets: cloudwatch.IWidget[] = [];
    for (const { name, fn, timeout } of b.apiConstruct.functions) {
      alarm(`${name}-errors`, fn.metricErrors({ period: min5, statistic: 'Sum' }), 3, GT, `${name}: 3+ errors in 5 min`);
      alarm(
        `${name}-p95-latency`,
        fn.metricDuration({ period: min5, statistic: 'p95' }),
        timeout.toMilliseconds() * 0.8,
        GT,
        `${name}: p95 duration above 80% of timeout`,
      );
      alarm(`${name}-throttles`, fn.metricThrottles({ period: min5, statistic: 'Sum' }), 1, GT, `${name}: throttled`, 1);
      lambdaWidgets.push(
        new cloudwatch.GraphWidget({
          title: `${name}`,
          width: 8,
          left: [fn.metricInvocations({ statistic: 'Sum' }), fn.metricErrors({ statistic: 'Sum' })],
          right: [fn.metricDuration({ statistic: 'p95' })],
        }),
      );
    }

    // ---------------- AppSync ----------------
    const appsync = (metricName: string, statistic: string) =>
      new cloudwatch.Metric({
        namespace: 'AWS/AppSync',
        metricName,
        statistic,
        period: min5,
        dimensionsMap: { GraphQLAPIId: b.api.apiId },
      });
    alarm('appsync-5xx', appsync('5XXError', 'Sum'), 5, GT, 'AppSync: 5+ server errors in 5 min');
    alarm('appsync-p95-latency', appsync('Latency', 'p95'), 3000, GT, 'AppSync: p95 latency above 3s');

    // ---------------- ECS Fargate + internal ALB ----------------
    const svc = b.server.service;
    alarm('ecs-cpu', svc.metricCpuUtilization({ period: min5 }), 85, GT, 'Fargate CPU above 85% (autoscaling at max?)', 3);
    alarm('ecs-memory', svc.metricMemoryUtilization({ period: min5 }), 85, GT, 'Fargate memory above 85%', 3);
    alarm(
      'alb-target-5xx',
      b.server.alb.metrics.httpCodeTarget(
        elbv2.HttpCodeTarget.TARGET_5XX_COUNT,
        { period: min5, statistic: 'Sum' },
      ),
      5,
      GT,
      'GraphQL server returning 5xx',
    );
    alarm(
      'alb-unhealthy-hosts',
      b.server.targetGroup.metrics.unhealthyHostCount({ period: cdk.Duration.minutes(1) }),
      1,
      GT,
      'GraphQL server has unhealthy tasks',
    );

    // ---------------- RDS ----------------
    const db = b.database.instance;
    alarm('rds-cpu', db.metricCPUUtilization({ period: min5 }), 80, GT, 'RDS CPU above 80%', 3);
    alarm('rds-connections', db.metricDatabaseConnections({ period: min5 }), 80, GT, 'RDS connections near max_connections');
    alarm('rds-free-storage', db.metricFreeStorageSpace({ period: min5 }), 2 * 1024 ** 3, LT, 'RDS free storage below 2 GiB', 1);
    alarm('rds-freeable-memory', db.metricFreeableMemory({ period: min5 }), 100 * 1024 ** 2, LT, 'RDS freeable memory below 100 MiB', 3);

    // ---------------- Dashboard ----------------
    const dash = new cloudwatch.Dashboard(this, 'Dashboard', { dashboardName: `tasks-${props.stage}` });
    dash.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'AppSync requests / 5xx / p95 latency',
        width: 12,
        left: [appsync('5XXError', 'Sum'), appsync('4XXError', 'Sum')],
        right: [appsync('Latency', 'p95')],
      }),
      new cloudwatch.GraphWidget({
        title: 'Fargate CPU / memory',
        width: 12,
        left: [svc.metricCpuUtilization(), svc.metricMemoryUtilization()],
      }),
    );
    dash.addWidgets(...lambdaWidgets);
    dash.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'RDS CPU / connections',
        width: 12,
        left: [db.metricCPUUtilization()],
        right: [db.metricDatabaseConnections()],
      }),
      new cloudwatch.GraphWidget({
        title: 'RDS free storage / freeable memory',
        width: 12,
        left: [db.metricFreeStorageSpace()],
        right: [db.metricFreeableMemory()],
      }),
    );

    new cdk.CfnOutput(this, 'AlertTopicArn', { value: this.topic.topicArn });
  }
}
