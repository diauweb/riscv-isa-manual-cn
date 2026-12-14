import { join } from "node:path";
import { defineCommand, renderUsage, runMain, type ArgsDef, type CommandDef } from "citty";
import {
  formatConfigForDisplay,
  parseOptionalPositiveInt,
  parseOptionalPositiveNumber,
  resolveAppConfig,
  type AppConfig,
} from "./config.ts";
import { runDev } from "./dev/serve.ts";
import { runSetup } from "./dev/setup.ts";
import { emitJson, logger, parseVerbosity, setVerbosity, type VerbosityLevel } from "./log.ts";
import {
  emitOutput,
  runBuild,
  runBuildSiteStep,
  runCheck,
  runDeployJob,
  runSyncJob,
  runSyncStep,
  runValidateStep,
  runWorkspace,
  viewerEnv,
  childEnv,
} from "./jobs/index.ts";
import { publishData, workspaceStatus } from "./workspace/index.ts";

const commonArgs = {
  "env-file": { type: "string", description: "Path to explicit .env file" },
  upstream: { type: "string", description: "Upstream git URL, local path, or fixture" },
  data: { type: "string", description: "Data repository directory" },
  out: { type: "string", description: "Output directory for built site data" },
  "max-minutes": { type: "string", description: "Soft time budget in minutes for sync" },
  "max-batches": { type: "string", description: "Maximum number of sync batches" },
  "baseline-date": { type: "string", description: "Initial baseline date (YYYY-MM-DD)" },
  provider: { type: "string", description: "AI provider (openai | deepseek | google | anthropic | mock)" },
  model: { type: "string", description: "AI model ID override" },
  "base-url": { type: "string", description: "AI provider base URL override" },
  "reasoning-effort": { type: "string", description: "Reasoning effort level" },
  "llm-concurrency": { type: "string", description: "Concurrent translation groups across and within chapters" },
  "max-input-tokens": { type: "string", description: "Soft input token budget per request" },
  "max-output-tokens": { type: "string", description: "Soft output token budget per pass" },
  "data-repo-url": { type: "string", description: "Public data repository URL" },
  "upstream-repo-url": { type: "string", description: "Public upstream repository URL" },
  jobs: { type: "string", alias: "j", description: "Parallel worker count" },
  "fail-fast": {
    type: "boolean",
    description: "Abort on first LLM error",
    negativeDescription: "Continue after LLM errors",
  },
  commit: {
    type: "boolean",
    description: "Commit checkpoint changes to the data repository",
    negativeDescription: "Do not commit sync changes",
  },
  verbose: {
    type: "string",
    description: "Debug verbosity (1: steps, 2: docs/batches, 3: blocks)",
  },
} as const satisfies ArgsDef;

type CommonArgs = Record<string, unknown>;

function normalizeAndExtractFlags(rawArgs: string[]): {
  args: string[];
  cliVerbosity?: VerbosityLevel;
} {
  const out: string[] = [];
  let hasFailFast = false;
  let hasNoFailFast = false;
  let cliVerbosity: VerbosityLevel | undefined;
  let afterDoubleDash = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "--") {
      afterDoubleDash = true;
      out.push(arg);
      continue;
    }
    if (afterDoubleDash) {
      out.push(arg);
      continue;
    }
    if (arg === "--fail-fast") {
      hasFailFast = true;
      out.push(arg);
      continue;
    }
    if (arg === "--no-fail-fast") {
      hasNoFailFast = true;
      out.push(arg);
      continue;
    }
    if (arg === "-v") {
      cliVerbosity = 1;
      out.push("--verbose=1");
      continue;
    }
    if (arg === "-vv") {
      cliVerbosity = 2;
      out.push("--verbose=2");
      continue;
    }
    if (arg === "-vvv") {
      cliVerbosity = 3;
      out.push("--verbose=3");
      continue;
    }
    if (arg === "--verbose") {
      const next = rawArgs[i + 1];
      if (next !== undefined && /^[0-3]$/.test(next)) {
        cliVerbosity = parseVerbosity(next);
        out.push(`--verbose=${next}`);
        i++;
      } else {
        cliVerbosity = 1;
        out.push("--verbose=1");
      }
      continue;
    }
    if (arg.startsWith("--verbose=")) {
      cliVerbosity = parseVerbosity(arg.slice("--verbose=".length));
      out.push(arg);
      continue;
    }
    out.push(arg);
  }

  if (hasFailFast && hasNoFailFast) {
    throw new Error("Cannot combine --fail-fast and --no-fail-fast");
  }

  return { args: out, cliVerbosity };
}

function assertKnownFlags(rawArgs: string[], allowedArgs: ArgsDef): void {
  const longFlags = new Set<string>(["help", ...Object.keys(allowedArgs)]);
  const shortFlags = new Set<string>(["h"]);
  for (const [name, def] of Object.entries(allowedArgs)) {
    if (def.type === "boolean") {
      longFlags.add(`no-${name}`);
    }
    const alias = "alias" in def ? def.alias : undefined;
    const aliases = Array.isArray(alias) ? alias : alias ? [alias] : [];
    for (const a of aliases) {
      if (a.length === 1) shortFlags.add(a);
      else longFlags.add(a);
    }
  }

  for (const token of rawArgs) {
    if (token === "--") break;
    if (token.startsWith("--")) {
      const name = token.slice(2).split("=")[0];
      if (!longFlags.has(name)) {
        throw new Error(`Unknown option: --${name}`);
      }
    } else if (token.startsWith("-") && token.length > 1) {
      for (const ch of token.slice(1)) {
        if (!shortFlags.has(ch)) {
          throw new Error(`Unknown option: -${ch}`);
        }
      }
    }
  }
}

function resolveRuntimeConfig(args: CommonArgs, rawArgs: string[], allowedArgs: ArgsDef): AppConfig {
  assertKnownFlags(rawArgs, allowedArgs);
  const str = (key: string): string | undefined => {
    const val = args[key];
    return typeof val === "string" ? val : undefined;
  };
  const cfg = resolveAppConfig({
    envFile: str("env-file"),
    upstream: str("upstream"),
    data: str("data"),
    out: str("out"),
    dataRepoUrl: str("data-repo-url"),
    upstreamRepoUrl: str("upstream-repo-url"),
    baselineDate: str("baseline-date"),
    maxMinutes: parseOptionalPositiveNumber(str("max-minutes"), "--max-minutes"),
    maxBatches: parseOptionalPositiveInt(str("max-batches"), "--max-batches"),
    provider: str("provider"),
    model: str("model"),
    baseUrl: str("base-url"),
    reasoningEffort: str("reasoning-effort"),
    llmConcurrency: parseOptionalPositiveInt(str("llm-concurrency"), "--llm-concurrency"),
    maxInputTokens: parseOptionalPositiveInt(str("max-input-tokens"), "--max-input-tokens"),
    maxOutputTokens: parseOptionalPositiveInt(str("max-output-tokens"), "--max-output-tokens"),
    commitChanges: args.commit === false ? false : undefined,
    failFast: typeof args["fail-fast"] === "boolean" ? args["fail-fast"] : undefined,
    jobs: parseOptionalPositiveInt(str("jobs"), "--jobs"),
  });

  const verboseRaw = str("verbose");
  if (verboseRaw !== undefined) {
    setVerbosity(parseVerbosity(verboseRaw));
  } else {
    setVerbosity(parseVerbosity(process.env.VERBOSE));
  }
  return cfg;
}

const configCmd = defineCommand({
  meta: { name: "config", description: "Resolved settings, origins, and workspace status" },
  args: commonArgs,
  run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    emitJson({ ...formatConfigForDisplay(cfg), workspace: workspaceStatus(cfg) }, true);
  },
});

const setupArgs = {
  ...commonArgs,
  hooks: { type: "boolean", default: false, description: "Install repository git hooks" },
} as const satisfies ArgsDef;

const setupCmd = defineCommand({
  meta: { name: "setup", description: "One-time setup: .env.local, optional git hooks, workspace" },
  args: setupArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, setupArgs);
    await runSetup(cfg, { hooks: Boolean(args.hooks) });
  },
});

const workspaceArgs = {
  ...commonArgs,
  fresh: { type: "boolean", default: false, description: "Reset local data repository" },
  yes: { type: "boolean", alias: "y", default: false, description: "Confirm destructive/remote action" },
} as const satisfies ArgsDef;

const workspaceCmd = defineCommand({
  meta: { name: "workspace", description: "Ensure .work/ upstream and data repository" },
  args: workspaceArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, workspaceArgs);
    const { upstream } = await runWorkspace(cfg, {
      fresh: Boolean(args.fresh),
      yes: Boolean(args.yes),
    });
    emitJson({ upstream, dataDir: cfg.dataDir, ...workspaceStatus(cfg) }, true);
  },
});

const syncCmd = defineCommand({
  meta: { name: "sync", description: "Sync upstream commits and translate (budgeted)" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    const { upstream } = await runWorkspace(cfg);
    const result = await runSyncStep(cfg, upstream);
    emitOutput("has_remaining", result.hasRemaining ? "true" : "false");
    emitJson(result);
  },
});

const validateDataCmd = defineCommand({
  meta: { name: "validate-data", description: "Validate the data repository" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    const result = await runValidateStep(cfg);
    emitJson(result, true);
    if (!result.ok) process.exit(1);
  },
});

const buildSiteCmd = defineCommand({
  meta: { name: "build-site", description: "Build viewer JSON into SITE_OUT_DIR" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    await runWorkspace(cfg, { requireLocal: true });
    const result = await runBuildSiteStep(cfg);
    emitJson(result);
  },
});

const buildCmd = defineCommand({
  meta: { name: "build", description: "Build the Pages artifact into DIST_DIR" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    await runWorkspace(cfg, { requireLocal: true });
    const result = await runBuild(cfg);
    emitJson(result);
  },
});

const previewCmd = defineCommand({
  meta: { name: "preview", description: "Serve DIST_DIR like GitHub Pages" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    const proc = Bun.spawn(["bun", "run", "preview", "--outDir", cfg.distDir], {
      cwd: join(cfg.repoRoot, "packages", "viewer"),
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: childEnv(viewerEnv(cfg)),
    });
    process.exit(await proc.exited);
  },
});

const devCmd = defineCommand({
  meta: { name: "dev", description: "Vite dev server with live reload on data changes" },
  args: commonArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
    process.exit(await runDev(cfg));
  },
});

const publishArgs = {
  ...commonArgs,
  yes: { type: "boolean", alias: "y", default: false, description: "Push committed work to remote" },
} as const satisfies ArgsDef;

const publishDataCmd = defineCommand({
  meta: { name: "publish:data", description: "Push committed data-repo work" },
  args: publishArgs,
  run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, publishArgs);
    const result = publishData(cfg, { yes: Boolean(args.yes) });
    emitJson({ pushed: result.pushed, reason: result.reason, commits: result.pending.length });
  },
});

const checkArgs = {
  ...commonArgs,
  "skip-typecheck": { type: "boolean", default: false, description: "Skip TypeScript typecheck" },
  "skip-test": { type: "boolean", default: false, description: "Skip unit/integration tests" },
  "skip-e2e": { type: "boolean", default: false, description: "Skip end-to-end rehearsal" },
} as const satisfies ArgsDef;

const checkCmd = defineCommand({
  meta: { name: "check", description: "Typecheck, tests, and E2E rehearsal" },
  args: checkArgs,
  async run({ args, rawArgs }) {
    const cfg = resolveRuntimeConfig(args, rawArgs, checkArgs);
    await runCheck(cfg, {
      typecheck: !args["skip-typecheck"],
      test: !args["skip-test"],
      e2e: !args["skip-e2e"],
    });
  },
});

const jobCmd = defineCommand({
  meta: { name: "job", description: "CI/CD workflow jobs" },
  subCommands: {
    ci: checkCmd,
    sync: defineCommand({
      meta: { name: "sync", description: "workspace → sync → validate → publish:data" },
      args: publishArgs,
      async run({ args, rawArgs }) {
        const cfg = resolveRuntimeConfig(args, rawArgs, publishArgs);
        const result = await runSyncJob(cfg, { yes: Boolean(args.yes) });
        emitJson({ sync: result.sync, published: result.publish?.pushed ?? false });
      },
    }),
    deploy: defineCommand({
      meta: { name: "deploy", description: "workspace → validate → build" },
      args: commonArgs,
      async run({ args, rawArgs }) {
        const cfg = resolveRuntimeConfig(args, rawArgs, commonArgs);
        const result = await runDeployJob(cfg);
        emitJson({ distDir: cfg.distDir, ...result });
      },
    }),
  },
});

const mainCmd = defineCommand({
  meta: {
    name: "riscv-isa-manual-cn",
    description: "RISC-V ISA Manual translation pipeline & viewer CLI",
  },
  subCommands: {
    setup: setupCmd,
    config: configCmd,
    workspace: workspaceCmd,
    sync: syncCmd,
    "validate-data": validateDataCmd,
    "build-site": buildSiteCmd,
    build: buildCmd,
    preview: previewCmd,
    dev: devCmd,
    "publish:data": publishDataCmd,
    check: checkCmd,
    job: jobCmd,
  },
});

async function writeUsageToStderr<T extends ArgsDef>(
  cmd: CommandDef<T>,
  parent?: CommandDef<T>,
): Promise<void> {
  process.stderr.write(`${await renderUsage(cmd, parent)}\n`);
}

const { args: normalizedArgs, cliVerbosity } = normalizeAndExtractFlags(process.argv.slice(2));
if (cliVerbosity !== undefined) {
  setVerbosity(cliVerbosity);
}

runMain(mainCmd, {
  rawArgs: normalizedArgs,
  showUsage: writeUsageToStderr,
});
