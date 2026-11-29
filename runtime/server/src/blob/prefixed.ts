/**
 * One Tenant's view of a BlobStore the Host's Tenants share: every key it names is under
 * `prefix`, and the keys it is given back (results, listings) are without it. Keys are
 * content-addressed in places (`blobs/sha256/…`), so two Tenants storing the same bytes would
 * otherwise hold one object, and one Tenant's cleanup would delete the other's.
 */
import type { BlobStore } from "./types.js";

export function prefixedBlobStore(store: BlobStore, prefix: string): BlobStore {
  if (!prefix.endsWith("/")) throw new Error(`A blob prefix ends with "/": ${prefix}`);
  const at = (key: string) => `${prefix}${key}`;
  const own = <T extends { key: string }>(value: T): T => ({ ...value, key: value.key.slice(prefix.length) });
  return {
    kind: store.kind,
    put: async (key, body, options) => own(await store.put(at(key), body, options)),
    get: async (key, options) => {
      const found = await store.get(at(key), options);
      return found && own(found);
    },
    head: async (key) => {
      const found = await store.head(at(key));
      return found && own(found);
    },
    delete: (key) => store.delete(at(key)),
    async *list(listed) {
      for await (const entry of store.list(at(listed))) yield own(entry);
    },
  };
}

/** Where hosted Tenant `tenantId`'s objects are in the Host's Object store. */
export function hostedBlobPrefix(tenantId: string): string {
  return `tenants/${tenantId}/`;
}
