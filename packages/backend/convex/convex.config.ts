import { defineApp } from "convex/server";
import rag from "@convex-dev/rag/convex.config";
import agent from "@convex-dev/agent/convex.config";

// Agent and RAG are used by backend functions and must be mounted components.
const app = defineApp();

app.use(agent);
app.use(rag);
app.use(rag, { name: "ragCloudflare" });

export default app;
