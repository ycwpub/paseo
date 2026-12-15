import { runWorker } from "./worker.js";
import { randomUUID } from "node:crypto";
import { ServiceStore } from "./store.js";

const [home, id] = process.argv.slice(2);
if (!home || !id) throw new Error("Worker requires a home and service id");
if (process.argv.includes("--login")) {
  const store = new ServiceStore(home);
  if ((await store.config(id)).autoStart)
    await store.saveControl(id, { desired: "running", revision: randomUUID(), resetBudget: true });
}
await runWorker(home, id);
