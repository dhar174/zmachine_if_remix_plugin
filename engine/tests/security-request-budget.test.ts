import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OwnerId } from "../src/contracts.ts";
import { createFixtureExecutor } from "../src/fixture/synthetic-world.ts";
import type { FixtureAuth } from "../src/mcp/auth.ts";
import { createRequestBudget } from "../src/mcp/request-budget.ts";
import { fixtureServer } from "../src/mcp/server.ts";
import { scopes } from "../src/mcp/tools.ts";
import { TurnService } from "../src/turn/service.ts";

void test("fixed windows start and refill independently", () => {
  let now = 0;
  const consume = createRequestBudget(() => now);
  for (let index = 0; index < 120; index++) assert.equal(consume("browser"), null);
  assert.equal(consume("browser"), 10);
  now = 2_000;
  for (let index = 0; index < 300; index++) assert.equal(consume("mcp"), null);
  assert.equal(consume("mcp"), 10);
  now = 9_999;
  assert.equal(consume("browser"), 1);
  assert.equal(consume("mcp"), 3);
  now = 10_000;
  assert.equal(consume("browser"), null);
  assert.equal(consume("mcp"), 2);
  now = 12_000;
  assert.equal(consume("mcp"), null);
});

void test("fixture request budgets are independent, bounded and reset on their monotonic windows", async () => {
  const owner = OwnerId.parse("owner:fixture");
  const origin = "https://fixture.test";
  const directory = mkdtempSync(join(tmpdir(), "zirp-request-budget-"));
  const database = join(directory, "fixture.sqlite");
  const service = new TurnService(database, createFixtureExecutor());
  let now = 0;
  let authenticationCalls = 0;
  let browserCalls = 0;
  const auth: FixtureAuth = {
    authenticate(request) {
      authenticationCalls++;
      const token = request.headers.authorization;
      return Promise.resolve(token === "Bearer fixture-one" || token === "Bearer fixture-two"
        ? { owner, scopes: new Set(Object.values(scopes)) } : undefined);
    },
    browser(request) {
      browserCalls++;
      return request.headers.cookie === "fixture=one" || request.headers.cookie === "fixture=two"
        ? { owner, csrf: "fixture-csrf" } : undefined;
    },
    login(response) { response.writeHead(500).end(); },
    callback(_request, response) { response.writeHead(500).end(); return Promise.resolve(); },
    metadata: { resource: "https://fixture.test/resource", authorization_servers: ["https://issuer.test/"],
      scopes_supported: Object.values(scopes) },
  };
  const server = fixtureServer(service, origin, auth, { rateClock: () => now });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} });
  async function mcp(token = "fixture-one", requestOrigin?: string) {
    return fetch(base + "/mcp", { method: "POST", headers: {
      authorization: "Bearer " + token, accept: "application/json, text/event-stream", "content-type": "application/json",
      ...(requestOrigin ? { origin: requestOrigin } : {}),
    }, body: payload });
  }
  function browser(cookie = "fixture=one", post = false) {
    return new Promise<Response>((resolve, reject) => {
      const data = post ? JSON.stringify({ csrf: "fixture-csrf" }) : undefined;
      const call = request(base + (post ? "/fixture-launch" : "/session"), { method: post ? "POST" : "GET",
        headers: { host: "fixture.test", origin, cookie, ...(post ? { "content-type": "application/json" } : {}) } }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
        incoming.on("error", reject);
        incoming.on("end", () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(incoming.headers)) {
            if (typeof value === "string") headers.set(key, value);
          }
          resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 500, headers }));
        });
      });
      call.on("error", reject);
      call.end(data);
    });
  }
  async function body(response: Response, status: number) {
    const value = await response.text();
    assert.equal(response.status, status, value);
    return value;
  }
  try {
    await body(await mcp("fixture-one", "https://other.test"), 403);
    assert.equal(authenticationCalls, 0);
    for (let index = 0; index < 300; index++) {
      const result = await body(await mcp(index % 2 ? "fixture-one" : "fixture-two"), 200);
      if (index === 0) assert.match(result, /"result"/u);
    }
    assert.equal(authenticationCalls, 300);
    const blockedMcp = await mcp();
    assert.deepEqual(JSON.parse(await body(blockedMcp, 429)), { error: "RATE_LIMIT" });
    assert.equal(blockedMcp.headers.get("retry-after"), "10");
    assert.equal(authenticationCalls, 300);

    for (let index = 0; index < 120; index++) {
      await body(await browser(index % 2 ? "fixture=one" : "fixture=two"), 200);
    }
    const beforeBlockedBrowser = browserCalls;
    const blockedBrowser = await browser("fixture=one", true);
    assert.deepEqual(JSON.parse(await body(blockedBrowser, 429)), { error: "RATE_LIMIT" });
    assert.equal(blockedBrowser.headers.get("retry-after"), "10");
    assert.equal(browserCalls, beforeBlockedBrowser);
    const metadata = await fetch(base + "/.well-known/oauth-protected-resource");
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), auth.metadata);
    const suffixedMetadata = await fetch(base + "/.well-known/oauth-protected-resource/mcp");
    assert.equal(suffixedMetadata.status, 200);
    assert.deepEqual(await suffixedMetadata.json(), auth.metadata);
    const healthz = await fetch(base + "/healthz");
    assert.equal(healthz.status, 200);
    assert.deepEqual(await healthz.json(), { ok: true });
    const health = await fetch(base + "/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    now = 9_999;
    const nearMcp = await mcp();
    await body(nearMcp, 429);
    assert.equal(nearMcp.headers.get("retry-after"), "1");
    const nearBrowser = await browser();
    await body(nearBrowser, 429);
    assert.equal(nearBrowser.headers.get("retry-after"), "1");

    now = 10_000;
    await body(await mcp(), 200);
    await body(await browser(), 200);
    assert.equal(authenticationCalls, 301);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    service.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(database + suffix, { force: true });
    rmdirSync(directory);
  }
});
