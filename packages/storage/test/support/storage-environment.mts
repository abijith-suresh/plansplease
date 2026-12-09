import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DocumentId } from "@plansplease/core";
import { Effect } from "effect";
import type {
  DocumentFileStore,
  DocumentFileStoreOptions,
  MetadataStore,
} from "../../dist/index.js";
import { openDocumentFileStore, openStorage } from "../../dist/index.js";

export type StorageTestEnvironment = Readonly<{
  readonly directory: string;
  readonly documentsDir: string;
  readonly stagingDir: string;
  readonly documentFileStore: DocumentFileStore;
  readonly metadataStore: MetadataStore;
}>;

export type StorageTestStoreOptions = Omit<DocumentFileStoreOptions, "documentsDir" | "stagingDir">;

export const documentId = (character: string): DocumentId => character.repeat(21) as DocumentId;

export const runEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect);

export const withTempDirectory = async <T,>(
  prefix: string,
  callback: (directory: string) => T | PromiseLike<T>
): Promise<T> => {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

export const withStorageTestEnvironment = async <T,>(
  prefix: string,
  callback: (environment: StorageTestEnvironment) => T | PromiseLike<T>,
  storeOptions: StorageTestStoreOptions = {}
): Promise<T> =>
  withTempDirectory(prefix, async (directory) => {
    const documentsDir = join(directory, "documents");
    const stagingDir = join(directory, "staging");
    let documentFileStore: DocumentFileStore | undefined;
    let metadataStore: MetadataStore | undefined;
    try {
      documentFileStore = Effect.runSync(
        openDocumentFileStore({ documentsDir, stagingDir, ...storeOptions })
      );
      metadataStore = Effect.runSync(openStorage(join(directory, "metadata.sqlite")));
      return await callback({
        directory,
        documentsDir,
        stagingDir,
        documentFileStore,
        metadataStore,
      });
    } finally {
      try {
        await documentFileStore?.close();
      } finally {
        metadataStore?.close();
      }
    }
  });
