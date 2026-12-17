/**
 * Vector store factory — memory (default) or Qdrant (free local/cloud).
 *
 * Qdrant free options:
 * - Local:  docker run -p 6333:6333 qdrant/qdrant
 * - Cloud:  https://cloud.qdrant.io (free tier) → set QDRANT_URL + QDRANT_API_KEY
 */
import { MemoryVectorStore } from "@langchain/classic/vectorstores/memory";
import { QdrantVectorStore } from "@langchain/qdrant";
import { QdrantClient } from "@qdrant/js-client-rest";
import type { Embeddings } from "@langchain/core/embeddings";
import type { VectorStore } from "@langchain/core/vectorstores";
import {
  EMBEDDING_DIM,
  QDRANT_API_KEY,
  QDRANT_COLLECTION,
  QDRANT_URL,
  VECTOR_BACKEND,
} from "../core/config";

export type QaVectorStore = VectorStore;

function qdrantClient(): QdrantClient {
  return new QdrantClient({
    url: QDRANT_URL,
    ...(QDRANT_API_KEY ? { apiKey: QDRANT_API_KEY } : {}),
    // Avoid undici "invalid onError method" crashes on some Node versions
    checkCompatibility: false,
  });
}

/** Drop collection so a full reindex starts clean. */
async function resetQdrantCollection(): Promise<void> {
  const client = qdrantClient();
  try {
    const existsRes = await client.collectionExists(QDRANT_COLLECTION);
    const exists =
      typeof existsRes === "boolean"
        ? existsRes
        : Boolean((existsRes as { exists?: boolean })?.exists);
    if (exists) {
      await client.deleteCollection(QDRANT_COLLECTION);
      console.log(`[qdrant] deleted collection ${QDRANT_COLLECTION}`);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn("[qdrant] reset collection:", message);
    throw new Error(`Qdrant collection reset failed: ${message}`);
  }
}

/** Delete one source's points. Other sources in the collection stay. */
export async function deleteQdrantSources(sources: string[]): Promise<void> {
  if (VECTOR_BACKEND !== "qdrant" || !sources.length) return;
  const client = qdrantClient();
  try {
    const existsRes = await client.collectionExists(QDRANT_COLLECTION);
    const exists =
      typeof existsRes === "boolean"
        ? existsRes
        : Boolean((existsRes as { exists?: boolean })?.exists);
    if (!exists) return;
    for (const source of sources) {
      await client.delete(QDRANT_COLLECTION, {
        wait: true,
        filter: {
          must: [{ key: "metadata.sourceSystem", match: { value: source } }],
        },
      });
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.warn("[qdrant] source delete:", message);
    throw new Error(`Qdrant source delete failed: ${message}`);
  }
}

/** Open the collection for indexing. Creates it when missing. Does not delete points. */
export async function openIndexStore(
  embeddings: Embeddings
): Promise<QaVectorStore> {
  if (VECTOR_BACKEND === "qdrant") {
    const client = qdrantClient();
    const existsRes = await client.collectionExists(QDRANT_COLLECTION);
    const exists =
      typeof existsRes === "boolean"
        ? existsRes
        : Boolean((existsRes as { exists?: boolean })?.exists);
    if (exists) {
      return QdrantVectorStore.fromExistingCollection(embeddings, {
        client,
        collectionName: QDRANT_COLLECTION,
      });
    }
    return new QdrantVectorStore(embeddings, {
      client,
      collectionName: QDRANT_COLLECTION,
      collectionConfig: {
        vectors: { size: EMBEDDING_DIM, distance: "Cosine" },
      },
    });
  }
  return new MemoryVectorStore(embeddings);
}

/**
 * Create a fresh vector store for a full reindex.
 * memory: new empty store
 * qdrant: reset collection then open store
 */
export async function createFreshVectorStore(
  embeddings: Embeddings
): Promise<QaVectorStore> {
  if (VECTOR_BACKEND === "qdrant") {
    await resetQdrantCollection();
    const store = new QdrantVectorStore(embeddings, {
      client: qdrantClient(),
      collectionName: QDRANT_COLLECTION,
      collectionConfig: {
        vectors: {
          size: EMBEDDING_DIM,
          distance: "Cosine",
        },
      },
    });
    console.log(
      `[qdrant] using ${QDRANT_URL} collection=${QDRANT_COLLECTION} dim=${EMBEDDING_DIM}`
    );
    return store;
  }

  console.log("[vector] using in-memory MemoryVectorStore");
  return new MemoryVectorStore(embeddings);
}

/**
 * Open existing store for query (no wipe).
 * Qdrant: connect to existing collection; memory: must already be in process.
 */
export async function openVectorStore(
  embeddings: Embeddings,
  existingMemory?: QaVectorStore | null
): Promise<QaVectorStore> {
  if (VECTOR_BACKEND === "qdrant") {
    return QdrantVectorStore.fromExistingCollection(embeddings, {
      client: qdrantClient(),
      collectionName: QDRANT_COLLECTION,
    });
  }
  if (existingMemory) return existingMemory;
  return new MemoryVectorStore(embeddings);
}

export function vectorBackendLabel(): string {
  if (VECTOR_BACKEND === "qdrant") {
    return `qdrant:${QDRANT_COLLECTION}@${QDRANT_URL}`;
  }
  return "memory";
}
