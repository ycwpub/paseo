import { manageProcess } from "@getpaseo/client";

const subscriptions = new WeakMap<object, Promise<unknown>>();

export function enqueueProcessSubscription(
  client: Parameters<typeof manageProcess>[0],
  subscribe: boolean,
) {
  const previous = subscriptions.get(client) ?? Promise.resolve();
  const queued = previous
    .catch(() => null)
    .then(() => manageProcess(client, { type: "list", subscribe }));
  subscriptions.set(client, queued);
  return queued;
}
