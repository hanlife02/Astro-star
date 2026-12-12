const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { parseEnv } = require("node:util");

const envFile = resolve(__dirname, ".env");
let env = {};
try {
  env = parseEnv(readFileSync(envFile, "utf8"));
} catch (error) {
  if (error?.code !== "ENOENT") {
    throw error;
  }
}

module.exports = {
  apps: [
    {
      name: process.env.PM2_APP_NAME || "Blog",
      script: "server-start.mjs",
      cwd: __dirname,
      interpreter: process.env.ASTRO_STAR_NODE || process.execPath,
      env: {
        ...env,
        PORT: process.env.PORT || env.PORT || 4321,
      },
    },
  ],
};
