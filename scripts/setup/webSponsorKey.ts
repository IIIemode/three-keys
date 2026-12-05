/**
 * What the web-sponsor step does with its key file. ensure() records the pending transaction id before it sends, so
 * an existing key file holds the only key any sent creation can have used: load it, whatever the pending state.
 * A pending record without the key file means a creation may have used a key that is gone: stop instead of
 * creating a second sponsor with a new key.
 */
export function webSponsorKeyPlan(keyExists: boolean, pending: boolean): "generate" | "load" | "stop" {
  if (keyExists) return "load";
  return pending ? "stop" : "generate";
}
