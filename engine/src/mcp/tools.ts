import { z } from "zod";
import { HeadExpectation } from "../contracts.ts";
import { restoreResult, saveId, saveResult } from "../fixture/recovery-contracts.ts";
import { adventurePlayAction, compilerView, digest, fixtureContext, freestyleSelection, freestyleStep, isEditorAction, opaque, preparedAction, publicHead, receiptView, requestAction, requestId,
  sessionRef, target } from "../fixture/session-contracts.ts";
import { contextEntity, ContextMemory, contextLimits, FactSelection, inspectionQuery, NarrationCheck, NativeInspection,
  NativeTranscript, ReadExplanation } from "../fixture/read-contracts.ts";
import type { Failure, Result } from "../ports.ts";
import { failure, ok } from "../turn/contracts.ts";
import type { TurnService } from "../turn/service.ts";
import { GenericRemixDiffPreview } from "../turn/generic-remix-contracts.ts";
import { parserDiagnosticResult, parserDiagnosticWord } from "../turn/parser-diagnostic.ts";
import { uploadCancelInput, uploadChunkInput, uploadComplete, uploadFinishInput,
  uploadProgress, uploadStatusInput } from "./inline-z5-upload.ts";
import type { inlineZ5Upload } from "./inline-z5-upload.ts";

export const scopes = { read: "probe:read", launch: "probe:import", stage: "probe:stage", commit: "probe:commit" } as const;
export type Principal = { owner: z.infer<typeof HeadExpectation.shape.owner_id>; scopes: ReadonlySet<string> };
const version = z.literal("1.0.0");
const ref = sessionRef.extend({ version });
const readOptions = { expected_head: publicHead.optional(), focus_entity_id: contextEntity.optional() };
const contextInput = ref.extend({ ...readOptions, request_id: requestId.optional(), source_ref: opaque("source").optional(),
  purpose: z.enum(["default", "native_vocabulary"]).optional() });
const controlInput = ref.extend({ request_id: requestId, mode: z.enum(["PLAY", "EDITOR"]) });
const failureView = z.strictObject({
  version,
  status: z.enum(["VALIDATION_FAILED", "NEEDS_CLARIFICATION", "NEEDS_APPROVAL", "STALE_REVISION", "POLICY_CONFLICT",
    "CAPABILITY_MISSING", "ABORTED", "INSUFFICIENT_SCOPE"]),
  message: z.string(), retry: z.enum(["none", "same_request", "refresh"]),
  subtype: z.literal("IDEMPOTENCY_CONFLICT").optional(), why: ReadExplanation.optional(),
});
const view = z.strictObject({ status: z.literal("CONTEXT"), context: fixtureContext, compiler: compilerView.optional() });
const approvalLink = z.string().url();
const restoreControl = z.strictObject({ status: z.literal("NEEDS_BROWSER_CONTROL"), control_url: approvalLink });
const openingPreview = z.strictObject({
  prior: z.strictObject({ name: z.string().optional(), description: z.string().optional() }).nullable(),
  proposed: z.strictObject({ name: z.string().optional(), description: z.string().optional() }),
});
const candidatePreview = z.strictObject({
  route: z.enum(["native", "remix", "bridged"]), time: z.enum(["none", "native", "overlay"]),
  operations: z.array(z.string()).max(32),
  assignments: z.array(z.strictObject({ entity_id: z.string(), field: z.string(), value: z.string() })).max(32),
  rule_ids: z.array(z.string()).max(512),
  opening_presentation: openingPreview.optional(),
  generic_remix: GenericRemixDiffPreview.optional(),
});
const prepared = z.strictObject({ status: z.literal("PREPARED"), candidate_id: opaque("candidate"), diff_digest: digest,
  proposal_digest: digest, expires_at: z.iso.datetime(), preview: candidatePreview, approval_url: approvalLink.optional() });
const inactive = z.strictObject({ status: z.literal("INACTIVE"), proposal_digest: digest, subset_url: approvalLink,
  clauses: z.array(z.strictObject({ id: z.string(), quote: z.string(), status: z.enum(["supported", "unresolved", "excluded"]),
    requires: z.array(z.string()) })).max(512) });
const committed = z.strictObject({ status: z.literal("COMMITTED"), receipt: receiptView });
const inspection = z.strictObject({ status: z.literal("INSPECTION"), context: fixtureContext,
  receipts: z.array(receiptView).max(contextLimits.recent), receipt_on_active_lineage: z.boolean().optional(),
  fact: FactSelection.optional(), rule: fixtureContext.shape.rules.element.optional(),
  memories: z.array(ContextMemory).max(contextLimits.memories).optional(), narration: NarrationCheck.optional(),
  transcript_url: z.url().optional().describe("Owner-authenticated, server-rendered exact transcript for the requested slice. Link to this view."),
  native_inspection: NativeInspection.optional(), transcript: NativeTranscript.optional() });

function route<T extends z.ZodObject, V extends z.ZodType>(
  input: T, output: V, scope: string | readonly string[], description: string, write: boolean, destructive: boolean,
  run: (principal: Principal, args: z.output<T>) => Result<z.input<V>> | Promise<Result<z.input<V>>>,
  ui?: { resourceUri?: string; visibility?: ("app" | "model")[]; resultMetadata?: (who: Principal) => Record<string, unknown> },
) {
  return { input, output: z.strictObject({ version, result: z.union([output, failureView.omit({ version: true })]) }),
    requiredScopes: typeof scope === "string" ? [scope] : [...scope], description, write, destructive, ui,
    run(principal: Principal, raw: unknown) {
      const args = input.safeParse(raw);
      return args.success ? run(principal, args.data) : failure("VALIDATION_FAILED", "Tool arguments failed schema validation.");
    },
  };
}

const unavailable = () => failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");

const scoped = (principal: Principal, { session_id, branch_id }: z.infer<typeof sessionRef>) =>
  ({ owner_id: principal.owner, session_id, branch_id });
const committedView = (receipt: z.infer<typeof receiptView>) => ({ status: "COMMITTED" as const, receipt });
const playIntent = "Submit only a playable action the player actually authorized. In Play, refuse requests to rewrite native scenery, " +
  "exits, or rules when the current capabilities cannot perform the requested edit. Do not try an editor request as a parser command. " +
  "If a required action is unsupported or did not succeed, stop before any follow-up tool call or consent request. " +
  "Crossing a doorway after changing its destination requires that change to succeed. Ask before using the unchanged exit. " +
  "COMMITTED records the attempt. Check the observed outcome before continuing.";
const playPresentation = "In Modified, present one grounded in-fiction scene first, blending visible native and committed remix details. " +
  "When presentation.show_original_alongside is true, add a separate link for that turn after the scene. " +
  "Keep tool status and receipt verification out of the player response.";
const exactPresentation = "For an exact original transcript, call inspect_session with kind='transcript' and link its transcript_url. " +
  "Do not retype the chunks into a chat code block or label generated text exact.";
const rawPlan = z.object({
  route: candidatePreview.shape.route, time: candidatePreview.shape.time,
  operations: z.array(z.object({ operation: z.object({ kind: z.string() }).passthrough() })).max(32),
  amendment: z.object({ active_rules: z.array(z.object({ id: z.string() })).max(512) }).nullable(),
});

function previewOf(diff: string, editor: boolean) {
  const decoded: unknown = JSON.parse(diff);
  const diffMeta = editor
    ? z.object({ preview: rawPlan, opening_presentation: openingPreview.optional(), generic_remix: GenericRemixDiffPreview.optional() }).parse(decoded)
    : undefined;
  const plan = diffMeta ? diffMeta.preview : rawPlan.parse(decoded);
  const opening = diffMeta?.opening_presentation;
  const genericRemix = diffMeta?.generic_remix;
  const assign = z.object({ entity_id: z.string(), field: z.string(), value: z.string() });
  return candidatePreview.parse({ route: plan.route, time: plan.time,
    operations: plan.operations.map(({ operation }) => operation.kind),
    assignments: plan.operations.flatMap(({ operation }) => operation.kind === "remix.assign" ? [assign.parse(operation)] : []),
    rule_ids: plan.amendment?.active_rules.map(({ id }) => id) ?? [],
    ...(opening ? { opening_presentation: opening } : {}),
    ...(genericRemix ? { generic_remix: genericRemix } : {}),
  });
}

export function fixtureTools(service: TurnService, origin: string, browserAvailable: boolean,
  inline?: ReturnType<typeof inlineZ5Upload> & { resourceUri: string }) {
  const browserUrl = (path: string, query?: Record<string, string>) => {
    const url = new URL(path, origin);
    if (query) url.search = new URLSearchParams(query).toString();
    return url.toString();
  };
  const appOnly = { visibility: ["app" as const] };
  return {
    ...(inline ? {
      open_z5_picker: route(z.strictObject({ version }),
        z.strictObject({ status: z.literal("PICKER_OPEN"), message: z.string(), browser_url: approvalLink }),
        scopes.launch, "Show the private Z5 picker when the player wants to upload a local story.", false, false,
        () => ok({ status: "PICKER_OPEN" as const,
          message: "This result includes the inline Import a Z5 story card when supported by the host. Always show browser_url as a clickable fallback link so the player can upload in their signed-in browser if the card is not displayed.",
          browser_url: browserUrl("/private-story") }),
        { resourceUri: inline.resourceUri, visibility: ["model"], resultMetadata: (who) => {
          const capability = inline.issue(who.owner);
          return capability ? { upload_capability: capability } : {};
        } }),
      append_z5_chunk: route(uploadChunkInput.extend({ version }), uploadProgress,
        scopes.launch, "Receive one bounded segment from the inline story picker.", true, false,
        (who, args) => inline.append(who.owner, args), appOnly),
      finish_z5_upload: route(uploadFinishInput.extend({ version }), uploadComplete,
        scopes.launch, "Open the story approved in the inline picker.", true, false,
        (who, args) => inline.finish(who.owner, args), appOnly),
      cancel_z5_upload: route(uploadCancelInput.extend({ version }), z.strictObject({ status: z.literal("UPLOAD_CANCELLED") }),
        scopes.launch, "Discard an unfinished inline upload.", true, false,
        (who, args) => inline.cancel(who.owner, args), appOnly),
      get_z5_upload_status: route(uploadStatusInput.extend({ version }), z.union([uploadProgress, uploadComplete]),
        scopes.launch, "Recover the result of the owner's inline story upload.", false, false,
        (who, args) => inline.status(who.owner, args), appOnly),
    } : {}),
    open_story_session: route(z.strictObject({ version, launch_handle: opaque("launch") }), view, scopes.launch,
      service.privateStories
        ? "Open with an owner-approved browser launch handle. Private story handles are single-use. Bundled fixture handles can reopen their existing session."
        : "Open the configured bundled fixture with an owner-approved browser launch handle. Repeat the same handle to recover the same session.",
      true, false, async (who, args) => {
        const result = await service.openFixture(who.owner, args.launch_handle);
        return result.ok ? ok({ status: "CONTEXT" as const, context: result.value }) : result;
      }),
    get_turn_context: route(contextInput, view, scopes.read,
      "Read the bounded active scene, generic room inspection, and witnessed context. Supply expected_head to require the exact revision. " +
      "In Editor, purpose='native_vocabulary' exposes Z5 dictionary words that may contain spoilers. Withheld object lists mean visibility is unknown. " +
      playIntent + " " + playPresentation + " " + exactPresentation,
      false, false, (who, args) => {
        const access = scoped(who, args);
        if (!args.source_ref) {
          const result = service.readFixture(access, args.request_id, args);
          return result.ok ? ok({ status: "CONTEXT" as const, context: result.value }) : result;
        }
        const result = service.fixtureCompilerContext(access, args.source_ref, args);
        return result.ok ? ok({ status: "CONTEXT" as const, ...result.value }) : result;
      }),
    set_input_mode: route(controlInput, z.strictObject({ status: z.literal("NEEDS_BROWSER_CONTROL"), control_url: approvalLink,
      current_mode: z.enum(["PLAY", "EDITOR"]), requested_mode: z.enum(["PLAY", "EDITOR"]) }), scopes.read,
    "Get a link to independent browser mode, source, and approval controls. This call cannot issue a mode or lease.",
    false, false, (who, args) => {
      const result = service.readFixture(scoped(who, args));
      if (!result.ok) return result;
      if (!browserAvailable) return unavailable();
      return ok({ status: "NEEDS_BROWSER_CONTROL" as const, current_mode: result.value.mode, requested_mode: args.mode,
        control_url: result.value.adventure
          ? browserUrl("/private-session", { session_id: args.session_id, branch_id: args.branch_id })
          : browserUrl("/fixture-control", { session_id: args.session_id, branch_id: args.branch_id, request_id: args.request_id }) });
    }),
    prepare_turn: route(z.strictObject({ version, target, action: preparedAction }),
      z.discriminatedUnion("status", [prepared, inactive, committed]),
      scopes.stage, "Stage a typed fixture turn or compile an inactive browser-recorded directive. Preparation never activates a draft. " +
      "For a location addition, omit holder. For a Play action: " + playIntent,
      true, false, (who, args) => {
        const result = service.prepareFixture(scoped(who, args.target), args.target, args.action, browserAvailable);
        if (!result.ok) return result;
        const value = result.value;
        if (value.kind === "committed") return ok(committedView(service.viewFixtureReceipt(value.record)));
        if (value.kind === "inactive" && args.action.kind === "directive") {
          return ok({ status: "INACTIVE" as const, proposal_digest: value.proposal.digest,
            subset_url: browserUrl("/fixture-subset", { id: args.action.source_ref }),
            clauses: value.proposal.clauses.map(({ id, quote, status, requires }) => ({ id, quote, status, requires })) });
        }
        if (value.kind !== "prepared") return failure("VALIDATION_FAILED", "Invalid fixture preparation.");
        const { candidate_id, proposal_digest, expires_at } = value.handle;
        const editorAction = isEditorAction(args.action);
        return ok({ status: "PREPARED" as const, candidate_id, proposal_digest, expires_at, diff_digest: value.diff_digest,
          preview: previewOf(value.diff, editorAction),
          ...(editorAction ? { approval_url: browserUrl("/candidate", { id: candidate_id }) } : {}) });
      }),
    commit_turn: route(z.strictObject({ version, target, action: requestAction, candidate_id: opaque("candidate"), diff_digest: digest }),
      committed, scopes.commit, "Commit the exact staged fixture candidate. Retry with all original fields to recover a durable receipt.",
      true, true, async (who, args) => {
        const result = await service.commitFixture(scoped(who, args.target), args.target, args.action,
          args.candidate_id, args.diff_digest, browserAvailable);
        return result.ok ? ok(committedView(service.viewFixtureReceipt(result.value))) : result;
      }),
    ...(service.privateZ5Beta ? {
      play_adventure_turn: route(z.strictObject({ version, target, action: adventurePlayAction }), committed, [scopes.stage, scopes.commit],
        "Play one bounded native or overlay action. " + playIntent + " " + playPresentation + " " + exactPresentation, true, false,
        async (who, args) => {
          const result = await service.playBeta(scoped(who, args.target), args.target, args.action);
          return result.ok ? ok(committedView(service.viewFixtureReceipt(result.value))) : result;
        }),
      probe_freestyle_parser: route(freestyleSelection.extend({ version, expected_head: publicHead, word: parserDiagnosticWord }),
        parserDiagnosticResult, [scopes.read, scopes.stage],
        "Run one word in a disposable copy of the qualified Modified Freestyle fixture only when the player requests a parser diagnostic. " +
        "The result is a classification, never a committed turn or a dependency receipt. No speculative transcript is returned. " +
        "An inconclusive result establishes no outcome. Ask before taking any separately authorized Play action.", false, false,
        (who, { expected_head, selection_id, word }) => service.probeFreestyleParser(scoped(who, expected_head), expected_head, selection_id, word)),
      play_freestyle_step: route(freestyleSelection.extend({ version, target, step: freestyleStep }), committed, [scopes.stage, scopes.commit],
        "Play one action in selected Modified Freestyle. Use a dependent step only with its explicit required outcome on the current committed receipt. " +
        "For a player request matching an approved generic_remix.scene_features entry, use a standalone remix.interact feature with that ID and no proposed effects. " +
        "Stop on an unconfirmed condition and report the observed result. Never retry a stopped dependency as a standalone action. " + playPresentation + " " + exactPresentation,
        true, false, async (who, { target, step, selection_id }) => {
          const guard = step.kind === "dependent" ? { selection_id, requires: step.requires } : { selection_id };
          const result = await service.playBeta(scoped(who, target), target, step.action, guard);
          return result.ok ? ok(committedView(service.viewFixtureReceipt(result.value, false))) : result;
        }),
    } : {}),
    inspect_session: route(ref.extend({ ...readOptions, query: inspectionQuery }), inspection, scopes.read,
      "Inspect authorized facts, rules, knowledge, native objects, receipts, or the exact ordered native transcript (kind='transcript'). " +
        exactPresentation + " " +
        "For one committed turn use its positive from_revision, limit 1, and include_opening false. The link is provided only when that turn is present. " +
        "Native object inspection requires the current expected_head. Check narration against an exact committed receipt. Reads cost no game time.",
      false, false, (who, args) => {
        const { query, session_id, branch_id } = args;
        const result = service.inspectFixture(scoped(who, args), query, args);
        if (!result.ok) return result;
        const transcript = result.value.transcript;
        const entry = transcript?.entries[0];
        const exactRevision = query.kind === "transcript" && query.limit === 1 && query.include_opening === false &&
          query.from_revision !== undefined && query.from_revision > 0
          ? query.from_revision : undefined;
        const exactTurn = exactRevision !== undefined && entry?.revision === exactRevision && entry.request_id !== null
          ? { generation_id: entry.generation_id, request_id: entry.request_id } : undefined;
        const link = browserAvailable && service.privateStories && query.kind === "transcript" && transcript &&
          (exactRevision === undefined || exactTurn)
          ? browserUrl("/private-session/transcript", {
            session_id, branch_id, limit: String(query.limit ?? 32),
            ...(query.from_revision === undefined ? {} : { from_revision: String(query.from_revision) }),
            ...(query.input_offset === undefined ? {} : { input_offset: String(query.input_offset) }),
            ...(query.output_offset === undefined ? {} : { output_offset: String(query.output_offset) }),
            ...(query.include_opening === undefined ? {} : { include_opening: String(query.include_opening) }),
            ...exactTurn,
          }) : undefined;
        return ok({ status: "INSPECTION" as const, ...result.value, ...(link ? { transcript_url: link } : {}) });
      }),
    save_session: route(z.strictObject({ version, target }), saveResult, scopes.commit,
      "Save the active combined fixture head privately. Keep the returned save ID.", true, false,
      (who, args) => service.recovery.save(who.owner, args.target)),
    restore_session: route(z.strictObject({ version, target, save_id: saveId }),
      z.union([restoreControl, restoreResult]), scopes.commit,
      "For a private Z5 beta adventure, direct the owner to Load on the signed-in adventure page and then refresh context. " +
      "For a legacy fixture, confirm the restore in the browser and retry the exact same arguments to recover the result.",
      true, true, async (who, args) => {
        if (service.isBetaVersion(scoped(who, args.target))) {
          if (!browserAvailable) return unavailable();
          return ok({ status: "NEEDS_BROWSER_CONTROL" as const, control_url: browserUrl("/private-session",
            { session_id: args.target.session_id, branch_id: args.target.branch_id }) });
        }
        const result = await service.recovery.restore(who.owner, args.target, args.save_id, browserAvailable);
        if (!result.ok) return result;
        if (result.value.status === "RESTORED") return ok(result.value);
        return ok({ status: "NEEDS_BROWSER_CONTROL" as const,
          control_url: browserUrl("/fixture-restore", { id: result.value.id }) });
      }),
  };
}

export function toolFailure({ status, message, retry, subtype, why }: Failure) {
  const explanation = why ?? (["POLICY_CONFLICT", "CAPABILITY_MISSING", "STALE_REVISION"].includes(status)
    ? { code: status.toLowerCase(), rule_ids: [], capability_ids: [], evidence_ids: [] } : undefined);
  return failureView.omit({ version: true }).parse({ status, message, retry, ...(subtype ? { subtype } : {}),
    ...(explanation ? { why: explanation } : {}) });
}

export function insufficientScope() {
  return failureView.omit({ version: true }).parse({ status: "INSUFFICIENT_SCOPE", message: "This operation requires additional access.", retry: "none" });
}
