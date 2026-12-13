import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PrivateS3Hosting } from '../src';

const synth = (props: Partial<ConstructorParameters<typeof PrivateS3Hosting>[2]> = {}) => {
  const app = new App();
  const stack = new Stack(app, 'TestStack', { env: { account: '123456789012', region: 'ap-northeast-1' } });
  new PrivateS3Hosting(stack, 'PrivateS3Hosting', {
    domainName: 'example.com',
    ...props,
  });
  return Template.fromStack(stack);
};

test('bucket name is not derived from the domain name', () => {
  const template = synth();
  template.hasResourceProperties('AWS::S3::Bucket', {
    BucketName: Match.absent(),
  });
});

test('bucket name can be set through bucketProps', () => {
  const template = synth({ bucketProps: { bucketName: 'my-site-bucket' } });
  template.hasResourceProperties('AWS::S3::Bucket', {
    BucketName: 'my-site-bucket',
  });
});

test('listener rule rewrites the path and the host header', () => {
  const template = synth();
  template.resourceCountIs('AWS::ElasticLoadBalancingV2::ListenerRule', 1);
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
    Priority: 1,
    Conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['*'] } }],
    Actions: [Match.objectLike({ Type: 'forward' })],
    Transforms: [
      {
        Type: 'url-rewrite',
        UrlRewriteConfig: { Rewrites: [{ Regex: '^([^?]*)/(\\?.*)?$', Replace: '$1/index.html$2' }] },
      },
      {
        Type: 'host-header-rewrite',
        HostHeaderRewriteConfig: {
          Rewrites: [{
            Regex: '^.*$',
            Replace: { 'Fn::GetAtt': [Match.stringLikeRegexp('PrivateS3HostingBucket'), 'RegionalDomainName'] },
          }],
        },
      },
    ],
  });
});

test('listener default action returns 404 and no redirect rule remains', () => {
  const template = synth();
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
    Port: 80,
    DefaultActions: [{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '404' } }],
  });
  const rules = template.findResources('AWS::ElasticLoadBalancingV2::ListenerRule');
  for (const rule of Object.values(rules)) {
    expect(JSON.stringify(rule)).not.toContain('redirect');
  }
});

test('target group forwards to the S3 interface endpoint over HTTPS', () => {
  const template = synth();
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
    Port: 443,
    Protocol: 'HTTPS',
    TargetType: 'ip',
    Matcher: { HttpCode: '307,405' },
  });
});

test('private hosted zone and record are created for the sub domain', () => {
  const template = synth({ subDomain: 'sub' });
  template.hasResourceProperties('AWS::Route53::HostedZone', { Name: 'example.com.' });
  template.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'sub.example.com.', Type: 'A' });
});

test('no hosted zone when private DNS is disabled', () => {
  const template = synth({ enablePrivateDns: false });
  template.resourceCountIs('AWS::Route53::HostedZone', 0);
});
