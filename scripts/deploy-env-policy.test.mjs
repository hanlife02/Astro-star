import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import YAML from "yaml";

const workflowUrl = new URL("../.github/workflows/deploy.yml", import.meta.url);
const ecosystemUrl = new URL("../ecosystem.config.cjs", import.meta.url);

const [workflowSource, ecosystemSource] = await Promise.all([
  readFile(workflowUrl, "utf8"),
  readFile(ecosystemUrl, "utf8"),
]);

const workflow = YAML.parse(workflowSource);
const deploySteps = workflow?.jobs?.deploy?.steps ?? [];

function getStep(name) {
  const step = deploySteps.find((entry) => entry?.name === name);
  assert.ok(step, `expected workflow step "${name}" to exist`);
  return step;
}

function getRawStepSource(name) {
  const marker = `      - name: ${name}\n`;
  const start = workflowSource.indexOf(marker);
  assert.notEqual(start, -1, `expected the ${name} step to exist`);

  const nextStep = workflowSource.indexOf(
    "\n      - name:",
    start + marker.length,
  );
  return workflowSource.slice(start, nextStep === -1 ? undefined : nextStep);
}

async function evaluateEcosystemConfig({ dotenvContent, processEnv = {} }) {
  const tempDir = await mkdtemp(join(tmpdir(), "astro-star-ecosystem-test-"));
  try {
    const tempEcosystemPath = join(tempDir, "ecosystem.config.cjs");
    await copyFile(ecosystemUrl, tempEcosystemPath);
    if (dotenvContent !== undefined) {
      await writeFile(join(tempDir, ".env"), dotenvContent, "utf8");
    }

    const childEnv = { ...process.env };
    delete childEnv.PORT;
    delete childEnv.PM2_APP_NAME;
    delete childEnv.ASTRO_STAR_NODE;
    for (const [key, value] of Object.entries(processEnv)) {
      if (value === undefined) {
        delete childEnv[key];
      } else {
        childEnv[key] = value;
      }
    }

    const stdout = execFileSync(
      process.execPath,
      [
        "-e",
        "const cfg = require(process.argv[1]); process.stdout.write(JSON.stringify(cfg));",
        tempEcosystemPath,
      ],
      { env: childEnv, encoding: "utf8" },
    );

    return JSON.parse(stdout);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test("Deploy runtime env vars passes secrets via step env and writes .env atomically with 0600 umask", () => {
  const step = getStep("Deploy runtime env vars");
  const rawStep = getRawStepSource("Deploy runtime env vars");

  assert.ok(step.env, "Deploy runtime env vars must declare a step env map");
  for (const key of [
    "SSH_HOST",
    "WALINE_SERVER_URL",
    "PUBLIC_WALINE_SERVER_URL",
    "GH_TOKEN",
    "CODETIME_TOKEN",
    "MOMENT_ADMIN_SECRET",
    "MOMENT_DATA_DIR",
  ]) {
    assert.equal(typeof step.env[key], "string", `expected ${key} in step.env`);
  }

  // Extract only the raw `run:` block to verify zero ${{ secrets.* }} interpolation in shell commands
  const runIndex = rawStep.indexOf("        run: |");
  assert.notEqual(
    runIndex,
    -1,
    "expected run block in Deploy runtime env vars",
  );
  const rawRun = rawStep.slice(runIndex);

  assert.doesNotMatch(
    rawRun,
    /\$\{\{\s*secrets\./,
    "Deploy runtime env vars run script must not interpolate ${{ secrets.* }} directly into shell",
  );
  assert.doesNotMatch(
    rawRun,
    /\becho\s+"[^"]*\$\{\{/,
    "Deploy runtime env vars must not echo GitHub expressions inside double-quoted shell strings",
  );
  assert.match(
    step.run,
    /\bumask 077\b/,
    "must enforce umask 077 for 0600 .env permissions",
  );
  assert.match(
    step.run,
    /tmp=\\\$\(mktemp \.env\.XXXXXX\)/,
    "must write into a temporary file in DEPLOY_PATH first",
  );
  assert.match(
    step.run,
    /trap 'rm -f -- \\"\\\$tmp\\"' EXIT/,
    "must clean up temporary .env file on exit",
  );
  assert.match(
    step.run,
    /mv -f -- \\"\\\$tmp\\" \.env\b/,
    "must atomically replace .env via mv -f",
  );
  assert.doesNotMatch(
    step.run,
    /cat\s*>\s*[^\n]*\/\.env\b/,
    "must not stream directly into .env without atomic temp file",
  );
});

test("Deploy runtime env vars step writes 0600 .env atomically and round-trips special characters through ecosystem.config.cjs", async () => {
  const step = getStep("Deploy runtime env vars");

  const tempRoot = await mkdtemp(join(tmpdir(), "astro-star-deploy-env-test-"));
  const binDir = join(tempRoot, "bin");
  const deployDir = join(tempRoot, "remote-deploy");
  try {
    await mkdir(binDir, { recursive: true });
    await mkdir(deployDir, { recursive: true });
    const fakeSshPath = join(binDir, "ssh");
    // Fake ssh executes the final remote command argument via /bin/sh
    await writeFile(
      fakeSshPath,
      '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n',
      "utf8",
    );
    await chmod(fakeSshPath, 0o755);

    const sampleEnv = {
      WALINE_SERVER_URL: "https://waline.example.com/path?a=1&b=2#anchor",
      PUBLIC_WALINE_SERVER_URL: "https://waline.example.com/public spaces",
      GH_TOKEN: 'ghp_test$expansion$(whoami)`tick`"double"\\slash',
      CODETIME_TOKEN: "ct_token'with'single\"and\"double#hash\nline2",
    };

    execFileSync("bash", ["-eo", "pipefail", "-c", step.run], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        SSH_PORT: "22",
        SSH_USER: "ubuntu",
        SSH_HOST: "example.invalid",
        DEPLOY_PATH: deployDir,
        ...sampleEnv,
      },
      encoding: "utf8",
    });

    const entries = await readdir(deployDir);
    assert.deepEqual(
      entries,
      [".env"],
      "temporary .env.XXXXXX file must be atomically renamed without leftovers",
    );

    const envStats = await stat(join(deployDir, ".env"));
    assert.equal(
      envStats.mode & 0o777,
      0o600,
      "deployed .env must have strict 0600 permissions",
    );

    const serializedDotenv = await readFile(join(deployDir, ".env"), "utf8");
    const loaded = await evaluateEcosystemConfig({
      dotenvContent: serializedDotenv,
      processEnv: { PORT: "4321" },
    });
    const appEnv = loaded.apps[0].env;

    assert.equal(appEnv.WALINE_SERVER_URL, sampleEnv.WALINE_SERVER_URL);
    assert.equal(
      appEnv.PUBLIC_WALINE_SERVER_URL,
      sampleEnv.PUBLIC_WALINE_SERVER_URL,
    );
    assert.equal(appEnv.GH_TOKEN, sampleEnv.GH_TOKEN);
    assert.equal(appEnv.CODETIME_TOKEN, sampleEnv.CODETIME_TOKEN);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("Install & restart on server strips leading v/whitespace from .nvmrc and uses pm2 startOrReload --update-env", async () => {
  const step = getStep("Install & restart on server");

  assert.match(
    step.run,
    /tr -d '\[:space:\]' < \.nvmrc \| sed 's\/\^v\/\/'/,
    "must strip whitespace and optional leading v from .nvmrc",
  );
  assert.doesNotMatch(
    step.run,
    /pm2_bin\\" delete\b|\bpm2 delete\b/,
    "must not perform destructive pm2 delete during deploy",
  );
  assert.match(
    step.run,
    /\\"\\\$pm2_bin\\" startOrReload ecosystem\.config\.cjs --update-env/,
    "must reload PM2 seamlessly via startOrReload --update-env",
  );

  const tempDir = await mkdtemp(join(tmpdir(), "astro-star-nvmrc-test-"));
  try {
    for (const rawNvmrc of ["22.23.4\n", "v22.23.4\n", "  v22.23.4 \r\n"]) {
      await writeFile(join(tempDir, ".nvmrc"), rawNvmrc, "utf8");
      const normalized = execFileSync(
        "sh",
        [
          "-c",
          `expected_node="v$(tr -d '[:space:]' < .nvmrc | sed 's/^v//')"; printf '%s' "$expected_node"`,
        ],
        { cwd: tempDir, encoding: "utf8" },
      );
      assert.equal(normalized, "v22.23.4");
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("ecosystem.config.cjs uses node:util parseEnv and prioritizes process.env.PORT over .env PORT", async () => {
  assert.match(
    ecosystemSource,
    /\bparseEnv\b[\s\S]*require\("node:util"\)/,
    "ecosystem.config.cjs must import parseEnv from node:util",
  );

  const dotenvContent = [
    "# Runtime configuration comment",
    "PORT=3000",
    'WALINE_SERVER_URL="https://waline.example.com # keep inside quotes"',
    "export GH_TOKEN='ghp_exported_token_123'",
    'MULTILINE_NOTE="first\\nsecond"',
    "",
  ].join("\n");

  const withExplicitPort = await evaluateEcosystemConfig({
    dotenvContent,
    processEnv: { PORT: "4567", PM2_APP_NAME: "Astro-star" },
  });
  assert.equal(withExplicitPort.apps[0].name, "Astro-star");
  assert.equal(
    String(withExplicitPort.apps[0].env.PORT),
    "4567",
    "explicit process.env.PORT must take precedence over .env PORT",
  );
  assert.equal(
    withExplicitPort.apps[0].env.WALINE_SERVER_URL,
    "https://waline.example.com # keep inside quotes",
  );
  assert.equal(withExplicitPort.apps[0].env.GH_TOKEN, "ghp_exported_token_123");
  assert.equal(withExplicitPort.apps[0].env.MULTILINE_NOTE, "first\nsecond");

  const withDotenvPort = await evaluateEcosystemConfig({
    dotenvContent,
    processEnv: { PORT: undefined },
  });
  assert.equal(
    String(withDotenvPort.apps[0].env.PORT),
    "3000",
    ".env PORT should be used when process.env.PORT is unset",
  );

  const withoutDotenv = await evaluateEcosystemConfig({
    dotenvContent: undefined,
    processEnv: { PORT: undefined },
  });
  assert.equal(
    withoutDotenv.apps[0].env.PORT,
    4321,
    "default PORT should fall back to 4321 when neither process.env.PORT nor .env exists",
  );
});
