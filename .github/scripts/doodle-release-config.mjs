import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A fresh fork checkout may lack the tag even though it has the source commit.
const upstream = {
  version: "1.0.17",
  commit: "f8ef7bd673d0dc902bbd7284badffbcce2d8ff94",
};
execFileSync("git", ["merge-base", "--is-ancestor", upstream.commit, "HEAD"]);

const stableTags = execFileSync(
  "git",
  ["tag", "--merged", "HEAD", "-l", "desktop-v*"],
  { encoding: "utf8" },
)
  .split(/\r?\n/)
  .filter((tag) => /^desktop-v\d+\.\d+\.\d+$/.test(tag))
  .map((tag) => tag.slice("desktop-v".length));
const base = [upstream.version, ...stableTags]
  .sort((left, right) => {
    const a = left.split(".").map(Number);
    const b = right.split(".").map(Number);
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  })
  .at(-1);
const version = `${base}-doodle.${process.env.GITHUB_RUN_NUMBER}`;
const config = {
  version,
  bundle: { createUpdaterArtifacts: false },
  plugins: {
    updater: {
      pubkey: process.env.BUZZ_UPDATER_PUBLIC_KEY,
      endpoints: [process.env.BUZZ_UPDATER_ENDPOINT],
    },
  },
};
writeFileSync(
  join(process.env.RUNNER_TEMP, "doodle-release.json"),
  JSON.stringify(config),
);
appendFileSync(process.env.GITHUB_ENV, `VERSION=${version}\n`);
appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
console.log(`Built version: ${version}`);
