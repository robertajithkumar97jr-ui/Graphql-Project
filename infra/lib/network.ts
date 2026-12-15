import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';

export interface NetworkProps {
  natGateways: number;
}

/**
 * VPC with three tiers and the security groups that wire them together.
 *   public   - NAT gateways only (nothing else lives here)
 *   app      - Lambda + Fargate + internal ALB (egress via NAT)
 *   data     - RDS only, no route to the internet at all
 */
export class Network extends Construct {
  readonly vpc: ec2.Vpc;
  readonly lambdaSg: ec2.SecurityGroup;
  readonly albSg: ec2.SecurityGroup;
  readonly serviceSg: ec2.SecurityGroup;
  readonly dbSg: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: NetworkProps) {
    super(scope, id);

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: props.natGateways,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      // Free gateway endpoint: image layers / S3 traffic skips the NAT (saves data-processing cost).
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
    });

    this.lambdaSg = new ec2.SecurityGroup(this, 'LambdaSg', {
      vpc: this.vpc,
      description: 'Resolver Lambdas',
    });
    this.albSg = new ec2.SecurityGroup(this, 'AlbSg', {
      vpc: this.vpc,
      description: 'Internal ALB in front of the GraphQL server',
      allowAllOutbound: false,
    });
    this.serviceSg = new ec2.SecurityGroup(this, 'ServiceSg', {
      vpc: this.vpc,
      description: 'Fargate GraphQL server',
    });
    this.dbSg = new ec2.SecurityGroup(this, 'DbSg', {
      vpc: this.vpc,
      description: 'RDS PostgreSQL',
      allowAllOutbound: false,
    });

    // Lambda -> ALB -> Fargate
    this.albSg.addIngressRule(this.lambdaSg, ec2.Port.tcp(80), 'Resolver Lambda to internal ALB');
    this.albSg.addEgressRule(this.serviceSg, ec2.Port.tcp(3000), 'ALB to tasks');
    this.serviceSg.addIngressRule(this.albSg, ec2.Port.tcp(3000), 'ALB to tasks');

    // Only the Lambdas and the Fargate tasks may reach the database.
    this.dbSg.addIngressRule(this.lambdaSg, ec2.Port.tcp(5432), 'Lambda to PostgreSQL');
    this.dbSg.addIngressRule(this.serviceSg, ec2.Port.tcp(5432), 'Fargate to PostgreSQL');
  }
}
