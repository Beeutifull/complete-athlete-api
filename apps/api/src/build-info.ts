export interface BuildInfo {
  name: string;
  version: string;
  gitSha: string;
}

/** Build metadata exposed on /health (COM-28). GIT_SHA is injected at image build time. */
export function buildInfo(env: NodeJS.ProcessEnv = process.env): BuildInfo {
  return {
    name: 'complete-athlete-api',
    version: env.APP_VERSION ?? '0.1.0',
    gitSha: env.GIT_SHA ?? 'dev',
  };
}
