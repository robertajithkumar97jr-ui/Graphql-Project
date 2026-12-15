import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';

export interface FrontendStackProps extends cdk.StackProps {
  stage: string;
  isProd: boolean;
  /** Folder containing the built React app (frontend/dist). */
  distPath: string;
  graphqlEndpoint: string;
  userPoolId: string;
  userPoolClientId: string;
  domainName?: string;
  /** ACM certificate ARN - must live in us-east-1 for CloudFront. */
  certificateArn?: string;
}

/**
 * Cost-optimised static hosting: private S3 bucket + CloudFront (OAC), HTTPS only,
 * hashed assets cached for a year, index.html/config.json never cached.
 */
export class FrontendStack extends cdk.Stack {
  readonly distribution: cloudfront.Distribution;
  readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: FrontendStackProps) {
    super(scope, id, props);
    const region = this.region;

    this.bucket = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, // access ONLY through CloudFront (OAC)
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: props.isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: !props.isProd,
    });

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data:",
            `connect-src 'self' https://*.appsync-api.${region}.amazonaws.com wss://*.appsync-realtime-api.${region}.amazonaws.com https://cognito-idp.${region}.amazonaws.com https://cognito-identity.${region}.amazonaws.com`,
            "frame-ancestors 'none'",
            "base-uri 'self'",
          ].join('; '),
        },
        strictTransportSecurity: { override: true, accessControlMaxAge: cdk.Duration.days(730), includeSubdomains: true, preload: true },
        contentTypeOptions: { override: true },
        frameOptions: { override: true, frameOption: cloudfront.HeadersFrameOption.DENY },
        referrerPolicy: { override: true, referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN },
      },
    });

    const origin = origins.S3BucketOrigin.withOriginAccessControl(this.bucket);
    const common = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      responseHeadersPolicy: headers,
      compress: true,
    };

    this.distribution = new cloudfront.Distribution(this, 'Cdn', {
      defaultRootObject: 'index.html',
      defaultBehavior: { ...common, cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED },
      additionalBehaviors: {
        '/index.html': { ...common, cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED },
        '/config.json': { ...common, cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED },
      },
      // Single-page app: unknown paths fall back to index.html
      errorResponses: [403, 404].map((httpStatus) => ({
        httpStatus,
        responseHttpStatus: 200,
        responsePagePath: '/index.html',
        ttl: cdk.Duration.seconds(0),
      })),
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100, // cheapest edge set
      ...(props.domainName && props.certificateArn
        ? {
            domainNames: [props.domainName],
            certificate: acm.Certificate.fromCertificateArn(this, 'Cert', props.certificateArn),
          }
        : {}),
    });

    // 1) Fingerprinted assets: cache for a year (file names change when content changes).
    new s3deploy.BucketDeployment(this, 'DeployAssets', {
      destinationBucket: this.bucket,
      sources: [s3deploy.Source.asset(props.distPath)],
      exclude: ['index.html', 'config.json'],
      cacheControl: [s3deploy.CacheControl.fromString('public,max-age=31536000,immutable')],
      prune: false, // keep old hashed files so already-open tabs do not break mid-deploy
    });

    // 2) Entry point + runtime config: always revalidated, CloudFront cache invalidated.
    new s3deploy.BucketDeployment(this, 'DeployEntry', {
      destinationBucket: this.bucket,
      sources: [
        s3deploy.Source.asset(props.distPath),
        s3deploy.Source.jsonData('config.json', {
          region,
          graphqlEndpoint: props.graphqlEndpoint,
          userPoolId: props.userPoolId,
          userPoolClientId: props.userPoolClientId,
        }),
      ],
      exclude: ['*'],
      include: ['index.html', 'config.json'],
      cacheControl: [s3deploy.CacheControl.noCache()],
      prune: false,
      distribution: this.distribution,
      distributionPaths: ['/index.html', '/config.json'],
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: `https://${this.distribution.distributionDomainName}` });
    new cdk.CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });
    if (props.domainName) {
      new cdk.CfnOutput(this, 'DnsRecord', {
        value: `CNAME ${props.domainName} -> ${this.distribution.distributionDomainName}`,
      });
    }
  }
}
