import { performance } from "node:perf_hooks";

// Preserve completed phases on failure without putting command output in the receipt.
export function createSmokePhaseTracker() {
  const phases = [];
  return {
    async run(phase, operation) {
      const start = performance.now();
      let outcome = "failed";
      try {
        const result = await operation();
        outcome = "passed";
        return result;
      } catch (cause) {
        throw new Error(`Supervisor smoke phase failed: ${phase}`, { cause });
      } finally {
        phases.push({ phase, outcome, elapsed_ms: Math.round(performance.now() - start) });
      }
    },
    receipt() { return phases.map((phase) => ({ ...phase })); },
  };
}
