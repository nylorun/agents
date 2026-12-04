/**
 * `@nylorun/runtime/testing`: what tests of a Runtime, or of apps on one, need without a cluster.
 * Nothing here isolates anything: a Runtime runs every sandbox as a pod on Kubernetes.
 */
export { localComputers, type LocalComputers, type LocalComputersOptions } from "./local-computers.js";
export { fakeSandboxes, type FakeSandboxes } from "./fake-sandboxes.js";
