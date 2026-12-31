/** The two images a computer starts from, kept on this computer once they are downloaded. */
import type { Image } from "@nylorun/core/runtime-api";
import { downloading, machineProblem, type Machines } from "./computer.js";
import { LocalError } from "./settings.js";

export const IMAGES = [
  { name: "swe", reference: "ghcr.io/nylorun/computer-browser:1", includes: "Base, with a browser (Playwright, Chromium)", bytes: 462_000_000 },
  { name: "base", reference: "ghcr.io/nylorun/computer-core:1", includes: "Linux, Git, Python and Node", bytes: 152_000_000 },
] as const;
export const referenceOf = (image: string): string => IMAGES.find(({ name }) => name === image)?.reference ?? image;

const RELEASE_CHECK_MS = 60 * 60_000;
const ACCEPT = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json";

/** The digests the registry has for `reference` now: the image's own, and the one for each kind of chip. */
async function released(reference: string): Promise<string[]> {
  const [, host, name, tag] = /^([^/]+)\/(.+):([^:]+)$/.exec(reference)!;
  const { token } = (await (await fetch(`https://${host}/token?scope=repository:${name}:pull`)).json()) as { token: string };
  const answer = await fetch(`https://${host}/v2/${name}/manifests/${tag}`, { headers: { authorization: `Bearer ${token}`, accept: ACCEPT } });
  if (!answer.ok) throw new Error(`The registry answered ${answer.status}`);
  const { manifests = [] } = (await answer.json()) as { manifests?: { digest: string }[] };
  return [answer.headers.get("docker-content-digest") ?? "", ...manifests.map(({ digest }) => digest)];
}

export type Images = ReturnType<typeof openImages>;
export function openImages(load: () => Promise<Machines>, options: { problemOf?: () => string | undefined; released?: (reference: string) => Promise<string[]> } = {}) {
  const problemOf = options.problemOf ?? machineProblem;
  const downloads = new Map<string, { done: number; problem?: string; cancel?: () => void }>();
  const latest = new Map<string, { at: number; digests: string[] }>();
  const known = (name: string) => {
    const image = IMAGES.find((each) => each.name === name);
    if (!image) throw new LocalError(404, `No image ${name}: there are ${IMAGES.map((each) => each.name).join(" and ")}`);
    return image;
  };
  const here = async () => (problemOf() ? [] : (await load()).Image.list());

  const list = async (): Promise<Image[]> => {
    const found = await here();
    return IMAGES.map((image) => {
      const { name, reference } = image;
      const own = found.find((each) => each.reference === reference);
      const download = downloads.get(name);
      const checked = latest.get(reference);
      if (own && (checked?.at ?? 0) < Date.now() - RELEASE_CHECK_MS) {
        latest.set(reference, { at: Date.now(), digests: checked?.digests ?? [] });
        // Without a network there is nothing newer to offer.
        void (options.released ?? released)(reference).then((digests) => latest.set(reference, { at: Date.now(), digests }), () => undefined);
      }
      if (download) return { ...image, ...(download.problem ? { status: "failed" as const, problem: download.problem, done: download.done } : { status: "downloading" as const, done: download.done }) };
      const older = own?.manifestDigest && checked?.digests.length && !checked.digests.includes(own.manifestDigest);
      return { ...image, ...(own?.sizeBytes ? { bytes: own.sizeBytes } : {}), status: !own ? "missing" : older ? "update" : "ready" };
    });
  };

  return {
    list,
    async has(reference: string): Promise<boolean> {
      return (await here()).some((each) => each.reference === reference);
    },
    /** Downloads it, again after a failure, or its newer release. */
    async download(name: string): Promise<Image> {
      const { reference } = known(name);
      const problem = problemOf();
      if (problem) throw new LocalError(400, problem);
      if (downloads.get(name)?.cancel) return (await list()).find((each) => each.name === name)!;
      const { Sandbox } = await load();
      const state: { done: number; problem?: string; cancel?: () => void } = { done: 0, cancel: () => undefined };
      downloads.set(name, state);
      void (async () => {
        // Only starting a machine says how far a download is, so a small one starts and goes.
        const machine = `nylorun-image-${name}`;
        try {
          const creation = await Sandbox.builder(machine).image(reference).cpus(1).memory(512).entrypoint([]).quietLogs().pullPolicy("always").replace().createWithPullProgress();
          state.cancel = () => creation.cancel();
          void downloading(creation, (downloaded, total) => (state.done = Math.min(1, downloaded / total)));
          await (await creation.awaitSandbox()).stop();
          downloads.delete(name);
          latest.delete(reference);
        } catch (error) {
          if (downloads.get(name) === state) downloads.set(name, { done: state.done, problem: (error as Error).message });
        } finally {
          await Sandbox.remove(machine).catch(() => undefined);
        }
      })();
      return (await list()).find((each) => each.name === name)!;
    },
    /** Deletes the download, or stops one. */
    async remove(name: string): Promise<void> {
      const { reference } = known(name);
      const download = downloads.get(name);
      downloads.delete(name);
      if (download) return download.cancel?.();
      const { Image } = await load();
      try {
        await Image.remove(reference, { force: false });
      } catch (error) {
        throw new LocalError(409, `A computer still uses this image: ${(error as Error).message}`);
      }
      await Image.prune().catch(() => undefined);
    },
  };
}
