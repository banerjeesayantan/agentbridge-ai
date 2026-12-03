import { createOpenAI, openai } from "@ai-sdk/openai";
import { RAG } from "@convex-dev/rag";
import { components } from "../../_generated/api";

const legacyRag = new RAG(components.rag, {
  textEmbeddingModel: openai.embedding("text-embedding-3-small"),
  embeddingDimension: 1536,
});

export const CLOUDFLARE_EMBEDDING_MODEL = "@cf/baai/bge-base-en-v1.5";
export const CLOUDFLARE_EMBEDDING_DIMENSION = 768;

const cloudflareProvider = createOpenAI({
  // Avoid silently falling back to OPENAI_API_KEY; the admin probe checks the
  // Cloudflare-specific credentials before any migration is started.
  apiKey: process.env.CLOUDFLARE_API_TOKEN ?? "cloudflare-api-token-not-configured",
  baseURL: `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID ?? "missing-account-id"}/ai/v1`,
  compatibility: "compatible",
});

export const cloudflareEmbeddingModel: ReturnType<typeof cloudflareProvider.embedding> =
  cloudflareProvider.embedding(CLOUDFLARE_EMBEDDING_MODEL);

const ragComponents = components as typeof components & {
  ragCloudflare: typeof components.rag;
};

export const cloudflareRag = new RAG(ragComponents.ragCloudflare, {
  textEmbeddingModel: cloudflareEmbeddingModel,
  embeddingDimension: CLOUDFLARE_EMBEDDING_DIMENSION,
});

// Existing consumers continue using the legacy provider until the per-org
// migration row reaches "completed".
export default legacyRag;
