import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as targets from 'aws-cdk-lib/aws-elasticloadbalancingv2-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as route53Targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { InterfaceVpcEndpointWithPrivateIp } from './constructs/interface-vpc-endpoint-with-private-ip';

/**
 * Properties for PrivateS3Hosting
 */
export interface PrivateS3HostingProps {
  /**
   * The domain name for the website
   *
   * If `enablePrivateDns` is enabled,
   * a private hosted zone will be created for the `domainName`
   * and an A record will be created from `domainName` to the ALB DNS name.
   *
   * If `subDomain` is provided, the record name will be `${subDomain}.${domainName}`.
   *
   * The domain name is not used as the S3 bucket name.
   * The ALB rewrites the Host header to the bucket's regional domain name,
   * so the bucket can have any name.
   */
  readonly domainName: string;

  /**
   * The sub domain for the website
   *
   * If `enablePrivateDns` is enabled,
   * an A record will be created from `${subDomain}.${domainName}` to the ALB DNS name.
   *
   * @default - no sub domain
   */
  readonly subDomain?: string;

  /**
   * The certificate for the website
   *
   * @default - use HTTP
   */
  readonly certificate?: acm.ICertificate;

  /**
   * Enable private DNS for the website
   *
   * By enabling this, a private hosted zone will be created for the domain name
   * and an alias record will be created for the ALB
   *
   * You can access to the alb by the `http(s)://<domainName>` from the VPC
   *
   * @default true
   */
  readonly enablePrivateDns?: boolean;

  /**
   * The properties for the S3 bucket
   *
   * Set `bucketName` here if you need a specific bucket name.
   * The bucket name no longer has to match the domain name.
   *
   * @default - use default properties with a generated bucket name
   */
  readonly bucketProps?: s3.BucketProps;

  /**
   * Whether the ALB is internet facing
   *
   * @default false
   */
  readonly internetFacing?: boolean;

  /**
   * The VPC for the website
   *
   * @default - create a new VPC with 2 AZs and 0 NAT gateways
   */
  readonly vpc?: ec2.IVpc;
}

/**
 * A construct to host a private S3 website
 */
export class PrivateS3Hosting extends Construct {

  /**
   * The S3 bucket for hosting the website
   */
  public readonly bucket: s3.Bucket;

  /**
   * The ALB to access the website
   */
  public readonly alb: elbv2.ApplicationLoadBalancer;

  /**
   * The ALB listener
   */
  public readonly listener: elbv2.ApplicationListener;

  /**
   * The target group that points to the S3 interface endpoint
   */
  public readonly targetGroup: elbv2.ApplicationTargetGroup;

  /**
   * The VPC
   */
  public readonly vpc: ec2.IVpc;

  /**
   * The hosted zone for the website
   */
  public readonly hostedZone?: route53.IHostedZone;

  constructor(scope: Construct, id: string, props: PrivateS3HostingProps) {
    super(scope, id);

    this.vpc = props.vpc ?? new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
    });
    this.vpc.addGatewayEndpoint('S3GatewayEndpoint', {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    const vpcEndpoint = new InterfaceVpcEndpointWithPrivateIp(this, 'S3InterfaceEndpoint', {
      service: ec2.InterfaceVpcEndpointAwsService.S3,
      vpc: this.vpc,
    });

    this.bucket = new s3.Bucket(this, 'Bucket', props.bucketProps);
    this.bucket.addToResourcePolicy(new iam.PolicyStatement({
      actions: ['s3:GetObject'],
      resources: [this.bucket.bucketArn, this.bucket.arnForObjects('*')],
      principals: [new iam.AnyPrincipal()],
      conditions: {
        StringEquals: {
          'aws:sourceVpce': vpcEndpoint.vpcEndpointId,
        },
      },
    }));

    this.alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc: this.vpc,
      internetFacing: props.internetFacing ?? false,
    });

    const isTls = !!props.certificate;
    this.listener = this.alb.addListener('Listener', {
      port: isTls ? 443 : 80,
      protocol: isTls ? elbv2.ApplicationProtocol.HTTPS : elbv2.ApplicationProtocol.HTTP,
      certificates: isTls ? [props.certificate!] : undefined,
      // Rule transforms can't be attached to the default action,
      // so every request is handled by the rule below.
      defaultAction: elbv2.ListenerAction.fixedResponse(404),
    });

    this.targetGroup = new elbv2.ApplicationTargetGroup(this, 'TargetGroup', {
      vpc: this.vpc,
      port: 443,
      protocol: elbv2.ApplicationProtocol.HTTPS,
      targetType: elbv2.TargetType.IP,
      targets: vpcEndpoint.vpcEndpointPrivateIps.map((ip) => new targets.IpTarget(ip)),
      healthCheck: {
        healthyHttpCodes: '307,405',
      },
    });

    const rule = new elbv2.ApplicationListenerRule(this, 'ForwardToS3Rule', {
      listener: this.listener,
      priority: 1,
      conditions: [elbv2.ListenerCondition.pathPatterns(['*'])],
      action: elbv2.ListenerAction.forward([this.targetGroup]),
    });
    // The L2 construct doesn't support rule transforms yet, so set them on the L1 resource.
    (rule.node.defaultChild as elbv2.CfnListenerRule).addPropertyOverride('Transforms', [
      {
        // Serve `index.html` for directory paths without changing the URL in the browser.
        // The regex sees the query string too, so keep it after `index.html`.
        Type: 'url-rewrite',
        UrlRewriteConfig: {
          Rewrites: [{ Regex: '^([^?]*)/(\\?.*)?$', Replace: '$1/index.html$2' }],
        },
      },
      {
        // Send the bucket's own host name to S3, so the bucket name can differ from the domain name.
        Type: 'host-header-rewrite',
        HostHeaderRewriteConfig: {
          Rewrites: [{ Regex: '^.*$', Replace: this.bucket.bucketRegionalDomainName }],
        },
      },
    ]);

    this.alb.connections.allowTo(vpcEndpoint, ec2.Port.tcp(443));

    if (props.enablePrivateDns ?? true) {
      this.hostedZone = new route53.PrivateHostedZone(this, 'HostedZone', {
        zoneName: props.domainName,
        vpc: this.vpc,
      });
      new route53.ARecord(this, 'AliasRecord', {
        zone: this.hostedZone,
        target: route53.RecordTarget.fromAlias(new route53Targets.LoadBalancerTarget(this.alb)),
        recordName: props.subDomain,
      });
    }
  }
}
