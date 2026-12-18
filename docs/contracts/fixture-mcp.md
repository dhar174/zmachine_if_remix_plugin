# Private fixture runtime

The [v1 skill reference](../../plugin/references/fixture-mcp.v1.md) describes model-facing calls. The service listens on loopback and uses a local SQLite file. Default mode after a service start is Play. Private story files use the opt-in, authenticated Issue #22 route.

## Local configuration

Build in `engine/` with `npm ci` and `npm run build`. After private-route authorization, start the runtime with `npm run start:fixture -- <local configuration file>`. Keep the configuration, database and any installation mapping outside Git. Use one coordinator per database file.

The configuration is a strict JSON object with `listen_port`, `database_file`, `auth`, and optional `audit_tool_status`. Audit output contains tool names and result statuses. The auth object supplies the accepted Auth0 `issuer`, `audience`, `public_origin`, `authorization_endpoint`, `token_endpoint`, `browser_client_id`, allowlisted `subjects`, and public `jwks`. If required by the existing browser client, `client_secret_env` names the environment variable holding its secret. Use the exact approved control origin and callback path `/oauth/callback`. The login and consent entry points are `/login` and `/session`. The MCP endpoint is `/mcp` and advertises protected-resource metadata.

The fixture uses the previously scoped probe grants where their semantics match. `probe:import` redeems a fixture launch consent, `probe:read` reads projections or retrieves the browser control link, and `probe:stage` and `probe:commit` authorize the corresponding tool operations. Auth0 access never supplies Editor authority. All fixture directive commits require the exact independently confirmed browser candidate. The underlying browser authority also retains the #17 lease contract.

Use `/mcp` without query parameters. Authenticated MCP POSTs with query parameters return HTTP 400 `QUERY_NOT_SUPPORTED`. Requests exceeding the body limit return HTTP 413 `REQUEST_LIMIT`.

## State and replay

The browser creates a short-lived launch handle. Once redeemed it remains mapped to the same owner and fixture session. The private draft base has a review revision but no active head, clocks, or pending input visible to the player. Initial compilation records are inactive. The browser selects against the full digest and approves the resulting exact diff. The normal transaction publishes the first active head and receipt together.

An initial directive that contains only one-time assignments advances the world revision and retains policy revision 0. The exact browser approval and durable receipt still apply. Initial activation that adds a protection, generation rule, preference, or unresolved policy record updates the policy snapshot.

The v2 SQLite migration retains existing v1 history. It adds the fixture draft and control records and durable candidate/diff bindings. Old kernel receipts remain available to their existing callers. V1 rows lack the new exact MCP replay binding. A fixture retry binds the original target and action, candidate, and digest. Receipt recovery runs before any live-head or grant check. The tool applies current visibility when projecting stored receipts. In Play, an owner-only receipt retains the recovery metadata and withholds content. The same projection applies to history, exact inspection, prepare replay, and commit replay. An authenticated Editor view may read the full receipt. Restart clears active Editor authority and retires uncommitted Editor stages. Re-establish authority with a new browser-recorded request when needed.

The additive v3 upgrade retains prior checkpoints and receipts. It adds `checkpoint_links` for ancestry, `saved_sessions` for private saves, and `recovery_requests` for restore approval and durable request outcomes. See the [restore runbook](issue-21-restore-runbook.md) for compatibility and restart behavior.

Fixture data and authorized source text may travel to the ChatGPT model during a trial. The local database retains source and receipt history for verification. Remove the operator-owned store after the agreed retention period. That removal concerns the local store. ChatGPT retains chat according to the account's settings. Combined save and restore use the same private store. For browser-based portable export and supported raw Z5 upload, see the [private transfer runbook](issue-22-private-transfers.md).


## D18 presentation and fidelity

`get_turn_context` and inspection context expose `presentation.show_original_alongside`, a per-owner/per-branch setting defaulting to `false`. Read/write asymmetry is intentional: `context.presentation.show_original_alongside` is readable on any branch, while writes (`POST /presentation-preference` on `/private-session`) are restricted to eligible private-Z5 beta Modified branches. It is presentation metadata, not a world edit, checkpoint, or portable save. Original always prints native output. Modified defaults to a checked blended Adventure section; when the preference is enabled, also print the same committed turn's native output verbatim in a separate Original game output section. Host notes are separate.

The `inspect_session` `transcript` selector and the authenticated `/private-session/transcript` page return committed active-lineage player-visible turns in chronological order. Supported query parameters are `from_revision` (default `0`), `output_offset` (default `0`), `limit` (`1`–`64`, default `32`), and `include_opening` (default `true`). When `include_opening` is true and `from_revision` is `0`, the response prepends an opening pseudo-entry (`revision: 0`, `request_id: null`, `kind: "opening"`) derived from the lineage root checkpoint's opening output; draft sessions return only that opening pseudo-entry (or an empty list if `include_opening` is false or `from_revision > 0`). Every transcript page is strictly bounded to at most 64 entries and 32 KiB UTF-8 serialized size. When a single entry exceeds the 32 KiB cap, the page slices its `native_output` on Unicode code-point boundaries with `partial: true`, `truncated: true`, `next_from_revision`, and `next_output_offset` so callers can paginate verbatim without skipping content. If stored receipts fail schema parsing, `lineageTranscript` skips them gracefully and reports `skipped_malformed` rather than failing the whole read.

Durable receipts and portable saves add an optional `input` string (up to 32,000 characters) under unchanged schema version `"1.0.0"` as a strictly additive, backward-compatible field: historical v1.0.0 receipts without `input` remain valid, and `lineageTranscript` classifies legacy native receipts with omitted `input` as `kind: "native"` rather than `remix_only`.

A separate host fidelity pass compares its draft with the native output, receipt, and permitted remix context. The narration selector verifies only submitted representable claims; it is not a complete semantic verifier and does not detect unsubmitted omissions. When evidence or fidelity is materially uncertain, use exact native output and separately identified supported remix facts. Actual host obedience and clue preservation require live testing.
