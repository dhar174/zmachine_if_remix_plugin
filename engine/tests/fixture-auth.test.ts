import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { createFixtureAuth } from "../src/mcp/auth.ts";
import { scopes } from "../src/mcp/tools.ts";

void test("signed Auth0-shaped bearer verification enforces issuer, audience, lifetime and owner", async () => {
  const timestamp = 1_800_000_000;
  const issuer = "https://issuer.test/";
  const audience = "https://fixture.test/resource";
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  const auth = createFixtureAuth({
    issuer, audience, public_origin: "https://fixture.test", authorization_endpoint: issuer + "authorize",
    token_endpoint: issuer + "oauth/token", browser_client_id: "fixture-browser",
    subjects: ["authorized-owner"], jwks: { keys: [{ ...jwk, kid: "fixture-test-key" }] },
  }, () => timestamp * 1000);
  const sign = (iss = issuer, aud = audience, subject = "authorized-owner", expires = timestamp + 60) =>
    new SignJWT({ scope: scopes.read }).setIssuer(iss).setAudience(aud).setSubject(subject)
      .setIssuedAt(timestamp).setExpirationTime(expires).setProtectedHeader({ alg: "ES256", kid: "fixture-test-key" }).sign(privateKey);
  const req = new IncomingMessage(new Socket());
  req.headers.authorization = "Bearer " + await sign();
  const verified = await auth.authenticate(req);
  assert.ok(verified);
  assert.match(verified.owner, /^owner:[0-9a-f]{64}$/u);
  assert.deepEqual([...verified.scopes], [scopes.read]);
  assert.equal(auth.browser(req), undefined);
  for (const denied of await Promise.all([
    sign("https://other.test/"), sign(issuer, "fixture-browser"), sign(issuer, audience, "unlisted"),
    sign(issuer, audience, "authorized-owner", timestamp - 1),
  ])) {
    req.headers.authorization = "Bearer " + denied;
    assert.equal(await auth.authenticate(req), undefined);
  }
  req.socket.destroy();
});

async function verifyBrowserFixture(privateDemoSeconds?: number, tokenSeconds = 27_000) {
  const issuer = "https://issuer.test/";
  const origin = privateDemoSeconds === undefined ? "https://fixture.test" : "http://127.0.0.1:3213";
  const audience = "https://fixture.test/resource";
  const browserAudience = "fixture-browser";
  const now = 1_800_000_000;
  const sessionSeconds = Math.min(privateDemoSeconds ?? 900, tokenSeconds);
  let clock = now;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  let nonce: string | null = null;
  let challenge: string | null = null;
  const sign = (aud: string, claims: Record<string, unknown>, lifetime = tokenSeconds) =>
    new SignJWT(claims).setIssuer(issuer).setAudience(aud).setSubject("fixture-owner")
      .setIssuedAt(now).setExpirationTime(now + lifetime).setProtectedHeader({ alg: "ES256", kid: "fixture-browser-key" }).sign(privateKey);
  const config = {
    issuer, audience, public_origin: origin, authorization_endpoint: issuer + "authorize", token_endpoint: issuer + "oauth/token",
    browser_client_id: browserAudience, subjects: ["fixture-owner"], jwks: { keys: [{ ...jwk, kid: "fixture-browser-key" }] },
    ...(privateDemoSeconds === undefined ? {} : { private_demo_max_age_seconds: privateDemoSeconds }),
  };
  if (privateDemoSeconds !== undefined) {
    assert.throws(() => createFixtureAuth({ ...config, public_origin: "https://fixture.test" }), /loopback/iu);
    assert.throws(() => createFixtureAuth({ ...config, subjects: ["fixture-owner", "other-owner"] }), /one owner/iu);
  }
  const auth = createFixtureAuth(config, () => clock * 1000, async (url, options) => {
    assert.equal(url, issuer + "oauth/token");
    assert.equal(options?.redirect, "error");
    assert.ok(options.body instanceof URLSearchParams);
    const verifier = options.body.get("code_verifier");
    assert.ok(verifier);
    assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);
    assert.equal(options.body.get("redirect_uri"), origin + "/oauth/callback");
    return Response.json({ id_token: await sign(browserAudience, { nonce }) });
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", origin);
    if (url.pathname === "/login") return auth.login(res);
    if (url.pathname === "/oauth/callback") { void auth.callback(req, res, url); return; }
    const session = auth.browser(req);
    res.writeHead(session ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(session ? { owner: session.owner } : {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = "http://127.0.0.1:" + address.port;
    const login = await fetch(base + "/login", { redirect: "manual" });
    assert.equal(login.status, 302);
    const location = new URL(login.headers.get("location") ?? "");
    nonce = location.searchParams.get("nonce");
    challenge = location.searchParams.get("code_challenge");
    assert.ok(nonce && challenge);
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    const flow = login.headers.get("set-cookie")?.split(";")[0];
    const state = location.searchParams.get("state");
    assert.ok(flow && state);
    const callback = base + "/oauth/callback?" + new URLSearchParams({ iss: issuer, state, code: "fixture-code" }).toString();
    assert.equal((await fetch(callback, { redirect: "manual" })).status, 401);
    const confirmed = await fetch(callback, { redirect: "manual", headers: { cookie: flow } });
    assert.equal(confirmed.status, 302);
    const cookie = confirmed.headers.getSetCookie().find((value) => value.startsWith("fixture_session="));
    assert.ok(cookie);
    assert.ok(cookie.includes("HttpOnly") && cookie.includes("SameSite=Lax"));
    assert.equal(cookie.includes("Secure"), privateDemoSeconds === undefined);
    assert.ok(cookie.includes(`Max-Age=${sessionSeconds};`));
    assert.equal((await fetch(callback, { redirect: "manual", headers: { cookie: flow } })).status, 401);
    const browserHeaders = { cookie: cookie.split(";")[0] ?? "" };
    const session = await fetch(base + "/session", { headers: browserHeaders });
    assert.equal(session.status, 200);
    const req = new IncomingMessage(new Socket());
    req.headers.authorization = "Bearer " + await sign(audience, { scope: scopes.read });
    const mcp = await auth.authenticate(req);
    assert.ok(mcp);
    assert.equal(z.object({ owner: z.string() }).parse(await session.json()).owner, mcp.owner);
    clock = now + 901;
    const afterFifteenMinutes = await fetch(base + "/session", { headers: browserHeaders });
    assert.equal(afterFifteenMinutes.status, privateDemoSeconds === undefined ? 401 : 200);
    assert.equal(Boolean(await auth.authenticate(req)), privateDemoSeconds !== undefined);
    if (privateDemoSeconds !== undefined) {
      clock = now + sessionSeconds - 1;
      assert.equal((await fetch(base + "/session", { headers: browserHeaders })).status, 200);
    }
    clock = now + sessionSeconds;
    assert.equal((await fetch(base + "/session", { headers: browserHeaders })).status, 401);
    clock = now + tokenSeconds;
    assert.equal(await auth.authenticate(req), undefined);
    if (privateDemoSeconds !== undefined) {
      req.headers.authorization = "Bearer " + await sign(audience, { scope: scopes.read }, privateDemoSeconds + 600);
      clock = now + privateDemoSeconds - 1;
      assert.ok(await auth.authenticate(req));
      clock = now + privateDemoSeconds + 1;
      assert.equal(await auth.authenticate(req), undefined);
    }
    req.socket.destroy();
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

void test("browser code, PKCE and nonce bind a separate session to the verified MCP owner", () => verifyBrowserFixture());
void test("eight-hour private demo authentication respects local age and signed expiration", async () => {
  await verifyBrowserFixture(28_800);
  await verifyBrowserFixture(28_800, 30_000);
});

void test("HTTPS token_max_age_seconds allows configurable bearer TTL up to one hour", async () => {
  const issuer = "https://issuer.test/";
  const audience = "https://fixture.test/mcp";
  const now = 1_800_000_000;
  let clock = now;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = await exportJWK(publicKey);
  const base = {
    issuer, audience, public_origin: "https://fixture.test", authorization_endpoint: issuer + "authorize",
    token_endpoint: issuer + "oauth/token", browser_client_id: "fixture-browser",
    subjects: ["authorized-owner"], jwks: { keys: [{ ...jwk, kid: "https-ttl-key" }] },
  };
  assert.throws(() => createFixtureAuth({ ...base, token_max_age_seconds: 3601 }));
  assert.throws(() => createFixtureAuth({
    ...base, public_origin: "http://127.0.0.1:3213", private_demo_max_age_seconds: 1800, token_max_age_seconds: 1800,
  }), /not both/iu);
  const auth = createFixtureAuth({ ...base, token_max_age_seconds: 3600 }, () => clock * 1000);
  const bearer = await new SignJWT({ scope: scopes.read }).setIssuer(issuer).setAudience(audience).setSubject("authorized-owner")
    .setIssuedAt(now).setExpirationTime(now + 7200).setProtectedHeader({ alg: "ES256", kid: "https-ttl-key" }).sign(privateKey);
  const req = new IncomingMessage(new Socket());
  req.headers.authorization = "Bearer " + bearer;
  clock = now + 3599;
  assert.ok(await auth.authenticate(req));
  clock = now + 3601;
  assert.equal(await auth.authenticate(req), undefined);
  req.socket.destroy();
});
