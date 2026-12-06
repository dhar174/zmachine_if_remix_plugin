import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createFixtureAuth } from "../src/mcp/auth.ts";
import { scopes } from "../src/mcp/tools.ts";

const issuer = "https://issuer.test/";
const origin = "https://fixture.test";
const audience = origin + "/resource";
const browserAudience = "fixture-browser";
const initialTime = 1_800_000_000_000;

async function authHarness(tokenLifetimeSeconds = 1_800) {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  let now = initialTime;
  let nonce = "";
  let oversizedTokenResponse = false;
  let tokenGate: { started: () => void; wait: Promise<void> } | undefined;
  const sign = (aud: string, claims: Record<string, unknown>) =>
    new SignJWT(claims).setIssuer(issuer).setAudience(aud).setSubject("fixture-owner")
      .setIssuedAt(Math.floor(initialTime / 1000)).setExpirationTime(Math.floor(initialTime / 1000) + tokenLifetimeSeconds)
      .setProtectedHeader({ alg: "ES256", kid: "fixture-key" }).sign(privateKey);
  const auth = createFixtureAuth({
    issuer, audience, public_origin: origin, authorization_endpoint: issuer + "authorize",
    token_endpoint: issuer + "oauth/token", browser_client_id: browserAudience,
    subjects: ["fixture-owner"], jwks: { keys: [{ ...jwk, kid: "fixture-key" }] },
  }, () => now, async (url, options) => {
    assert.equal(url, issuer + "oauth/token");
    assert.equal(options?.redirect, "error");
    if (tokenGate) {
      tokenGate.started();
      await tokenGate.wait;
    }
    if (oversizedTokenResponse) return new Response("x".repeat(16_385));
    return Response.json({ id_token: await sign(browserAudience, { nonce }) });
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname === "/login") return auth.login(response);
    if (url.pathname === "/oauth/callback") {
      void auth.callback(request, response, url);
      return;
    }
    void auth.authenticate(request).then((principal) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ browser: Boolean(auth.browser(request)), bearer: Boolean(principal) }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;

  async function begin() {
    const login = await fetch(base + "/login", { redirect: "manual" });
    assert.equal(login.status, 302);
    const location = new URL(login.headers.get("location") ?? "");
    const state = location.searchParams.get("state");
    nonce = location.searchParams.get("nonce") ?? "";
    const flowCookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(state && nonce && flowCookie);
    const query = new URLSearchParams({ iss: issuer, state, code: "fixture-code" });
    const callback = base + "/oauth/callback?" + query.toString();
    return { callback, flowCookie };
  }

  async function complete(flow: Awaited<ReturnType<typeof begin>>) {
    return fetch(flow.callback, { redirect: "manual", headers: { cookie: flow.flowCookie } });
  }

  async function probe(headers: Record<string, string>) {
    const response = await fetch(base + "/probe", { headers });
    assert.equal(response.status, 200);
    return response.json() as Promise<{ browser: boolean; bearer: boolean }>;
  }

  return {
    base, begin, complete, probe,
    bearer: () => sign(audience, { scope: scopes.read }),
    setTime: (value: number) => { now = value; },
    rejectLargeResponse: (value: boolean) => { oversizedTokenResponse = value; },
    pauseTokenResponse() {
      let markStarted = () => {};
      let release = () => {};
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      const wait = new Promise<void>((resolve) => { release = resolve; });
      tokenGate = { started: markStarted, wait };
      return { started, release };
    },
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

void test("browser and bearer credentials remain separate and browser sessions expire at their bound", async () => {
  for (const seconds of [60, 1_800]) {
    const fixture = await authHarness(seconds);
    try {
      const flow = await fixture.begin();
      const result = await fixture.complete(flow);
      assert.equal(result.status, 302);
      const cookie = result.headers.getSetCookie().find((item) => item.startsWith("fixture_session="))?.split(";")[0];
      assert.ok(cookie);
      const bearer = "Bearer " + await fixture.bearer();
      assert.deepEqual(await fixture.probe({ cookie }), { browser: true, bearer: false });
      assert.deepEqual(await fixture.probe({ authorization: bearer }), { browser: false, bearer: true });
      assert.deepEqual(await fixture.probe({ cookie: cookie + "; " + cookie }), { browser: false, bearer: false });

      const sessionLifetime = Math.min(seconds * 1000, 900_000);
      fixture.setTime(initialTime + sessionLifetime - 1);
      assert.deepEqual(await fixture.probe({ cookie }), { browser: true, bearer: false });
      fixture.setTime(initialTime + sessionLifetime);
      assert.deepEqual(await fixture.probe({ cookie }), { browser: false, bearer: false });
    } finally {
      await fixture.close();
    }
  }
});

void test("authentication flow capacity recovers after pending flows expire", async () => {
  const fixture = await authHarness();
  try {
    for (let index = 0; index < 20; index++) {
      assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 302);
    }
    assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 429);
    fixture.setTime(initialTime + 300_000);
    assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 302);
  } finally {
    await fixture.close();
  }
});

void test("an oversized token response consumes its flow and a fresh flow can succeed", async () => {
  const fixture = await authHarness();
  try {
    const flow = await fixture.begin();
    fixture.rejectLargeResponse(true);
    const rejected = await fixture.complete(flow);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.getSetCookie().length, 0);
    fixture.rejectLargeResponse(false);
    assert.equal((await fixture.complete(flow)).status, 401);
    assert.equal((await fixture.complete(await fixture.begin())).status, 302);
  } finally {
    await fixture.close();
  }
});

void test("in-flight token exchanges count against flow capacity and release it on completion", async () => {
  for (const failExchange of [false, true]) {
    const fixture = await authHarness();
    const gate = fixture.pauseTokenResponse();
    let exchange: Promise<Response> | undefined;
    try {
      const flow = await fixture.begin();
      fixture.rejectLargeResponse(failExchange);
      exchange = fixture.complete(flow);
      await gate.started;
      assert.equal((await fixture.complete(flow)).status, 401);
      for (let index = 0; index < 19; index++) {
        assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 302);
      }
      assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 429);
      gate.release();
      assert.equal((await exchange).status, failExchange ? 401 : 302);
      assert.equal((await fetch(fixture.base + "/login", { redirect: "manual" })).status, 302);
    } finally {
      gate.release();
      await exchange;
      await fixture.close();
    }
  }
});
