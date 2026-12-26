/**
 * Git repositories a session clones into `/workspace` once when its computer starts.
 * Uses a blobless clone with the agent commit identity and a host-scoped credential helper.
 */
import type { GitRepository } from "@nylorun/core/folder";

const SHA_RE = /^[0-9a-f]{40}$/;
const sq = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** Credential helper that sends a matching environment secret (such as `GITHUB_TOKEN`) when set. */
const HELPER = `!f() { if [ -n "$GITHUB_TOKEN" ]; then echo username=x-access-token; echo password=$GITHUB_TOKEN; fi; }; f`;

export function repositoryHost(url: string): string {
  return new URL(url).hostname.toLowerCase();
}

export function repositoryName(url: string): string {
  return new URL(url).pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
}

export function repositoryPath(repo: GitRepository): string {
  if (repo.path) return repo.path.replace(/\/+$/, "");
  const last = repositoryName(repo.url).split("/").at(-1) ?? "repository";
  return `/workspace/${last}`;
}

export function normalizedRepository(repo: GitRepository): GitRepository {
  return {
    type: "git_repository",
    url: repo.url.replace(/^https:\/\/([^/]+)/, (_, host: string) => `https://${host.toLowerCase()}`).replace(/\/$/, ""),
    ...(repo.ref ? { ref: repo.ref } : { ref: null }),
    path: repositoryPath(repo),
  };
}

export function repositoryHosts(repos: readonly GitRepository[]): string[] {
  return [...new Set(repos.map((repo) => repositoryHost(repo.url)))];
}

export function mergeRepositories(agentRepos: readonly GitRepository[] = [], sessionRepos: readonly GitRepository[] = []): (GitRepository & { source: "agent" | "session" })[] {
  const seen = new Set<string>();
  const out: (GitRepository & { source: "agent" | "session" })[] = [];
  for (const repo of agentRepos) {
    const clean = normalizedRepository(repo);
    seen.add(clean.path!);
    out.push({ ...clean, source: "agent" });
  }
  for (const repo of sessionRepos) {
    const clean = normalizedRepository(repo);
    if (seen.has(clean.path!)) continue;
    seen.add(clean.path!);
    out.push({ ...clean, source: "session" });
  }
  return out;
}

export function cloneCommand(repo: GitRepository, options: { agent: string; session?: string }): string {
  const clean = normalizedRepository(repo);
  const dir = sq(clean.path!);
  const git = `git -c credential.helper= -c credential.helper=${sq(HELPER)}`;
  const lines = [`set -e`, `if [ ! -d ${dir}/.git ]; then`, `  mkdir -p "$(dirname ${dir})"`];
  if (clean.ref && SHA_RE.test(clean.ref)) {
    lines.push(
      `  ${git} clone --filter=blob:none --no-checkout ${sq(clean.url)} ${dir}`,
      `  ${git} -C ${dir} fetch --filter=blob:none origin ${sq(clean.ref)}`,
      `  git -C ${dir} checkout --detach ${sq(clean.ref)}`,
    );
  } else {
    lines.push(`  ${git} clone --filter=blob:none ${clean.ref ? `--branch ${sq(clean.ref)} ` : ""}${sq(clean.url)} ${dir}`);
  }
  lines.push(
    `  git -C ${dir} config credential.helper ${sq(HELPER)}`,
    `  git -C ${dir} config user.name ${sq(`${options.agent} (Nylorun)`)}`,
    `  git -C ${dir} config user.email 'agents@noreply.nylorun.com'`,
  );
  if (options.session) {
    const hook = `#!/bin/sh\ngit interpret-trailers --in-place --if-exists doNothing --trailer ${sq(`Nylorun-Session: ${options.session}`)} "$1"\n`;
    lines.push(`  printf '%s' ${sq(hook)} > ${dir}/.git/hooks/prepare-commit-msg`, `  chmod +x ${dir}/.git/hooks/prepare-commit-msg`);
  }
  lines.push(`fi`);
  return lines.join("\n");
}
