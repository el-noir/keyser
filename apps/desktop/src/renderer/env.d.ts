import type { Bridge } from "@shared/api.ts";

declare global {
  interface Window {
    keyser: Bridge;
  }
}
