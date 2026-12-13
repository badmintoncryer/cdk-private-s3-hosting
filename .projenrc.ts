import { awscdk, github, javascript } from 'projen';
const project = new awscdk.AwsCdkConstructLibrary({
  author: 'Kazuho CryerShinozuka',
  authorAddress: 'malaysia.cryer@gmail.com',
  cdkVersion: '2.198.0',
  defaultReleaseBranch: 'main',
  packageManager: javascript.NodePackageManager.YARN_CLASSIC,
  githubOptions: {
    pullRequestLintOptions: {
      trigger: github.PullRequestLintTrigger.PULL_REQUEST,
    },
  },
  jsiiVersion: '~6.0.0',
  name: 'cdk-private-s3-hosting',
  projenrcTs: true,
  repositoryUrl: 'https://github.com/badmintoncryer/cdk-private-s3-hosting.git',
  keywords: ['aws', 'cdk', 'ec2', 'nodejs', 'aws-cdk', 'vscode'],
  gitignore: ['*.js', '*.d.ts', '!test/.*.snapshot/**/*', '.tmp'],
  deps: [],
  description: 'CDK Construct for a private frontend hosting S3 bucket',
  devDeps: [
    '@aws-cdk/integ-runner@2.198.0',
    '@aws-cdk/integ-tests-alpha@2.198.0-alpha.0',
  ],
  releaseToNpm: true,
  packageName: 'cdk-private-s3-hosting',
  npmTrustedPublishing: true,
  workflowNodeVersion: '26',
  publishToPypi: {
    distName: 'cdk-private-s3-hosting',
    module: 'cdk_private_s3_hosting',
    trustedPublishing: true,
  },
});

project.projectBuild.testTask.exec(
  'yarn tsc -p test/tsconfig.json --noEmit false --outDir . && yarn integ-runner',
);
project.synth();