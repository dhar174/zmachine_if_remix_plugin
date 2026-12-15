import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createFixtureExecutor } from "../fixture/synthetic-world.ts";
import { TurnService } from "../turn/service.ts";
import { authConfig, createFixtureAuth } from "./auth.ts";
import { fixtureServer } from "./server.ts";
import { createNativeFixtureExecutor, enableNativeWorkerSupervision } from "../native/executor.ts";
import { createDemoTrace } from "./demo-trace.ts";
import { z5PickerHtml } from "./ui/z5-picker-html.ts";

const listenPortSchema = z.int().min(1).max(65535);
const listenHostSchema = z.string().min(1).max(256);
const configSchema = z.strictObject({
  listen_port: listenPortSchema,
  listen_host: listenHostSchema.default("127.0.0.1"),
  database_file: z.string().min(1), auth: authConfig,
  audit_tool_status: z.boolean().optional(),
  demo_trace_file: z.string().min(1).optional(),
  private_story_files: z.boolean().default(false),
  private_z5_beta: z.boolean().default(false),
  cloud_run_in_process_beta: z.boolean().default(false),
  in_chat_z5_upload: z.boolean().default(false),
  heidi_trial: z.boolean().default(false),
  native_worker_supervision: z.literal("docker-linux-v1").optional(),
  transfer_key_env: z.string().regex(/^[A-Z][A-Z0-9_]*$/u).optional(),
  profile: z.enum(["synthetic", "synthetic-rules", "native-z5"]).default("synthetic"),
});
const configPath = process.argv[2];
if (!configPath || process.argv.length !== 3) {
  process.stderr.write("Usage: npm run start:fixture -- <local configuration file>\n");
  process.exitCode = 1;
} else {
  try {
    const config = configSchema.parse(JSON.parse(readFileSync(configPath, "utf8")) as unknown);
    const envPort = process.env.PORT;
    const listenPort = envPort !== undefined && envPort !== ""
      ? (() => {
        if (!/^[1-9][0-9]*$/u.test(envPort)) throw new Error("Invalid PORT environment variable.");
        return listenPortSchema.parse(Number(envPort));
      })()
      : config.listen_port;
    const envHost = process.env.LISTEN_HOST;
    const listenHost = envHost !== undefined && envHost !== ""
      ? listenHostSchema.parse(envHost)
      : config.listen_host;
    if (config.in_chat_z5_upload && !config.private_z5_beta) {
      throw new Error("Inline upload requires the private Z5 beta.");
    }
    const inlinePicker = config.in_chat_z5_upload
      ? { html: z5PickerHtml(readFileSync(new URL("./ui/z5-picker.bundle.js", import.meta.url), "utf8")) }
      : undefined;
    if (config.profile === "native-z5" && !config.private_story_files && (listenHost !== "127.0.0.1" || config.auth.public_origin !== "http://127.0.0.1:" + listenPort)) {
      throw new Error("The native Z5 profile requires its loopback origin.");
    }
    if (config.private_story_files && config.profile !== "native-z5") {
      throw new Error("Private stories require the native profile.");
    }
    if (config.cloud_run_in_process_beta && config.native_worker_supervision) {
      throw new Error("Cloud Run in-process beta cannot be combined with Docker worker supervision.");
    }
    if (config.cloud_run_in_process_beta && (!config.private_z5_beta || !config.private_story_files || config.heidi_trial || config.demo_trace_file)) {
      throw new Error("Cloud Run in-process beta requires private_z5_beta and private_story_files with Heidi and trace capture disabled.");
    }
    if (config.private_z5_beta && (!config.private_story_files || !config.native_worker_supervision && !config.cloud_run_in_process_beta || config.demo_trace_file)) {
      throw new Error("The generic private beta requires supervised private stories with trace capture disabled.");
    }
    if (config.heidi_trial && !config.private_story_files) {
      throw new Error("The Heidi trial requires private story transfers.");
    }
    if (config.native_worker_supervision && (config.profile !== "native-z5" || config.heidi_trial)) {
      throw new Error("The supervised profile requires the seeded native fixture.");
    }
    if (config.demo_trace_file && (!config.private_story_files || config.heidi_trial)) {
      throw new Error("Demo trace capture requires the seeded private fixture profile.");
    }
    if (config.auth.private_demo_max_age_seconds !== undefined &&
        (!config.private_story_files || config.heidi_trial || listenHost !== "127.0.0.1" || config.auth.public_origin !== "http://127.0.0.1:" + listenPort)) {
      throw new Error("The private demo lifetime requires the seeded private fixture on its loopback origin.");
    }
    const key = config.transfer_key_env && process.env[config.transfer_key_env];
    if (config.private_story_files && (!key || !/^[0-9a-f]{64}$/u.test(key))) {
      throw new Error("Private transfers need a configured 32-byte hexadecimal key.");
    }
    if (config.native_worker_supervision) await enableNativeWorkerSupervision(config.database_file + ".native-workers", config.private_z5_beta);
    const executor = config.profile === "native-z5" ? createNativeFixtureExecutor() : createFixtureExecutor();
    const service = new TurnService(config.database_file, executor, undefined, undefined, config.profile,
      config.private_story_files && key ? { key: Buffer.from(key, "hex"), heidiTrial: config.heidi_trial, privateZ5Beta: config.private_z5_beta } : undefined);
    let auth: ReturnType<typeof createFixtureAuth>;
    try {
      auth = createFixtureAuth(config.auth, Date.now, fetch, config.private_z5_beta ? service.betaBrowserSessions : undefined);
    } catch (error) {
      service.close();
      throw error;
    }
    const collected = service.collectAbandoned();
    if (!collected.ok) {
      service.close();
      throw new Error("Fixture recovery cleanup failed.");
    }
    let trace: ReturnType<typeof createDemoTrace> | undefined;
    try {
      if (config.demo_trace_file) {
        trace = createDemoTrace(config.demo_trace_file, fileURLToPath(new URL("../../../", import.meta.url)));
      }
    } catch (error) {
      service.close();
      throw error;
    }
    const server = fixtureServer(service, config.auth.public_origin, auth, {
      ...(inlinePicker ? { inlinePicker } : {}),
      ...(trace ? { trace } : {}),
      ...(config.audit_tool_status ? {
        audit: ({ tool, status }) => { process.stdout.write(JSON.stringify({ tool, status }) + "\n"); },
      } : {}),
    });
    server.once("error", () => {
      service.close();
      trace?.close();
      process.stderr.write("Fixture listener could not start. Check the configured host and port.\n");
      process.exitCode = 1;
    });
    const sweep = config.private_story_files ? setInterval(() => { service.collectAbandoned(); }, 30_000) : undefined;
    sweep?.unref();
    const stop = () => {
      clearInterval(sweep);
      server.close(() => {
        service.close();
        trace?.close();
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    server.listen(listenPort, listenHost, () => {
      const target = listenHost === "127.0.0.1" ? "loopback port " + listenPort : listenHost + ":" + listenPort;
      process.stdout.write("Fixture " + config.profile + " listening on " + target + "\n");
    });
  } catch {
    process.stderr.write("Fixture startup configuration or database could not be opened.\n");
    process.exitCode = 1;
  }
}
