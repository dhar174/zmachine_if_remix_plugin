import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { adventurePlayAction, capture, compilationRecord, compilerView, fixtureContext, freestylePrerequisite, freestyleSelection,
  isEditorAction, launchRecord, playStyle, preparedAction, publicHead,
  receiptView, requestAction, sessionRef, sourceRecord, subset, target } from "../fixture/session-contracts.ts";
import { fixtureGuards, fixtureImage, fixtureNativeWrite, fixtureRoom, fixtureStory, rulesFixtureImage } from "../fixture/synthetic-world.ts";
import type { FixtureProfile } from "../fixture/synthetic-world.ts";
import { activeRules, buildRetrieval, FixtureContextIndex, publicReference, recentKnowledge, redactPlayerWarnings, readSources, ruleSummary, selectFact,
  visibleRules } from "../fixture/context.ts";
import { checkNarration, committedInteraction, groundedReceipt } from "../fixture/narration.ts";
import { contextLimits } from "../fixture/read-contracts.ts";
import { pedestalOperation, pedestalPolicy } from "../fixture/pedestal-actions.ts";
import type { ContextMemory, FactSelection, inspectionQuery, NarrationCheck, NativeInspection, NativeTranscript } from "../fixture/read-contracts.ts";
import { OfferAccept } from "../world/rule-contracts.ts";
import { offerEligible } from "../world/rule-state.ts";
import { activeFact, remixStateRef } from "../world/model.ts";
import { heidiStory, isNativeStory, nativePayload, nativeStory, storyBytes, validateStoryBytes } from "../native/checkpoint.ts";
import { createNativeFixtureExecutor, nativeContext, openNativeFixture } from "../native/executor.ts";
import { inspectFixtureObjects, lookupFixtureCapability } from "../native/inspector.ts";
import { genericAdmission, genericCovered, genericView, isGenericNative } from "../native/generic.ts";
import { coveredInput } from "../native/profiles.ts";
import { compileDirective, selectDirectiveSubset } from "../policy/directive-compiler.ts";
import type { CompilationProposal, ModelInterpretation, SupportedSubsetSelection } from "../policy/directive-contracts.ts";
import type { BrowserSessions } from "../mcp/auth.ts";
import { Authority } from "../auth/authority.ts";
import type { Permit } from "../auth/authority.ts";
import { CandidateHandle, HeadExpectation, RequestIdentity, TurnEnvelope as CoreTurnEnvelope, canonicalDigest, canonicalJson } from "../contracts.ts";
import type { Failure, Result } from "../ports.ts";
import { CompilationInput } from "../policy/directive-contracts.ts";
import { ResolverProposal } from "../policy/resolver-contracts.ts";
import type { EffectPlan, Resolution, ResolverSnapshot } from "../policy/resolver-contracts.ts";
import { DurableReceipt, TurnImage, conflict, failure, invalid, limits, ok, stale } from "./contracts.ts";
import type { Access, FaultPoint, Stage, TurnExecutor } from "./contracts.ts";
import { turnBudget } from "./limits.ts";
import { classifyParserDiagnostic, hasParserDiagnostic, parserDiagnosticPlan, parserDiagnosticWord } from "./parser-diagnostic.ts";
import { canPinSpoolThread, isSpoolThreadAction, releaseSpoolThreadAfterNative, spoolThread, spoolThreadFact } from "./spool-thread.ts";
import type { TurnBudget } from "./limits.ts";
import { buildImage, executeBridge, executeGenericRemix, executeOpeningPresentation, executeWorld, genericOpeningView, isGenericOpeningActive, jsonEvent, supported, validateImage } from "./execution.ts";
import { OpeningPresentationAction, mergeOpeningPresentation, openingPresentationCapability, openingPresentationContext, openingPresentationEffects } from "./presentation-contracts.ts";
import { GenericRemixPlanningSnapshot, RemixEntityAction, RemixFactAction, RemixInteractAction, RemixNavigateAction,
  RemixRuleAction, ScenePresentationAction, isGenericRemixAction, isGenericRemixEditorAction } from "./generic-remix-contracts.ts";
import { interactionAnchorDigest, interactionEffects, isInteractiveRemix, planGenericRemixInteraction } from "./generic-remix-interactions.ts";
import { persistedTransitionValid } from "../world/history.ts";
import { advanceGenericRemixOnNativePlay, applyGenericRemixTransition, genericRemixEffects,
  projectGenericRemixContext, resolveCurrentAnchor } from "./generic-remix.ts";
import { canInspectVisibleAliasFixture, defaultNativeInspectionProvider, extractQuetzalUmem, genericRoomTracking,
  indexZ5Story, inspectVisibleAliasFixture, qualifyGenericRoomInspection, verifiedInformSynonyms, Z5StoryIndexCache } from "./z5-inspector.ts";
import type { GenericNativeInspection, NativeInspectionProvider, RetainedStoryProfile, StoryProfilePublication, Z5StoryIndex } from "./z5-inspector.ts";
import { NativeRelocation, NativeRelocationEvent, relocationCapability } from "../native/relocation-contract.ts";
import { brassKeyRelocation, observeRelocation, relocationCoverage, relocationDeclaredEffects, nativeInventoryPlanningEntities } from "../native/relocation.ts";
import { BridgeAction, isBridgeAction, pedestalAnchor, pedestalCapability } from "./bridge-contracts.ts";
import { atPedestal, bridgeContext, bridgeReceipt, publicBridge } from "./extension-bridge.ts";
import { worldInspection } from "../world/projection.ts";
import { SQLiteTurns, branchKey, buildTranscriptPage } from "./sqlite-turns.ts";
import type { TurnStore } from "./sqlite-turns.ts";
import { saveId } from "../fixture/recovery-contracts.ts";
import { FixtureRecovery } from "../fixture/recovery.ts";
import { decodePortable, encodePortable, relocatePortable } from "../fixture/portable-session.ts";
import type { UploadPurpose } from "../fixture/portable-session.ts";

const freestyleGuard = freestyleSelection.extend({ requires: freestylePrerequisite.optional() });
type FreestyleGuard = z.infer<typeof freestyleGuard>;
const playStyleRecord = z.strictObject({ style: playStyle, revision: z.uuid() });

const TurnEnvelope = CoreTurnEnvelope.extend({
  input: z.union([CoreTurnEnvelope.shape.input, OfferAccept, BridgeAction, NativeRelocation, OpeningPresentationAction,
    ScenePresentationAction, RemixEntityAction, RemixFactAction, RemixRuleAction, RemixNavigateAction, RemixInteractAction]),
  fixture_action_digest: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
  freestyle: freestyleGuard.optional(),
});
type TurnEnvelope = z.infer<typeof TurnEnvelope>;
type FixtureRead = { expected_head?: z.infer<typeof publicHead> | undefined; focus_entity_id?: string | undefined;
  purpose?: "default" | "native_vocabulary" | undefined };
type InspectionQuery = z.infer<typeof inspectionQuery>;
type FixtureInspection = { context: z.infer<typeof fixtureContext>; receipts: z.infer<typeof receiptView>[];
  receipt_on_active_lineage?: boolean; fact?: z.infer<typeof FactSelection>; rule?: z.infer<typeof fixtureContext>["rules"][number];
  memories?: z.infer<typeof ContextMemory>[]; narration?: z.infer<typeof NarrationCheck>;
  native_inspection?: z.infer<typeof NativeInspection>; transcript?: z.infer<typeof NativeTranscript> };
const fixtureCapability = "capability:fixture";
const nativeInspectionCapability = "capability:fixture-visible-object-inspection";
const fixtureSynonymCheckpoint = z.object({ payload: z.object({ quetzalB64: z.string() }) });
const nativeInputCapability = (kind: "line" | "character") => "capability:z5-" + kind;
const missingCapability = (message: string, code: string, capability: string) =>
  withWhy(failure("CAPABILITY_MISSING", message), { code, rule_ids: [], capability_ids: [capability], evidence_ids: [] });
const nativePaused = (kind: "line" | "character") => missingCapability(
  "Native input is paused in the extension. Use the pedestal passage to return.", "native_paused", nativeInputCapability(kind));
type Head = ReturnType<typeof expected>;
type Prepared = { kind: "prepared"; handle: CandidateHandle; diff: string; diff_digest: string };
type Preparation = Prepared | { kind: "committed"; record: DurableReceipt } |
  { kind: "inspection"; facts: readonly string[]; time_cost: 0 };
type GenericRemixAnchor = Pick<GenericRemixPlanningSnapshot, "location_scope" | "anchor_id" | "persists_on_revisit" | "native_room_name">;
type Work = { image: TurnImage; stage: Stage; plan: EffectPlan; claim: string; draft: boolean; permit: Permit | undefined;
  genericRemixAnchor?: GenericRemixAnchor | undefined; storyBytes?: Buffer | undefined };
const isGenericDraftEditorProposal = (image: TurnImage, proposal: ResolverProposal) =>
  isGenericNative(image.checkpoint) && !proposal.amendment && proposal.operations.length === 1 &&
  (proposal.operations[0]?.kind === "presentation.opening" || isGenericRemixEditorAction(proposal.operations[0]!));
type Commit = Result<DurableReceipt>;
type BrowserOperations = Pick<Authority, "display" | "confirm" | "control" | "issueLease" | "revokeCandidate" | "revokeLease">;

function withWhy({ error }: Extract<Result<never>, { ok: false }>, why: NonNullable<Failure["why"]>): Extract<Result<never>, { ok: false }> {
  return { ok: false, error: { ...error, why } };
}

function expected(item: HeadExpectation): HeadExpectation {
  const { owner_id, session_id, branch_id, generation_id, expected_revision, expected_policy_revision } = item;
  return { owner_id, session_id, branch_id, generation_id, expected_revision, expected_policy_revision };
}
function requestKey(item: RequestIdentity) {
  return canonicalJson(RequestIdentity.parse({
    owner_id: item.owner_id, session_id: item.session_id, branch_id: item.branch_id,
    generation_id: item.generation_id, request_id: item.request_id,
  }));
}
function validateAccess(access: Access, raw: unknown) {
  const envelope = TurnEnvelope.safeParse(raw);
  return envelope.success && branchKey(access) === branchKey(envelope.data) ? envelope.data : null;
}
function candidateView(stage: Stage): Prepared {
  return { kind: "prepared", handle: stage.handle, diff: stage.diff, diff_digest: stage.diff_digest };
}
class RejectPublication extends Error {
  readonly result: Extract<Result<never>, { ok: false }>;
  constructor(result: Extract<Result<never>, { ok: false }>) { super(result.error.message); this.result = result; }
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const timedOut = () => failure("ABORTED", "The candidate was cancelled or exceeded its deadline.", "same_request");
const expiredEditor = () => failure("NEEDS_APPROVAL", "The Editor candidate expired or was invalidated. Prepare a fresh request.");
const restagePlay = () => failure("ABORTED", "The Play candidate is no longer available. Prepare the identical request again.", "refresh");
const cancelled = () => failure("ABORTED", "The candidate was cancelled. Prepare a fresh request.");
const freestyleStopped = () =>
  failure("NEEDS_CLARIFICATION", "The required result is not confirmed by the current committed Play receipt. The dependent action did not run.");
const unavailable =() => failure("ABORTED", "Turn storage or execution is unavailable. Retry the same request to check its receipt.", "same_request");

/** Application boundary. Access and compiler context come from the authenticated coordinator. */
export class TurnService {
  private readonly store: TurnStore;
  private readonly authority: Authority;
  private readonly contextIndex = new FixtureContextIndex();
  private readonly inFlight = new Map<string, {
    digest: string; candidate: string; diff: string; promise: Promise<Commit>;
    abort: AbortController; cancelled: boolean;
  }>();
  private parserDiagnosticActive = false;
  private inTransaction = false;
  private pendingStoryProfiles: Map<string, () => void> | undefined;
  readonly browser: BrowserOperations;
  readonly fixtureProfile: FixtureProfile;
  readonly recovery: FixtureRecovery;
  readonly privateStories: boolean;
  readonly heidiTrial: boolean;
  readonly privateZ5Beta: boolean;
  readonly betaBrowserSessions: BrowserSessions;
  private readonly transferKey: Buffer | undefined;

  private readonly executor: TurnExecutor;
  private readonly clock: () => number;
  private readonly monotonicClock: (() => number) | undefined;
  private readonly fault: (point: FaultPoint) => void;
  private readonly inspector: NativeInspectionProvider;
  private readonly storyIndexes = new Z5StoryIndexCache();
  constructor(storage: string | TurnStore, executor: TurnExecutor,
    clock: () => number = Date.now, fault: (point: FaultPoint) => void = () => {},
    fixtureProfile: FixtureProfile = "synthetic", privateFiles?: { key: Buffer; heidiTrial?: boolean; privateZ5Beta?: boolean },
    monotonicClock?: () => number, inspector: NativeInspectionProvider = defaultNativeInspectionProvider) {
    if (privateFiles && (fixtureProfile !== "native-z5" || privateFiles.key.length !== 32)) {
      throw new Error("Private transfers require the native profile and a 32-byte key.");
    }
    this.fixtureProfile = fixtureProfile;
    this.privateStories = privateFiles !== undefined;
    this.heidiTrial = privateFiles?.heidiTrial ?? false;
    this.privateZ5Beta = privateFiles?.privateZ5Beta ?? false;
    this.transferKey = privateFiles ? Buffer.from(privateFiles.key) : undefined;
    this.clock = clock;
    this.monotonicClock = monotonicClock;
    this.fault = fault;
    this.inspector = inspector;
    this.store = typeof storage === "string" ? new SQLiteTurns(storage) : storage;
    this.executor = this.privateStories ? createNativeFixtureExecutor((scope) => this.store.storyFor(scope)) : executor;
    this.authority = new Authority(clock, this.store.authority);
    this.betaBrowserSessions = {
      get: (id) => this.privateZ5Beta ? this.store.transaction(() => this.store.betaBrowserSession(id)) : undefined,
      add: (id, { owner, csrf, until }, now) => this.privateZ5Beta &&
        this.store.transaction(() => this.store.addBetaBrowserSession(id, owner, csrf, until, now)),
    };
    this.recovery = new FixtureRecovery(this.store, this.authority, this.executor, this.fixtureProfile,
      (run) => this.atomic(run), clock, fault, this.privateZ5Beta);
    this.browser = {
      display: (...args) => this.atomic(() => this.authority.display(...args)),
      confirm: (...args) => this.atomic(() => this.authority.confirm(...args)),
      control: (...args) => this.atomic(() => {
        const beta = this.store.betaAdventure(args[1]);
        if (beta && (!this.privateZ5Beta || beta.original === args[1].branch_id)) return invalid();
        return this.authority.control(...args);
      }),
      issueLease: (...args) => this.atomic(() => this.authority.issueLease(...args)),
      revokeCandidate: (...args) => this.atomic(() => this.authority.revokeCandidate(...args)),
      revokeLease: (...args) => this.atomic(() => this.authority.revokeLease(...args)),
    };
  }

  close(): void { this.storyIndexes.clear(); this.store.close(); }

  private atomic<T>(run: () => Result<T>): Result<T> {
    if (this.inTransaction) return run();
    let pending: Map<string, () => void> | undefined;
    let result: Result<T>;
    try {
      result = this.store.transaction(() => {
        this.inTransaction = true;
        try { return run(); } finally {
          pending = this.pendingStoryProfiles;
          this.pendingStoryProfiles = undefined;
          this.inTransaction = false;
        }
      });
    } catch (error) {
      return error instanceof RejectPublication ? error.result : unavailable();
    }
    // The enclosing operation is complete before an optional cache write can fail.
    if (result.ok) for (const publish of pending?.values() ?? []) publish();
    return result;
  }

  initialize(raw: unknown): Result<void> {
    const parsed = TurnImage.safeParse(raw);
    if (!parsed.success) return invalid();
    return this.atomic(() => {
      const image = parsed.data;
      const valid = validateImage(image, this.executor);
      if (!valid.ok) return valid;
      if (this.store.hasCheckpoint(image.checkpoint.checkpoint_id)) {
        return failure("VALIDATION_FAILED", "The checkpoint ID is already in use.");
      }
      const set = this.authority.setHead(image.snapshot.head, "initialize");
      if (!set.ok) return set;
      this.store.initialize(image);
      return ok(undefined);
    });
  }

  issueFixtureLaunch(owner: Access["owner_id"]): Result<string> {
    return this.atomic(() => {
      const handle = "launch:" + randomUUID();
      this.store.saveFixtureRecord("launch", handle, { owner, session: null, expires: this.clock() + 300_000,
        ...(this.fixtureProfile !== "synthetic" ? { profile: this.fixtureProfile } : {}),
      });
      return ok(handle);
    });
  }

  private supportsPrivateStory(story: Buffer): boolean {
    return validateStoryBytes(story) && (this.heidiTrial || createHash("sha256").update(story).digest("hex") !== heidiStory);
  }

  uploadPrivateStory(owner: Access["owner_id"], purpose: UploadPurpose, story: Buffer): Result<string> {
    if (!this.privateStories || !this.supportsPrivateStory(story)) return invalid();
    return this.atomic(() => {
      const handle = (purpose === "open" ? "launch:" : "upload:") + randomUUID();
      return this.store.stageStory(owner, handle, purpose, story, this.clock()) ? ok(handle)
        : failure("ABORTED", "Pending upload limit reached. Revoke an unused upload or wait for expiry.");
    });
  }

  recoverBetaUpload(owner: Access["owner_id"], operation: string, choice: "original" | "edit", sha256: string) {
    return this.atomic(() => {
      const previous = this.privateZ5Beta && this.store.betaUpload(owner, operation);
      if (!previous) return invalid();
      if (previous.upload_digest !== canonicalDigest([sha256, choice])) return conflict();
      const original = { owner_id: owner, session_id: previous.session_id, branch_id: previous.branch_id };
      const modified = choice === "edit" ? this.store.betaAdventure(original)?.modified : undefined;
      const details = this.betaDetails(modified ? { ...original, branch_id: modified } : original);
      if (details.ok && choice === "edit" && !details.value.edit_open) {
        return failure("ABORTED", "The Edit draft is not open yet. Retry the same upload.", "same_request");
      }
      return details;
    });
  }

  async uploadBeta(owner: Access["owner_id"], operation: string, choice: "original" | "edit", bytes: Buffer) {
    if (!this.privateZ5Beta || !z.uuid().safeParse(operation).success) return invalid();
    const admission = genericAdmission(bytes);
    if (admission) return failure("VALIDATION_FAILED", admission);
    const digest = canonicalDigest([createHash("sha256").update(bytes).digest("hex"), choice]);
    const prior = () => this.store.betaUpload(owner, operation);
    const find = this.atomic(() => ok(prior()));
    if (!find.ok) return find;
    const previous = find.value;
    if (previous) {
      if (previous.upload_digest !== digest) return conflict();
      const scope = { owner_id: owner, session_id: previous.session_id, branch_id: previous.branch_id };
      return choice === "edit" ? this.chooseBetaVersion(scope, "edit") : this.betaDetails(scope);
    }
    const opened = await openNativeFixture(owner, bytes, true);
    if (!opened.ok) return opened;
    const image = opened.value;
    const scope = image.snapshot.head;
    const modified = sessionRef.shape.branch_id.parse("branch:" + randomUUID());
    const published = this.atomic(() => {
      const existing = prior();
      if (existing) return existing.upload_digest === digest
        ? ok({ owner_id: owner, session_id: existing.session_id, branch_id: existing.branch_id }) : conflict();
      this.store.retainStory(scope, bytes);
      this.store.insertBetaAdventure(scope, modified, operation, digest);
      const valid = validateImage(image, this.executor);
      if (!valid.ok) throw new RejectPublication(valid);
      const authorized = this.authority.setHead(scope, "initialize");
      if (!authorized.ok) throw new RejectPublication(authorized);
      this.store.initialize(image);
      this.store.saveFixtureRecord("session", branchKey(scope), true);
      return ok(scope);
    });
    if (!published.ok) return published;
    return choice === "edit" ? this.chooseBetaVersion(published.value, "edit") : this.betaDetails(published.value);
  }

  isBetaVersion(scope: Access): boolean {
    return this.privateZ5Beta && this.atomic(() => this.store.betaAdventure(scope) ? ok(true) : invalid()).ok;
  }

  private inspectionSource(access: Access, expectedDigest: string): { story: Buffer; profile: RetainedStoryProfile } | undefined {
    const source = this.store.retainedStoryFor(access);
    if (!source || createHash("sha256").update(source.bytes).digest("hex") !== expectedDigest) return undefined;
    const { key, bytes: story } = source;
    return {
      story,
      profile: {
        key, cache: this.storyIndexes,
        read: (digest, build, version) => this.store.readStoryProfile(key, digest, build, version),
        retain: (index, publication) => this.retainStoryProfile(access, source, index, publication),
      },
    };
  }

  private retainStoryProfile(access: Access, { key, bytes }: { key: string; bytes: Buffer },
    index: Z5StoryIndex, publication?: StoryProfilePublication): void {
    const matchesRetained = () => {
      const live = this.store.retainedStoryFor(access);
      return live?.key === key && live.bytes.equals(bytes);
    };
    const publish = () => {
      const ready = publication
        ? this.atomic(() => ok(this.store.writeStoryProfile(key, bytes, index.story_sha256,
          publication.build, publication.version, publication.body)))
        : undefined;
      // A write failure does not disable hot reuse if the retained bytes still match.
      const retained = ready?.ok && ready.value ? ready : this.atomic(() => ok(matchesRetained()));
      if (retained.ok && retained.value) this.storyIndexes.remember(key, index);
    };
    if (this.inTransaction) (this.pendingStoryProfiles ??= new Map()).set(key, publish);
    else publish();
  }

  private primeStoryProfile(access: Access, digest?: string): void {
    try {
      const expectedDigest = digest ?? this.store.head(access)?.checkpoint.story_sha256;
      if (!expectedDigest) return;
      const source = this.inspectionSource(access, expectedDigest);
      if (source) indexZ5Story(source.story, expectedDigest, source.profile);
    } catch { /* Profile preparation is optional after publication. */ }
  }

  private inspectGeneric(access: Access, image: TurnImage): {
    inspection: GenericNativeInspection | undefined; legacyCandidate?: string | undefined;
  } {
    if (!isGenericNative(image.checkpoint)) return { inspection: undefined };
    try {
      const source = this.inspectionSource(access, image.checkpoint.story_sha256);
      if (!source) return { inspection: undefined };
      const raw = this.inspector.inspect(source.story, nativePayload.parse(image.native).checkpoint, {
        dynamicRooms: image.generic_remix?.dynamic_rooms,
        storySha256: image.checkpoint.story_sha256,
        profile: source.profile,
      });
      const inspection = qualifyGenericRoomInspection(raw, image.checkpoint);
      return { inspection, ...(raw?.room.status === "verified" && inspection?.room.status !== "verified"
        ? { legacyCandidate: raw.room.id } : {}) };
    } catch { return { inspection: undefined }; }
  }

  private genericPlanning(access: Access, image: TurnImage, modifiedBranch = false): {
    planning: GenericRemixPlanningSnapshot; inspection: GenericNativeInspection | undefined; legacyCandidate?: string | undefined;
  } {
    const { inspection, legacyCandidate } = this.inspectGeneric(access, image);
    const resolved = resolveCurrentAnchor(image.generic_remix, inspection, legacyCandidate);
    const eligible = modifiedBranch && image.checkpoint.native_state.pending_input.kind !== "halted";
    return {
      inspection,
      ...(legacyCandidate ? { legacyCandidate } : {}),
      planning: {
        eligible,
        location_scope: resolved.scope,
        anchor_id: resolved.anchor_id,
        persists_on_revisit: resolved.persists_on_revisit,
        ...(eligible && resolved.scope === "native_room" && resolved.anchor_id === spoolThread.anchor &&
          canPinSpoolThread(image) ? { spool_thread_ready: true as const } : {}),
        ...(resolved.native_room_name ? { native_room_name: resolved.native_room_name } : {}),
        ...(image.generic_remix ? { state: image.generic_remix } : {}),
      },
    };
  }

  private genericOpeningRoot(original: Access): TurnImage | undefined {
    const root = this.store.initialRoot(original);
    if (!root || root.opening_presentation !== undefined || !genericOpeningView(root)) return undefined;
    const story = this.store.storyFor(original);
    if (!story || createHash("sha256").update(story).digest("hex") !== root.checkpoint.story_sha256) return undefined;
    if (!validateImage(root, this.executor).ok || !this.store.checkpointHistoryValid(root)) return undefined;
    return root;
  }

  private genericSourceCheckpoint(original: Access, origin: "current" | "opening"): TurnImage | undefined {
    if (origin === "opening") return this.genericOpeningRoot(original);
    const head = this.store.head(original);
    if (!head || !isGenericNative(head.checkpoint)) return undefined;
    try {
      if (genericView(nativePayload.parse(head.native).checkpoint).pending.kind === "halted") return undefined;
    } catch { return undefined; }
    const story = this.store.storyFor(original);
    if (!story || createHash("sha256").update(story).digest("hex") !== head.checkpoint.story_sha256) return undefined;
    if (!validateImage(head, this.executor).ok || !this.store.checkpointHistoryValid(head)) return undefined;
    return head;
  }

  betaDetails(scope: Access) {
    return this.atomic(() => {
      const beta = this.privateZ5Beta && this.store.betaAdventure(scope);
      if (!beta) return invalid();
      const original = { ...scope, branch_id: beta.original };
      const modified = { ...scope, branch_id: beta.modified };
      const active = this.store.head(modified);
      const draft = this.store.draft(modified);
      const originalHead = this.store.head(original);
      const context = this.readFixture(scope);
      const story = this.store.storyFor(original);
      const existing = active ?? draft;
      const edit_support = existing
        ? (isGenericNative(existing.checkpoint) ? "generic_anywhere" as const : "verified" as const)
        : story && createHash("sha256").update(story).digest("hex") === nativeStory
          ? "not_yet_verified" as const
          : this.genericSourceCheckpoint(original, "current") || this.genericSourceCheckpoint(original, "opening")
            ? "generic_anywhere" as const : "unsupported" as const;
      return ok({
        original: sessionRef.parse({ session_id: scope.session_id, branch_id: beta.original }),
        modified: sessionRef.parse({ session_id: scope.session_id, branch_id: beta.modified }),
        modified_playable: Boolean(active),
        modified_exists: Boolean(existing),
        original_progressed: Boolean(originalHead && originalHead.checkpoint.revision > 0),
        opening_editable: Boolean(this.genericOpeningRoot(original)),
        edit_open: beta.edit_open === 1,
        edit_support,
        room_tracking: (context.ok ? context.value.adventure?.room_tracking : undefined) ?? "unknown",
        play_style_revision: scope.branch_id === beta.modified ? this.readPlayStyle(scope)?.revision ?? "" : "",
        context: context.ok ? context.value : null,
        saves: this.store.betaSaves(scope).map(({ save_id, head }) => ({ save_id, head: this.publicFixtureHead(head) })),
      });
    });
  }

  async chooseBetaVersion(scope: Access, version: "original" | "edit" | "modified", origin: "current" | "opening" = "current") {
    const start = this.atomic(() => {
      const beta = this.privateZ5Beta && this.store.betaAdventure(scope);
      if (!beta) return invalid();
      const selected = { owner_id: scope.owner_id, session_id: scope.session_id, branch_id: version === "original" ? beta.original : beta.modified };
      const branch = this.store.head(selected) ?? this.store.draft(selected);
      if (version === "modified" && !this.store.head(selected)) return invalid();
      const bytes = version === "edit" && !branch ? this.store.storyFor(selected) : undefined;
      return ok({ selected, bytes });
    });
    if (!start.ok) return start;
    const { selected, bytes } = start.value;
    const needsQualifiedDraft = bytes && createHash("sha256").update(bytes).digest("hex") === nativeStory;
    const initialized = needsQualifiedDraft ? await openNativeFixture(scope.owner_id, bytes) : undefined;
    if (initialized && !initialized.ok) return initialized;
    const applied = this.atomic(() => {
      const beta = this.store.betaAdventure(selected);
      if (!beta) return invalid();
      let branch = this.store.head(selected) ?? this.store.draft(selected);
      if (version === "modified" && !this.store.head(selected)) return invalid();
      if (version === "edit") {
        if (!branch) {
          if (initialized?.ok) {
            const candidate = initialized.value;
            const head = HeadExpectation.parse({ ...candidate.snapshot.head, ...selected });
            branch = TurnImage.parse({ ...candidate, checkpoint: { ...candidate.checkpoint, session_id: head.session_id, branch_id: head.branch_id },
              snapshot: { ...candidate.snapshot, head } });
          } else {
            const sourceImage = this.genericSourceCheckpoint(
              { owner_id: scope.owner_id, session_id: scope.session_id, branch_id: beta.original }, origin);
            if (!sourceImage) return failure("CAPABILITY_MISSING", "This adventure's scene is unavailable for editing.");
            const generation_id = "generation:" + randomUUID();
            const zero = sourceImage.snapshot.head.expected_revision === 0 ? sourceImage.snapshot.head.expected_revision :
              HeadExpectation.shape.expected_revision.parse(0);
            const head = HeadExpectation.parse({
              ...sourceImage.snapshot.head, branch_id: selected.branch_id, generation_id,
              expected_revision: zero, expected_policy_revision: zero,
            });
            branch = TurnImage.parse({
              checkpoint: { ...sourceImage.checkpoint, branch_id: selected.branch_id, generation_id,
                revision: zero, policy_revision: zero,
                checkpoint_id: "checkpoint:" + randomUUID(), history_ref: "history:" + randomUUID(),
                remix_state_ref: remixStateRef(sourceImage.snapshot.entities, sourceImage.snapshot.world),
                clocks: { native: 0, overlay: 0, policy: "native_running" } },
              snapshot: { ...sourceImage.snapshot, head, clock: { overlay_turn: 0, native_running: true } },
              native: sourceImage.native,
              amendment: null,
            });
          }
          const valid = validateImage(branch, this.executor);
          if (!valid.ok) throw new RejectPublication(valid);
          const authorized = this.authority.setHead(branch.snapshot.head, "initialize");
          if (!authorized.ok) throw new RejectPublication(authorized);
          this.store.initializeDraft(branch);
          this.store.saveFixtureRecord("session", branchKey(selected), true);
        }
        this.store.openBetaDraft(selected);
      }
      if (branch) {
        const head = branch.snapshot.head;
        const mode = this.authority.context(scope.owner_id, head);
        if (!mode.ok) throw new RejectPublication(mode);
        const requested = version === "edit" ? "EDITOR" : "PLAY";
        if (mode.value.mode !== requested) {
          const changed = this.authority.control(scope.owner_id, head, "request:" + randomUUID(), requested === "PLAY" ? "/play" : "/edit");
          if (!changed.ok) throw new RejectPublication(changed);
        }
      }
      return ok(undefined);
    });
    return applied.ok ? this.betaDetails(selected) : applied;
  }

  loadBeta(owner: Access["owner_id"], request: z.infer<typeof target>, save: z.infer<typeof saveId>) {
    if (!this.isBetaVersion({ ...request, owner_id: owner })) return Promise.resolve(invalid());
    return this.recovery.restore(owner, request, save, true, true);
  }

  async playBeta(access: Access, request: z.infer<typeof target>, action: z.infer<typeof adventurePlayAction>,
    freestyle?: FreestyleGuard): Promise<Commit> {
    if (!this.isBetaVersion(access)) {
      return failure("CAPABILITY_MISSING", "This tool accepts only Play actions on this private adventure.");
    }
    const prepared = this.prepareFixture(access, request, action, false, freestyle);
    if (!prepared.ok) return prepared;
    if (prepared.value.kind === "committed") return ok(prepared.value.record);
    if (prepared.value.kind !== "prepared") return invalid();
    return this.commitFixture(access, request, action, prepared.value.handle.candidate_id, prepared.value.diff_digest, false, freestyle);
  }

  async probeFreestyleParser(access: Access, head: z.infer<typeof publicHead>, selection: string, word: string) {
    const input = parserDiagnosticWord.safeParse(word);
    if (!input.success) return invalid();
    const read = () => this.atomic(() => {
      const image = this.store.head(access);
      if (!image || !this.privateZ5Beta || this.store.betaAdventure(access)?.modified !== access.branch_id) return invalid();
      if (canonicalDigest(this.publicFixtureHead(image.snapshot.head)) !== canonicalDigest(head) ||
          this.selectedFreestyle(access)?.selection_id !== selection) return stale();
      const mode = this.authority.context(access.owner_id, image.snapshot.head);
      if (!mode.ok) return mode;
      const { checkpoint } = image;
      if (mode.value.mode !== "PLAY" || checkpoint.bridge?.owner === "remix" || image.generic_remix?.active_overlay_room ||
          checkpoint.native_state.pending_input.kind !== "line" || !hasParserDiagnostic(checkpoint) ||
          !this.inspectionSource(access, checkpoint.story_sha256)) {
        return failure("CAPABILITY_MISSING", "The parser diagnostic requires the qualified fixture at a native line prompt in Modified Freestyle.");
      }
      return ok(image);
    });
    const base = read();
    if (!base.ok) return base;
    if (this.parserDiagnosticActive) return failure("ABORTED", "A disposable parser diagnostic is still running.", "refresh");
    const image = base.value;
    const request_id = "request:" + randomUUID();
    const claim = { identity: RequestIdentity.parse({ ...access, generation_id: head.generation_id, request_id }),
      claim: randomUUID(), candidate_id: "candidate:" + randomUUID() };
    const plan = parserDiagnosticPlan(image, word, claim);
    this.parserDiagnosticActive = true;
    try {
      const executed = await this.executor.execute(structuredClone(image), plan, limits, AbortSignal.timeout(limits.turn_ms), claim);
      const current = read();
      if (!current.ok) return current;
      if (current.value.checkpoint.checkpoint_id !== image.checkpoint.checkpoint_id) return stale();
      if (!executed.ok) return executed;
      const verified = this.executor.verifyNative(image, executed.value, plan);
      if (!verified.ok) return verified;
      return ok({ status: "DIAGNOSTIC" as const, outcome: classifyParserDiagnostic(image.native, executed.value.native, word) });
    } finally {
      this.parserDiagnosticActive = false;
    }
  }

  revokePrivateUpload(owner: Access["owner_id"], handle: string): Result<void> {
    return this.atomic(() => this.store.removeUpload(owner, handle) ? ok(undefined) : invalid());
  }

  listPrivateSessions(owner: Access["owner_id"]) {
    return this.atomic(() => this.privateStories ? ok(this.store.privateSessions(owner)) : invalid());
  }

  managePrivateSession(scope: Access) {
    return this.atomic(() => this.privateStories && !this.store.betaAdventure(scope) && this.store.storyFor(scope)
      ? ok(this.store.privateSaveIds(scope)) : invalid());
  }

  deletePrivateSession(scope: Access) {
    const deleted = this.atomic(() => {
      const key = this.store.privateStoryKey(scope);
      return this.privateStories && this.store.deletePrivateSession(scope) ? ok(key) : invalid();
    });
    if (!deleted.ok) return deleted;
    this.storyIndexes.forget(deleted.value);
    return ok(undefined);
  }

  authorizePrivateDownload(scope: Access, saveId: string): Result<string> {
    if (!this.privateStories || !this.transferKey) return invalid();
    return this.atomic(() => {
      if (this.store.betaAdventure(scope) || !this.store.storyFor(scope) || !this.store.savedSession(scope, saveId)) return invalid();
      const id = "download:" + randomUUID();
      return this.store.issueDownload(id, scope, saveId, this.clock()) ? ok(id) :
        failure("ABORTED", "Pending download limit reached. Wait for an authorization to expire.");
    });
  }

  exportPrivateSession(scope: Access, saveId: string, download: string): Result<Buffer> {
    const key = this.transferKey;
    if (!this.privateStories || !key) return invalid();
    return this.atomic(() => {
      if (this.store.betaAdventure(scope) || !this.store.storyFor(scope) || !this.store.consumeDownload(download, scope, saveId, this.clock())) return invalid();
      const saved = this.store.savedSession(scope, saveId);
      const image = saved && this.store.savedImage(saved);
      if (!image || !isNativeStory(image.checkpoint.story_sha256)) return invalid();
      const history = this.store.portableHistory(image);
      if (!history?.every(({ image }) => validateImage(image, this.executor).ok)) return invalid();
      const bytes = encodePortable(history, key);
      return bytes ? ok(bytes) : failure("VALIDATION_FAILED", "The combined save exceeds the transfer limit.");
    });
  }

  async importPrivateSession(owner: Access["owner_id"], upload: string, requestId: string, bytes: Buffer) {
    const key = this.transferKey;
    if (!this.privateStories || !key || !this.executor.recreateNative) return invalid();
    const id = canonicalJson([owner, requestId]);
    const digest = createHash("sha256").update(upload).update(bytes).digest("hex");
    const retry = () => {
      const existing = this.store.priorImport(id);
      if (existing) return existing.digest === digest ? ok(existing.result) : conflict();
    };
    const finish = (result: NonNullable<ReturnType<typeof retry>>, storyDigest?: string) => {
      if (result.ok) this.primeStoryProfile({ ...result.value.head, owner_id: owner }, storyDigest);
      return result;
    };
    const staged = this.atomic(() => ok({ prior: retry(), story: this.store.pendingStory(owner, upload, "combined", this.clock()) }));
    if (!staged.ok) return staged;
    if (staged.value.prior) return finish(staged.value.prior);
    const story = staged.value.story;
    if (!story || !this.supportsPrivateStory(story)) return invalid();
    const history = decodePortable(bytes, owner, key);
    if (!history || history.at(-1)?.image.checkpoint.story_sha256 !== createHash("sha256").update(story).digest("hex") ||
        !history.every(({ image }) => validateImage(image, this.executor).ok)) return invalid();
    try {
      const data = relocatePortable(history);
      if (data.imported.checkpoint.native_state.pending_input.kind === "halted" ||
          !validateImage(data.imported, this.executor).ok ||
          !data.entries.every(({ image }) => validateImage(image, this.executor).ok)) return invalid();
      const valid = await this.executor.recreateNative(data.imported, AbortSignal.timeout(limits.turn_ms), story);
      const published = this.atomic(() => {
        const prior = retry();
        if (prior) return prior;
        if (!this.store.pendingStory(owner, upload, "combined", this.clock())) return invalid();
        if (!valid.ok) return valid;
        const set = this.authority.setHead(data.imported.snapshot.head, "initialize");
        if (!set.ok) return set;
        if (!this.store.removeUpload(owner, upload)) throw new RejectPublication(invalid());
        const result = this.store.importSession(id, digest, story, data);
        if (!this.store.checkpointHistoryValid(data.imported)) throw new RejectPublication(invalid());
        this.fault("before_commit");
        return ok(result);
      });
      return finish(published, data.imported.checkpoint.story_sha256);
    } catch { return invalid(); }
  }

  private async openPrivateStory(owner: Access["owner_id"], handle: string, bytes: Buffer) {
    if (!this.supportsPrivateStory(bytes)) return invalid();
    const created = await openNativeFixture(owner, bytes);
    const published = this.atomic(() => {
      // Recheck ownership, revocation and expiry after isolated execution.
      if (!this.store.pendingStory(owner, handle, "open", this.clock())) return invalid();
      if (!created.ok) return created;
      const image = created.value;
      const valid = validateImage(image, this.executor);
      if (!valid.ok) return valid;
      const scope = image.snapshot.head;
      const set = this.authority.setHead(scope, "initialize");
      if (!set.ok) return set;
      if (!this.store.removeUpload(owner, handle)) throw new RejectPublication(invalid());
      this.store.retainStory(scope, bytes);
      this.store.initializeDraft(image);
      this.store.saveFixtureRecord("session", branchKey(scope), true);
      const view = this.readFixture(scope);
      if (!view.ok) throw new RejectPublication(view);
      return view;
    });
    if (published.ok && created.ok) this.primeStoryProfile(created.value.snapshot.head, created.value.checkpoint.story_sha256);
    return published;
  }

  async openFixture(owner: Access["owner_id"], handle: string): Promise<Result<z.infer<typeof fixtureContext>>> {
    if (this.privateStories) {
      const pending = this.atomic(() => ok(this.store.pendingStory(owner, handle, "open", this.clock())));
      if (!pending.ok) return pending;
      if (pending.value) return this.openPrivateStory(owner, handle, pending.value);
    }
    const lookup = () => {
      const entry = launchRecord.safeParse(this.store.fixtureRecord("launch", handle));
      return entry.success && entry.data.owner === owner && (entry.data.profile ?? "synthetic") === this.fixtureProfile &&
        (entry.data.session || entry.data.expires > this.clock())
        ? ok(entry.data) : invalid();
    };
    const launch = this.atomic(lookup);
    if (!launch.ok) return launch;
    if (launch.value.session) return this.readFixture({ owner_id: owner, ...launch.value.session });
    const created = this.fixtureProfile === "native-z5" ? await openNativeFixture(owner) :
      ok(this.fixtureProfile === "synthetic-rules" ? rulesFixtureImage(owner) : fixtureImage(owner));
    if (!created.ok) return created;
    return this.atomic(() => {
      const current = lookup();
      if (!current.ok) return current;
      if (current.value.session) return this.readFixture({ owner_id: owner, ...current.value.session });
      const image = created.value;
      const validated = validateImage(image, this.executor);
      if (!validated.ok) return validated;
      const set = this.authority.setHead(image.snapshot.head, "initialize");
      if (!set.ok) return set;
      this.store.initializeDraft(image);
      this.store.saveFixtureRecord("session", branchKey(image.snapshot.head), true);
      const session = sessionRef.parse({ session_id: image.snapshot.head.session_id, branch_id: image.snapshot.head.branch_id });
      this.store.saveFixtureRecord("launch", handle, { ...current.value, session });
      return this.readFixture({ owner_id: owner, ...session });
    });
  }

  private fixtureBase(access: Access) {
    const active = this.store.head(access);
    const image = active ?? this.store.draft(access);
    const story = image?.checkpoint.story_sha256;
    const beta = Boolean(this.store.betaAdventure(access));
    if (beta && !this.privateZ5Beta) return undefined;
    return image && (story === fixtureStory || ((isNativeStory(story) || beta && isGenericNative(image.checkpoint)) && this.fixtureProfile === "native-z5"))
      ? { image, draft: !active } : undefined;
  }

  private publicFixtureHead({ session_id, branch_id, generation_id, expected_revision, expected_policy_revision }: Head) {
    return publicHead.parse({ session_id, branch_id, generation_id, expected_revision, expected_policy_revision });
  }

  private fixtureRules(image: TurnImage) {
    const { invariants, generation_rules } = image.snapshot.policy.policy_amendment;
    return [...invariants.map((rule) => ({ ...rule, kind: "invariant" as const })),
      ...generation_rules.map((rule) => ({ ...rule, kind: "permission" as const }))];
  }

  private fixtureHistory(access: Access, checkpoint: string, limit: number, playerOnly = false) {
    const { records, scanLimited } = this.store.fixtureReceipts(checkpoint, limit, playerOnly);
    return { records: records.filter(({ receipt }) => branchKey(receipt) === branchKey(access)), scanLimited };
  }

  private fixtureSources(image: TurnImage, draft: boolean) {
    const { checkpoint } = image;
    const inside = checkpoint.bridge?.owner === "remix";
    const native = isNativeStory(checkpoint.story_sha256) || isGenericNative(checkpoint) ? nativeContext(image, draft || inside) : undefined;
    const sources = readSources(image, draft, native?.projection ?? null, this.contextIndex.read(image));
    return { native, sources };
  }

  private projectFixture(access: Access, options: FixtureRead, requestId?: string,
    purpose?: InspectionQuery["kind"] | "native_vocabulary") {
    const base = this.fixtureBase(access);
    if (!base) return invalid();
    const { image, draft } = base;
    const { checkpoint } = image;
    const mode = this.authority.context(access.owner_id, image.snapshot.head, requestId);
    if (!mode.ok) return mode;
    const head = this.publicFixtureHead(image.snapshot.head);
    const beta = this.store.betaAdventure(access);
    const generic = isGenericNative(checkpoint);
    const freestyle = beta?.modified === access.branch_id && !draft && mode.value.mode === "PLAY" ? this.selectedFreestyle(access) : undefined;
    const adventure = beta ? { version: access.branch_id === beta.original ? "original" : "modified", generic,
      room_tracking: genericRoomTracking(checkpoint),
      ...(freestyle ? { freestyle } : {}) } : undefined;
    if (purpose === "native_objects" && generic) return failure("CAPABILITY_MISSING", "Original exposes the story transcript and input boundary only.");
    if (purpose === "native_objects" && !options.expected_head) return invalid();
    if (options.expected_head && canonicalJson(options.expected_head) !== canonicalJson(head)) return stale();

    const bridge = checkpoint.bridge;
    const inside = bridge?.owner === "remix";
    if (purpose === "native_objects") {
      if (draft || inside || checkpoint.story_sha256 !== nativeStory) {
        return missingCapability("Native object inspection is unavailable at the active scene.",
          "native_inspection_unavailable", nativeInspectionCapability);
      }
      const available = lookupFixtureCapability(checkpoint, "inspect.visible_objects", checkpoint.native_state.pending_input.kind);
      if (!available.ok) return available;
      if (!validateImage(image, this.executor).ok) return invalid();
    }
    const anchorReady = !generic && !draft && (inside || atPedestal(image));
    const pending = draft || inside ? null : checkpoint.native_state.pending_input.kind;
    const { native, sources } = this.fixtureSources(image, draft);
    const world = sources.active?.world;
    const projection = sources.active?.view;
    const editor = mode.value.mode === "EDITOR";
    const allRules = activeRules(image, this.fixtureRules(image));
    const rules = editor && purpose === "rules" ? allRules : visibleRules(sources, allRules);
    const capabilities = pending === "line" || pending === "character"
      ? [native ? nativeInputCapability(pending) : fixtureCapability] : [];
    const inspectionAvailable = !generic && !draft && !inside && checkpoint.story_sha256 === nativeStory && pending !== null &&
      (purpose === "native_objects" || validateImage(image, this.executor).ok) &&
      lookupFixtureCapability(checkpoint, "inspect.visible_objects", pending).ok;
    if (inspectionAvailable) capabilities.push(nativeInspectionCapability);
    const relocationAvailable = editor && inspectionAvailable && relocationCoverage(image, brassKeyRelocation).ok;
    if (relocationAvailable) capabilities.push(relocationCapability);
    if (anchorReady) capabilities.push(pedestalCapability);
    const recent = draft || purpose ? undefined : this.fixtureHistory(access, checkpoint.checkpoint_id, contextLimits.recent + 1, true);
    const retrieval = buildRetrieval(sources, allRules, capabilities, recent?.records ?? [],
      { focus: options.focus_entity_id, includeDetails: !purpose || purpose === "facts" });
    if (recent?.scanLimited) retrieval.limited = true;

    const facts = image.snapshot.entities.filter(({ id }) => sources.visible.has(id) || (!inside && id === fixtureRoom))
      .flatMap(({ id: entity_id, surfaces }) => surfaces.flatMap(({ field, coverage, domain, fact }) =>
      coverage === "complete" && domain === "presentation" && fact.state === "present" && typeof fact.value === "string"
        ? [{ entity_id, field, value: fact.value, evidence_id: fact.evidence_id }] : []));
    if (inside) {
      const description = sources.facts.find(({ entity_id, field }) => entity_id === bridge.room_id && field === "world:description");
      if (description && typeof description.value === "string") facts.push({ entity_id: description.entity_id,
        field: description.field, value: description.value, evidence_id: description.source_id });
    }
    const behavior = world?.version === "2.0.0" && projection ? {
      ...(editor && purpose === "rules" ? { behavior_rules: world.rules.map(({ definition }) => definition) } : {}),
      pending_offers: world.offers.filter(({ consumed_by, recipient, giver, item }) => consumed_by === null &&
        recipient === world.player && offerEligible(world, projection, giver, item, checkpoint.revision)).slice(0, 32)
        .map(({ id, giver, recipient, item }) => ({ id, giver, recipient, item })),
    } : {};
    const restored_from = draft ? undefined : this.store.restoreOrigin(image.snapshot.head);
    const modifiedGeneric = Boolean(beta && access.branch_id === beta.modified && generic);
    const openingEditAvailable = Boolean(modifiedGeneric && editor && isGenericOpeningActive(image));
    const genericInfo = generic ? this.genericPlanning(access, image, modifiedGeneric) : undefined;
    const genericEditAvailable = Boolean(modifiedGeneric && editor && pending !== "halted");
    const projected = generic ? projectGenericRemixContext(image, genericInfo?.inspection, editor, genericInfo?.legacyCandidate, modifiedGeneric && !draft) : undefined;
    const threadFeature = freestyle && !draft && genericInfo?.planning.spool_thread_ready && spoolThreadFact(image.generic_remix)?.value === spoolThread.ready;
    const genericContext = projected && threadFeature ? { ...projected,
      scene_features: [{ id: spoolThread.id, description: spoolThread.ready }] } : projected;
    const overlayActive = Boolean(image.generic_remix?.active_overlay_room);
    const genericInspection = genericInfo?.inspection;
    const playObjects = modifiedGeneric && !editor && !overlayActive && pending === "line" &&
      genericInspection && canInspectVisibleAliasFixture(checkpoint) && validateImage(image, this.executor).ok
      ? (() => {
        const source = this.inspectionSource(access, checkpoint.story_sha256);
        return source && inspectVisibleAliasFixture(source.story, nativePayload.parse(image.native).checkpoint,
          checkpoint, genericInspection, source.profile);
      })() : undefined;
    const canAuthorRemixRules = Boolean(genericEditAvailable && !draft && genericContext &&
      (genericContext.room_entities.length > 0 || overlayActive || genericContext.remix_inventory.length > 0) &&
      (genericContext.location_scope !== "checkpoint" || !image.generic_remix?.checkpoint_suspended));
    const canRemixNavigate = Boolean(modifiedGeneric && !draft && !editor &&
      (overlayActive || (genericContext && (genericContext.room_entities.length > 0 || genericContext.remix_inventory.length > 0))));
    const nativeVocabulary = generic && editor && purpose === "native_vocabulary"
      ? (() => {
        const source = this.inspectionSource(access, checkpoint.story_sha256);
        return source ? [...this.inspector.vocabulary(source.story, checkpoint.story_sha256, source.profile)] : [];
      })() : undefined;
    const openingPresentation = openingPresentationContext(image.opening_presentation);
    const context = fixtureContext.parse({
      presentation: { show_original_alongside: this.store.fixtureRecord("presentation", branchKey(access)) === true },
      ...(restored_from ? { restored_from } : {}),
      ...(adventure ? { adventure } : {}),
      ...(generic ? { native_latest: (() => {
        const { observation } = genericView(nativePayload.parse(image.native).checkpoint);
        return [observation.text, ...(observation.status ? [observation.status] : [])];
      })() } : {}),
      ...(openingPresentation ? { opening_presentation: openingPresentation } : {}),
      ...(genericInspection ? { native_inspection: editor ? {
        ...genericInspection, object_visibility: "unverified" as const,
      } : {
        ...genericInspection, ...(playObjects ?? { object_visibility: "withheld", visible_objects: [], inventory: [] }),
      } } : {}),
      ...(nativeVocabulary !== undefined ? { native_vocabulary: nativeVocabulary } : {}),
      ...(genericContext ? { generic_remix: genericContext } : {}),
      head, state: draft ? "draft" : "active", mode: mode.value.mode, story_sha256: checkpoint.story_sha256,
      pending_input: pending,
      operations: generic ? [
        ...(openingEditAvailable ? ["presentation.opening" as const] : []),
        ...(genericEditAvailable ? ["presentation.scene" as const, "remix.entity" as const, "remix.fact" as const] : []),
        ...(canAuthorRemixRules ? ["remix.rule" as const] : []),
        ...(!draft && !editor && !overlayActive && pending !== "halted" ? ["play" as const] : []),
        ...(canRemixNavigate ? ["remix.navigate" as const] : []),
        ...(genericContext?.available_interactions?.length || genericContext?.scene_features?.length ? ["remix.interact" as const] : []),
      ] : draft ? ["initial_directive"] : [
        ...(!inside ? ["play"] : []), "editor_assignment", "policy_amendment", "inspect",
        ...(inspectionAvailable ? ["native.inspect"] : []),
        ...(relocationAvailable ? ["native.relocate"] : []),
        ...(world && (!bridge || inside) ? bridge && world.version === "1.0.0"
          ? ["overlay.speech"] : ["rule.install", "overlay.speech", "offer.accept"] : []),
        ...(inside ? ["bridge.return", "overlay.generate", "overlay.inventory"] : anchorReady && bridge ? ["bridge.enter"] :
          anchorReady && !image.snapshot.world ? ["bridge.author", "bridge.generate"] : [])],
      ...(anchorReady ? { extension_anchor: pedestalAnchor } : {}),
      ...(bridge ? { bridge: publicBridge(bridge) } : {}),
      ...(world ? { overlay_entities: sources.entities.slice(0, 64).map(({ id, label, kind }) => ({ id, label, kind })) } : {}), ...behavior,
      clocks: draft || generic ? null : { native: checkpoint.clocks.native, overlay: checkpoint.clocks.overlay },
      facts: draft ? [] : facts.slice(0, contextLimits.facts),
      ...(native ? { native } : {}),
      rules: rules.slice(0, contextLimits.protections).map((rule) => ruleSummary(rule, editor && purpose === "rules")), retrieval,
    });
    return ok({ context, image, draft, editor, sources, allRules });
  }

  readFixture(access: Access, requestId?: string, options: FixtureRead = {}): Result<z.infer<typeof fixtureContext>> {
    return this.atomic(() => {
      const projected = this.projectFixture(access, options, requestId, options.purpose === "native_vocabulary" ? "native_vocabulary" : undefined);
      return projected.ok ? ok(projected.value.context) : projected;
    });
  }

  setPresentationPreference(access: Access, showOriginal: boolean): Result<void> {
    return this.atomic(() => {
      if (!this.fixtureBase(access)) return invalid();
      const beta = this.store.betaAdventure(access);
      if (!beta || access.branch_id !== beta.modified) return invalid();
      this.store.saveFixtureRecord("presentation", branchKey(access), showOriginal);
      return ok(undefined);
    });
  }

  private readPlayStyle(access: Access) {
    const preference = playStyleRecord.safeParse(this.store.fixtureRecord("play_style", branchKey(access)));
    return preference.success ? preference.data : undefined;
  }

  private selectedFreestyle(access: Access) {
    const preference = this.readPlayStyle(access);
    return preference?.style === "freestyle" ? { selection_id: preference.revision } : undefined;
  }

  setPlayStyle(access: Head, style: z.infer<typeof playStyle>, styleRevision: string): Result<void> {
    return this.atomic(() => {
      const live = this.store.head(access);
      if (!live || !this.privateZ5Beta || this.store.betaAdventure(access)?.modified !== access.branch_id) return invalid();
      if (canonicalDigest(live.snapshot.head) !== canonicalDigest(expected(access))) return stale();
      const mode = this.authority.context(access.owner_id, live.snapshot.head);
      if (!mode.ok) return mode;
      if (mode.value.mode !== "PLAY") return failure("CAPABILITY_MISSING", "Choose a gameplay style in Modified Play.");
      const current = this.readPlayStyle(access);
      if ((current?.revision ?? "") !== styleRevision) return stale();
      if ((current?.style ?? "standard") !== style) {
        this.store.saveFixtureRecord("play_style", branchKey(access), { style, revision: randomUUID() });
      }
      return ok(undefined);
    });
  }

  private checkFreestyleSelection(envelope: TurnEnvelope): Result<void> {
    if (!envelope.freestyle) return ok(undefined);
    const head = expected(envelope);
    if (!this.privateZ5Beta || this.store.betaAdventure(head)?.modified !== head.branch_id ||
        this.selectedFreestyle(head)?.selection_id !== envelope.freestyle.selection_id) {
      return failure("STALE_REVISION", "Freestyle is unavailable for this selection. Refresh the adventure context.", "refresh");
    }
    const mode = this.authority.context(head.owner_id, head, envelope.request_id);
    if (!mode.ok) return mode;
    return mode.value.mode === "PLAY" ? ok(undefined) : failure("CAPABILITY_MISSING", "Freestyle is available only in Play.");
  }

  private checkFreestylePrerequisite(envelope: TurnEnvelope, image: TurnImage): Result<void> {
    const requires = envelope.freestyle?.requires;
    if (!requires) return ok(undefined);
    const identity = requestKey({ ...envelope, request_id: requires.request_id });
    const prior = this.store.request(identity)?.receipt;
    if (!prior || requestKey(prior.receipt) !== identity || prior.receipt.post_checkpoint !== image.checkpoint.checkpoint_id ||
        prior.receipt.visibility !== "player" ||
        this.viewFixtureReceipt(prior, false).in_fiction_result !== requires.outcome) {
      this.store.bindFreestyleStop(requestKey(envelope), canonicalDigest(envelope));
      return freestyleStopped();
    }
    return ok(undefined);
  }

  recordFixtureSource(owner: Access["owner_id"], input: z.infer<typeof capture>): Result<string> {
    return this.atomic(() => {
      const { request_id, purpose, text, ...requested } = input;
      const head = HeadExpectation.parse({ owner_id: owner, ...requested });
      const base = this.fixtureBase(head);
      if (!base || isGenericNative(base.image.checkpoint) || !text.trim() || base.draft !== (purpose === "initial")) return invalid();
      if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(head)) return stale();
      const id = "source:" + randomUUID();
      const record = sourceRecord.parse({ head, request_id, purpose, source: {
        id, message_id: "message:" + randomUUID(), origin: purpose === "initial" ? "initial" : "editor",
        provenance: "caller_recorded", text,
      } });
      const control = this.authority.controlRecordedDirective(owner, head, request_id, {
        id, text, origin: purpose === "initial" ? "initial" : "editor",
      });
      if (!control.ok) return control;
      this.store.saveFixtureRecord("source", id, record);
      return ok(id);
    });
  }

  private fixtureCompilation(access: Access, ref: string) {
    const base = this.fixtureBase(access);
    if (!base) return invalid();
    const parsed = sourceRecord.safeParse(this.store.fixtureRecord("source", ref));
    if (!parsed.success || branchKey(parsed.data.head) !== branchKey(access)) return invalid();
    const record = parsed.data;
    const { image, draft } = base;
    if (draft !== (record.purpose === "initial") || canonicalDigest(image.snapshot.head) !== canonicalDigest(record.head)) return stale();
    const mode = this.authority.context(access.owner_id, record.head, record.request_id);
    if (!mode.ok) return mode;
    if (mode.value.mode !== "EDITOR") return failure("NEEDS_APPROVAL", "The recorded directive needs current Editor control.");
    const bridge = image.checkpoint.bridge;
    const guards = bridge?.owner === "remix" ? [
      { ...fixtureGuards[0], protected_fields: [...fixtureGuards[0]!.protected_fields, "world:description", "world:private_note"] },
      { id: "inventory.possession", enforcement: "structural", parameters: { item: "string", holder: "string" },
        protected_fields: ["inventory:holder"] },
    ] : fixtureGuards;
    const context = CompilationInput.parse({
      version: "1.0.0", head: record.head, policy_id: image.snapshot.policy.policy_id, story_sha256: image.checkpoint.story_sha256,
      sources: [record.source], guards, active_rules: this.fixtureRules(image), history: image.snapshot.history,
    });
    const fields = image.snapshot.entities.flatMap(({ id: entity_id, surfaces }) =>
      surfaces.filter(({ direct_assignment }) => direct_assignment).map(({ field }) => ({ entity_id, field })));
    if (bridge?.owner === "remix" && record.purpose === "assignment") {
      fields.push({ entity_id: bridge.room_id, field: "world:description" });
    }
    return ok({ context, record, fields });
  }

  fixtureCompilerContext(access: Access, ref: string, options: FixtureRead & { request_id?: string | undefined }) {
    return this.atomic(() => {
      const compiled = this.fixtureCompilation(access, ref);
      if (!compiled.ok) return compiled;
      const { record, context, fields } = compiled.value;
      if (options.request_id && options.request_id !== record.request_id) return invalid();
      const current = this.projectFixture(access, options, record.request_id);
      if (!current.ok) return current;
      const compiler = compilerView.parse({ source_ref: ref, source_id: record.source.id, text: record.source.text,
        request_id: record.request_id, purpose: record.purpose, context_digest: canonicalDigest(context),
        active_rules: context.active_rules, guards: context.guards, fields,
        ...(context.story_sha256 === nativeStory ? { pedestal_policy: pedestalPolicy } : {}),
      });
      return ok({ context: current.value.context, compiler });
    });
  }

  private fixtureEnvelope(access: Access, request: z.infer<typeof target>, action: z.infer<typeof requestAction>, freestyle?: FreestyleGuard) {
    const editor = isEditorAction(action);
    const input = action.kind === "play" ? action.input : action.kind === "offer.accept" || action.kind === "native.relocate" ||
      action.kind === "presentation.opening" || isGenericRemixAction(action) || isBridgeAction(action) ? action : { kind: "line",
      text: action.kind === "directive" ? action.source_ref : action.kind === "overlay.speech" ? action.text :
        action.kind + ":" + canonicalDigest(action) };
    const fixtureAction = action.kind === "play" || action.kind === "directive" ? {} :
      { fixture_action_digest: canonicalDigest(action) };
    return TurnEnvelope.parse({ ...request, owner_id: access.owner_id, version: "1.0.0",
      intent: editor ? "editor" : "play", input, ...fixtureAction, ...(freestyle ? { freestyle } : {}) });
  }

  private prepareCompiledFixture(access: Access, envelope: TurnEnvelope, context: z.infer<typeof CompilationInput>,
    purpose: z.infer<typeof sourceRecord>["purpose"], compiled: CompilationProposal, interpretation: ModelInterpretation,
    selection: SupportedSubsetSelection | null): Result<Preparation> {
    const { bundle, clauses } = compiled;
    const assignments = bundle.world_patch.map(({ entity_id, field, value }) => ({ kind: "remix.assign", entity_id, field, value }));
    const image = this.fixtureBase(access)?.image;
    const currentBridge = image?.checkpoint.bridge;
    const activeDescription = purpose === "assignment" && currentBridge?.owner === "remix"
      ? currentBridge.room_id : undefined;
    if (assignments.some(({ value, entity_id, field }) => typeof value !== "string" ||
      (entity_id === activeDescription && field === "world:description" ? !value.trim() || value.length > 2048 :
        entity_id !== fixtureRoom || value.length > 256))) {
      return failure("CAPABILITY_MISSING", "Fixture assignments require a short string on a registered room field.");
    }
    const assignmentOnly = purpose === "assignment";
    if (assignmentOnly && (assignments.length !== 1 || clauses.some(({ entries }) => entries.some(({ kind }) => kind !== "assignment")))) {
      return failure("NEEDS_CLARIFICATION", "Use a single fixture assignment, or record the policy amendment separately.");
    }
    const { generation_rules, invariants } = bundle.policy_amendment;
    const world = image?.snapshot.world;
    if (invariants.some((rule) => {
      if (rule.guard.id !== "inventory.possession") return false;
      const { item, holder } = rule.guard.parameters;
      return !world || typeof item !== "string" || holder !== world.player ||
        rule.scope.entity_ids.length !== 1 || rule.scope.entity_ids[0] !== item ||
        !rule.scope.origins.includes("remix") || rule.scope.domains.length !== 1 || rule.scope.domains[0] !== "inventory" ||
        activeFact(world, item, "inventory:holder")?.value !== holder;
    })) return failure("POLICY_CONFLICT", "Possession protection requires an exact overlay item currently held by the player.");
    if (purpose === "amendment" && (!generation_rules.length && !invariants.length && !bundle.preferences.length || assignments.length > 0)) {
      return failure("NEEDS_CLARIFICATION", "Record an explicit policy amendment independently of a one-time assignment.");
    }
    const proposal = {
      ...expected(envelope), version: "1.0.0", request_id: envelope.request_id, mode: "EDITOR",
      operations: assignmentOnly ? assignments : [],
      declared_effects: assignments.some(({ entity_id }) => entity_id === activeDescription) ? [] :
        assignments.map(({ entity_id, field }) => ({ entity_id, field, change: "write" })),
      amendment: assignmentOnly ? null : { compiled, interpretation, selection },
    };
    return this.prepareTurn(access, envelope, proposal, context);
  }

  prepareFixture(access: Access, request: z.infer<typeof target>, action: z.infer<typeof preparedAction>, browserAvailable: boolean,
    freestyle?: FreestyleGuard):
    Result<Preparation | { kind: "inactive"; proposal: CompilationProposal }> {
    return this.atomic<Preparation | { kind: "inactive"; proposal: CompilationProposal }>(() => {
      const base = this.fixtureBase(access);
      if (!base) return invalid();
      const generic = isGenericNative(base.image.checkpoint);
      if (action.kind === "mixed") return failure("NEEDS_CLARIFICATION", "Separate the Play attempt and Editor instruction.");
      const envelope = this.fixtureEnvelope(access, request, action, freestyle);
      const id = requestKey(envelope);
      const prior = this.store.request(id);
      if (prior && prior.envelope !== canonicalDigest(envelope)) return conflict();
      if (prior?.disposition === "freestyle-stopped") return freestyleStopped();
      if (freestyle && !prior?.receipt) {
        if (base.draft || !adventurePlayAction.safeParse(action).success) return invalid();
        if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(expected(envelope))) return stale();
        const selection = this.checkFreestyleSelection(envelope);
        if (!selection.ok) return selection;
        const prerequisite = this.checkFreestylePrerequisite(envelope, base.image);
        if (!prerequisite.ok) return prerequisite;
      }
      if (action.kind === "presentation.opening") {
        if (prior?.receipt) return ok({ kind: "committed", record: prior.receipt });
        const beta = this.store.betaAdventure(access);
        if (!generic || beta?.modified !== access.branch_id) {
          return failure("CAPABILITY_MISSING", "Edit the Modified version's opening to change its presentation.");
        }
        if (!browserAvailable) return failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");
        if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(expected(envelope))) return stale();
        if (!isGenericOpeningActive(base.image)) {
          return failure("CAPABILITY_MISSING", "The opening presentation can be edited only while the opening is active.");
        }
        if (!mergeOpeningPresentation(base.image.opening_presentation, action)) {
          return failure("VALIDATION_FAILED", "The opening presentation edit changes nothing.");
        }
        return this.prepareTurn(access, envelope, { ...expected(envelope), version: "1.0.0", request_id: envelope.request_id,
          mode: "EDITOR", operations: [action], declared_effects: openingPresentationEffects(action), amendment: null });
      }
      if (isGenericRemixAction(action)) {
        if (prior?.receipt) return ok({ kind: "committed", record: prior.receipt });
        const beta = this.store.betaAdventure(access);
        if (!generic || beta?.modified !== access.branch_id) {
          return failure("CAPABILITY_MISSING", "Switch to Modified to edit or explore remix scenes.");
        }
        const authoring = isGenericRemixEditorAction(action);
        if (base.draft && !authoring) {
          return failure("NEEDS_APPROVAL", "Commit an initial Editor change before Play in Modified.");
        }
        if (authoring && !browserAvailable) return failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");
        if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(expected(envelope))) return stale();
        if (action.kind === "remix.rule") {
          const authority = this.authority.context(access.owner_id, base.image.snapshot.head, envelope.request_id);
          if (!authority.ok) return authority;
          if (authority.value.mode !== "EDITOR") return failure("NEEDS_APPROVAL", "Editor mode is required for rule changes.");
        }
        const { planning } = this.genericPlanning(access, base.image, true);
        if (!planning.eligible) {
          return failure("CAPABILITY_MISSING", "Generic remix actions are unavailable at a halted checkpoint.");
        }
        const mode = authoring ? "EDITOR" as const : "PLAY" as const;
        const proposal: ResolverProposal = { ...expected(envelope), version: "1.0.0", request_id: envelope.request_id,
          mode, operations: [action], declared_effects: [], amendment: null };
        if (isInteractiveRemix(action)) {
          const candidate = planGenericRemixInteraction(base.image, action, { requestId: envelope.request_id, mode, anchor: planning });
          if (!candidate.ok) return candidate;
          proposal.declared_effects = interactionEffects(candidate.value);
          proposal.interaction_anchor_digest = interactionAnchorDigest(base.image, planning);
        } else {
          proposal.declared_effects = genericRemixEffects(action, planning.anchor_id);
          const check = applyGenericRemixTransition(base.image, action, planning, canonicalDigest(proposal));
          if (!check.ok) return check;
        }
        return this.prepareTurn(access, envelope, proposal);
      }
      if (generic && action.kind !== "play") return failure("CAPABILITY_MISSING", "Edit a separate version to request an edit.");
      if (action.kind === "play") {
        if (prior?.receipt) return ok({ kind: "committed", record: prior.receipt });
        if (base.draft) return failure("NEEDS_APPROVAL", "Approve the initial directive before Play.");
        const input = action.input;
        if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(expected(envelope))) return stale();
        if (base.image.checkpoint.bridge?.owner === "remix" || base.image.generic_remix?.active_overlay_room) {
          return nativePaused(input.kind);
        }
        const native = generic || isNativeStory(base.image.checkpoint.story_sha256);
        const capability = native ? nativeInputCapability(input.kind) : fixtureCapability;
        const pending = base.image.checkpoint.native_state.pending_input.kind;
        if (input.kind !== pending) return missingCapability("Fixture input does not match the pending boundary.", "input_boundary", capability);
        const operation = input.kind === "line" ? { kind: "native.line", text: input.text } :
          { kind: "native.character", value: input.value };
        const declared = native
          ? generic ? genericCovered(nativePayload.parse(base.image.native).checkpoint, input)
            : coveredInput(base.image.checkpoint.story_sha256, nativePayload.parse(base.image.native).checkpoint, input) : ok([fixtureNativeWrite]);
        if (!declared.ok) return declared.error.status === "CAPABILITY_MISSING"
          ? missingCapability(declared.error.message, "unsupported_input", capability) : declared;
        return this.prepareTurn(access, envelope, { ...expected(envelope), version: "1.0.0", request_id: envelope.request_id,
          mode: "PLAY", operations: [operation], declared_effects: declared.value, amendment: null });
      }
      if (action.kind !== "directive") {
        if (prior?.receipt) return ok({ kind: "committed", record: prior.receipt });
        if (base.draft) return failure("NEEDS_APPROVAL", "Approve the initial directive before using overlay behavior.");
        if (!isBridgeAction(action) && action.kind !== "native.relocate" && !base.image.snapshot.world) {
          return failure("CAPABILITY_MISSING", "The session has no registered remix world.");
        }
        const authoring = isEditorAction(action);
        if (authoring && !browserAvailable) {
          return failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");
        }
        if (canonicalDigest(base.image.snapshot.head) !== canonicalDigest(expected(envelope))) return stale();
        const operation = action.kind === "overlay.generate" || action.kind === "overlay.inventory"
          ? pedestalOperation(base.image, envelope.request_id, action)
          : ok(action.kind === "overlay.speech" ? { kind: "speech.record", text: action.text } :
            action.kind === "rule.install" ? { kind: action.kind, rule: action.rule } : action);
        if (!operation.ok) return operation;
        return this.prepareTurn(access, envelope, { ...expected(envelope), version: "1.0.0", request_id: envelope.request_id,
          mode: authoring ? "EDITOR" : "PLAY", operations: [operation.value],
          declared_effects: action.kind === "native.relocate" ? relocationDeclaredEffects : [], amendment: null });
      }
      const existing = compilationRecord.safeParse(this.store.fixtureRecord("compilation", action.source_ref));
      if (existing.success && (branchKey(existing.data.proposal.head) !== branchKey(access) ||
          canonicalDigest(existing.data.interpretation) !== canonicalDigest(action.interpretation))) {
        return branchKey(existing.data.proposal.head) === branchKey(access) ? conflict() : invalid();
      }
      if (prior?.receipt) return existing.success ? ok({ kind: "committed", record: prior.receipt }) : invalid();
      if (!browserAvailable) return failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");
      const trusted = this.fixtureCompilation(access, action.source_ref);
      if (!trusted.ok) return trusted;
      const { record, context } = trusted.value;
      if (id !== requestKey({ ...record.head, request_id: record.request_id }) || canonicalDigest(record.head) !== canonicalDigest(expected(envelope))) return invalid();
      if (isNativeStory(base.image.checkpoint.story_sha256) && action.interpretation.clauses.some(({ entries }) =>
        entries.some((entry) => entry.kind === "assignment" && entry.entity_id.startsWith("native:")))) {
        this.authority.finish(record.head, record.request_id);
        return failure("CAPABILITY_MISSING", base.draft
          ? "The opening already executed. This fixture has no pre-start or native editing capability."
          : "This fixture has no native editing capability.");
      }
      const result = existing.success ? ok(existing.data.proposal) : compileDirective(context, action.interpretation);
      if (!result.ok) {
        const diagnostic = "diagnostics" in result ? result.diagnostics[0] : undefined;
        return failure(diagnostic?.code === "stale_context" ? "STALE_REVISION" : "VALIDATION_FAILED",
          diagnostic ? diagnostic.code + ": " + diagnostic.message : "Invalid directive interpretation.");
      }
      const compiled = result.value;
      if (!existing.success) this.store.saveFixtureRecord("compilation", action.source_ref, { interpretation: action.interpretation, proposal: compiled });
      if (base.draft) {
        if (prior?.stage && Date.parse(prior.stage.handle.expires_at) > this.clock()) return ok(candidateView(prior.stage));
        if (prior?.stage) return expiredEditor();
        return ok({ kind: "inactive", proposal: compiled });
      }
      if (compiled.clauses.some(({ status }) => status !== "supported")) {
        this.authority.finish(record.head, record.request_id);
        const conflicts = compiled.diagnostics.filter(({ code }) => code === "policy_conflict");
        if (conflicts.length > 0) {
          const rule_ids = [...new Set(conflicts.flatMap(({ rule_id }) => rule_id ? [publicReference("rule", rule_id)] : []))].slice(0, 16);
          return withWhy(failure("POLICY_CONFLICT", "A recorded directive conflicts with the current protected policy."),
            { code: "policy_conflict", rule_ids, capability_ids: [], evidence_ids: [] });
        }
        return failure("NEEDS_CLARIFICATION", "Record a fully supported Editor instruction separately.");
      }
      return this.prepareCompiledFixture(access, envelope, context, record.purpose, compiled, action.interpretation, null);
    });
  }

  private fixtureSubset(owner: Access["owner_id"], ref: string) {
    const parsed = sourceRecord.safeParse(this.store.fixtureRecord("source", ref));
    if (!parsed.success || parsed.data.head.owner_id !== owner || parsed.data.purpose !== "initial") return invalid();
    const { head } = parsed.data;
    const trusted = this.fixtureCompilation(head, ref);
    if (!trusted.ok) return trusted;
    const compiled = compilationRecord.safeParse(this.store.fixtureRecord("compilation", ref));
    return compiled.success ? ok({ ...trusted.value, ...compiled.data }) : invalid();
  }

  readFixtureSubset(owner: Access["owner_id"], ref: string): Result<CompilationProposal> {
    return this.atomic(() => {
      const current = this.fixtureSubset(owner, ref);
      return current.ok ? ok(current.value.proposal) : current;
    });
  }

  selectFixtureSubset(owner: Access["owner_id"], selection: z.infer<typeof subset>): Result<Preparation> {
    return this.atomic(() => {
      const current = this.fixtureSubset(owner, selection.source_ref);
      if (!current.ok) return current;
      const { record, context, proposal, interpretation } = current.value;
      if (selection.proposal_digest !== proposal.digest) return invalid();
      const selected = { version: "1.0.0" as const, proposal_digest: selection.proposal_digest, clause_ids: selection.clause_ids };
      const result = selectDirectiveSubset(context, interpretation, selected);
      if (!result.ok) return failure("NEEDS_CLARIFICATION", "Select a coherent supported subset from the displayed proposal.");
      const targetHead = this.publicFixtureHead(record.head);
      const envelope = this.fixtureEnvelope(record.head, { ...targetHead, request_id: record.request_id },
        { kind: "directive", source_ref: selection.source_ref });
      return this.prepareCompiledFixture(record.head, envelope, context, "initial", result.value, interpretation, selected);
    });
  }

  commitFixture(access: Access, request: z.infer<typeof target>, action: z.infer<typeof requestAction>,
    candidate: string, diff: string, browserAvailable: boolean, freestyle?: FreestyleGuard): Promise<Commit> {
    const owned = this.atomic(() => this.store.fixtureRecord("session", branchKey(access)) === true ? ok(undefined) : invalid());
    if (!owned.ok) return Promise.resolve(owned);
    return this.commitTurn(access, this.fixtureEnvelope(access, request, action, freestyle), candidate, undefined, { diff, browserAvailable });
  }

  inspectFixture(access: Access, query: InspectionQuery, options: FixtureRead = {}): Result<FixtureInspection> {
    return this.atomic<FixtureInspection>(() => {
      const projected = this.projectFixture(access, options, undefined, query.kind);
      if (!projected.ok) return projected;
      const { context, image, sources, editor, allRules, draft } = projected.value;
      const { checkpoint_id } = image.checkpoint;
      if (query.kind !== "facts") context.facts = [];
      if (query.kind !== "rules") { context.rules = []; delete context.behavior_rules; }
      if (query.kind !== "offers") delete context.pending_offers;
      const view: FixtureInspection = { context, receipts: [] };
      switch (query.kind) {
        case "native_objects": {
          const checkpoint = nativePayload.parse(image.native).checkpoint;
          const result = inspectFixtureObjects(image.checkpoint, checkpoint, query.object_id, editor);
          if (!result.ok) return result;
          view.native_inspection = result.value;
          const projection = context.native?.projection;
          const envelope = fixtureSynonymCheckpoint.safeParse(checkpoint);
          // This route already verified current head and fixture capability. Match only
          // objects in its current scene or inventory, even for a specific selector.
          if (projection && envelope.success) {
            try {
              const story = storyBytes();
              const index = indexZ5Story(story, nativeStory);
              const memory = index && extractQuetzalUmem(envelope.data.payload.quetzalB64, index.dynamic);
              if (index && memory) {
                const visible = new Set([...projection.visible, ...projection.inventory].map(({ id }) => id));
                view.native_inspection = { ...result.value, objects: result.value.objects.map((object) => {
                  if (!visible.has(object.legacy_id)) return object;
                  const number = Number(object.legacy_id.slice("native:object-".length));
                  const synonyms = verifiedInformSynonyms(story, memory, index, number);
                  return synonyms ? { ...object, synonyms: [...synonyms] } : object;
                }) };
              }
            } catch { /* The optional synonym data could not be verified. */ }
          }
          break;
        }
        case "fact":
          view.fact = draft ? { status: "UNRESOLVED" } : selectFact(sources, query.entity_id, query.field, editor);
          break;
        case "rule": {
          const allowed = editor ? allRules : visibleRules(sources, allRules);
          const rule = allowed.find(({ id }) => (editor && id === query.rule_id) || publicReference("rule", id) === query.rule_id);
          if (!draft && rule) view.rule = ruleSummary(rule, editor);
          break;
        }
        case "knowledge": {
          const index = !draft && (editor ? sources.index : sources.active);
          const knowledge = index && index.view.entities.get(query.actor_id)?.kind === "character" &&
            (editor || query.actor_id === index.world.player)
            ? recentKnowledge(index, query.actor_id, editor) : undefined;
          view.memories = knowledge?.entries ?? [];
          if (context.retrieval && knowledge?.limited) context.retrieval.limited = true;
          break;
        }
        case "receipt":
        case "narration": {
          const { generation_id, request_id } = query;
          const found = this.store.request(requestKey({ ...access, generation_id, request_id }))?.receipt;
          const record = found && branchKey(found.receipt) === branchKey(access) && found.receipt.generation_id === generation_id &&
            found.receipt.request_id === request_id ? found : undefined;
          if (record && (query.kind === "receipt" || record.receipt.visibility === "player")) {
            view.receipt_on_active_lineage = !draft && this.store.isAncestor(checkpoint_id, record.receipt.post_checkpoint);
          }
          if (query.kind === "receipt" && record) view.receipts = [this.viewFixtureReceipt(record, editor)];
          if (query.kind === "narration") view.narration = checkNarration(record && this.viewFixtureReceipt(record, false), query.claims);
          break;
        }
        case "history": {
          if (!draft) {
            const limit = query.limit ?? contextLimits.recent;
            const { records, scanLimited } = this.fixtureHistory(access, checkpoint_id, limit + 1);
            view.receipts = records.slice(0, limit).map((record) => this.viewFixtureReceipt(record, editor));
            if (context.retrieval && (scanLimited || records.length > limit)) context.retrieval.limited = true;
          }
          break;
        }
        case "transcript": {
          if (draft) {
            const opening = query.include_opening !== false && (query.from_revision ?? 0) === 0
              ? (() => {
                const parsed = nativePayload.safeParse(image.native);
                return parsed.success && parsed.data.opening.output.length > 0 ? parsed.data.opening.output : undefined;
              })() : undefined;
            const candidates = opening ? [{ revision: image.checkpoint.revision, generation_id: image.checkpoint.generation_id,
              request_id: null, kind: "opening" as const, input: null, native_output: opening, remix_events: [], warnings: [] }] : [];
            view.transcript = buildTranscriptPage(candidates, {
              limit: query.limit ?? 32,
              ...(query.input_offset !== undefined ? { inputOffset: query.input_offset } : {}),
              ...(query.output_offset !== undefined ? { outputOffset: query.output_offset } : {}),
              totalEntries: candidates.length,
            });
          } else {
            view.transcript = this.store.lineageTranscript(checkpoint_id, {
              ...(query.from_revision !== undefined ? { fromRevision: query.from_revision } : {}),
              ...(query.input_offset !== undefined ? { inputOffset: query.input_offset } : {}),
              ...(query.output_offset !== undefined ? { outputOffset: query.output_offset } : {}),
              ...(query.limit !== undefined ? { limit: query.limit } : {}),
              ...(query.include_opening !== undefined ? { includeOpening: query.include_opening } : {}),
              playerOnly: true,
            });
          }
          break;
        }
      }
      return ok(view);
    });
  }

  viewFixtureReceipt(record: DurableReceipt, explicitEditor?: boolean): z.infer<typeof receiptView> {
    const {
      version, session_id, branch_id, generation_id, request_id, status, revision, policy_revision,
      native_output, event_ids, narration_facts, time_cost, in_fiction_result, warnings,
    } = record.receipt;
    const interaction = record.generic_remix?.proposal.operations[0];
    const legacyInteraction = interaction?.kind === "remix.navigate" && interaction.transition === "interact" &&
      in_fiction_result === "success";
    const base = { version, session_id, branch_id, generation_id, request_id, status, revision, policy_revision,
      time_cost, in_fiction_result: legacyInteraction ? "unresolved" as const : in_fiction_result };
    const live = explicitEditor === undefined ? this.fixtureBase(record.receipt) : undefined;
    const mode = live && this.authority.context(record.receipt.owner_id, live.image.snapshot.head);
    const editor = explicitEditor ?? (mode?.ok === true && mode.value.mode === "EDITOR");
    const transition = this.store.receiptTransition(requestKey(record.receipt), record);
    const validTransition = transition && validateImage(transition.image, this.executor).ok &&
      (!transition.previous || validateImage(transition.previous, this.executor).ok) ? transition : undefined;
    const concealed = record.receipt.visibility === "owner" && !editor;
    if (!validTransition || concealed) {
      return receiptView.parse({ ...base, in_fiction_result: validTransition ? base.in_fiction_result : "unresolved",
        native_output: [], event_ids: concealed || record.generic_remix?.semantics === "interactive-v1" ||
          record.generic_remix?.semantics === "interactive-v2" ? [] : event_ids,
        narration_facts: [], warnings: [], rule_ids: [], capability_ids: [] });
    }
    let facts = narration_facts;
    const grounded = record.receipt.visibility === "player" &&
      (base.in_fiction_result !== "unresolved" || native_output.length > 0 || record.generic_remix !== undefined)
      ? groundedReceipt(legacyInteraction ? { ...record, receipt: { ...record.receipt, in_fiction_result: "unresolved" } } : record,
        validTransition) : undefined;
    const interactive = committedInteraction(record, validTransition.events);
    if ((record.generic_remix?.semantics === "interactive-v1" || record.generic_remix?.semantics === "interactive-v2") &&
        interaction && isInteractiveRemix(interaction) &&
        (interaction.kind !== "remix.navigate" || record.generic_remix.proposal.interaction_anchor_digest !== undefined) && !interactive) {
      return receiptView.parse({ ...base, in_fiction_result: "unresolved", native_output: [], event_ids: [],
        narration_facts: [], warnings: [], rule_ids: [], capability_ids: [] });
    }
    if (!interactive && record.receipt.visibility === "player" && narration_facts.length > 0) {
      if (validTransition.worldChanged) {
        facts = grounded?.notes ?? [];
      } else {
        // Preserve legacy prose and its existing exclusion of structured world notes.
        facts = narration_facts.filter((note) => !note.trimStart().startsWith("{"));
      }
    }
    if (legacyInteraction) facts = ["An interaction was attempted."];
    const genericSteps = editor ? interactive?.changes.flatMap(({ id, origin, field }) =>
      origin.kind === "rule" && origin.ruleId ? [{ rule_id: origin.ruleId, result_id: id, event_id: interactive.eventId, effect: field }] : []) : undefined;
    const steps = editor && validTransition.image.snapshot.world?.events
      .flatMap((event) => event.kind === "rule.effect" && event.revision === revision ? [event.step] : []);
    const relocation = editor && validTransition.previous && record.capability_ids.includes(relocationCapability)
      ? observeRelocation(nativePayload.parse(validTransition.previous.native).checkpoint,
        nativePayload.parse(validTransition.image.native).checkpoint, brassKeyRelocation) : undefined;
    const event = relocation?.ok && NativeRelocationEvent.safeParse(relocation.value.events[0]);
    const rule_ids = editor ? record.rule_ids : record.rule_ids.map((id) => publicReference("rule", id));
    const visibleWarnings = editor ? warnings : redactPlayerWarnings(warnings);
    return receiptView.parse({ ...base, native_output, event_ids, narration_facts: facts, warnings: visibleWarnings,
      rule_ids, capability_ids: record.capability_ids,
      ...(event && event.success ? { native_relocation: { item_id: event.data.item_id, from_id: event.data.from_id,
        to_id: event.data.to_id, pre_checkpoint: record.receipt.pre_checkpoint, post_checkpoint: record.receipt.post_checkpoint } } : {}),
      ...(grounded && grounded.claims.length > 0 ? { grounded_claims: grounded.claims,
        ...(grounded.claimsOmitted > 0 ? { claims_omitted: grounded.claimsOmitted } : {}),
        why: { code: base.in_fiction_result === "success" ? "committed" : base.in_fiction_result === "failure" ? "attempt_failed" : "unresolved",
          rule_ids: rule_ids.slice(0, 16), capability_ids: record.capability_ids.slice(0, 16),
          evidence_ids: [...new Set(grounded.claims.map(({ evidence_id }) => evidence_id))].slice(0, 16) } } : {}),
      ...(record.bridge ? { bridge: record.bridge } : {}),
      ...(record.capability_ids.includes(openingPresentationCapability) && validTransition.image.opening_presentation?.active
        ? { opening_presentation: openingPresentationContext(validTransition.image.opening_presentation) } : {}),
      ...(record.generic_remix || isGenericNative(validTransition.image.checkpoint) &&
          this.store.betaAdventure(record.receipt)?.modified === validTransition.image.checkpoint.branch_id ? (() => {
        const { inspection, legacyCandidate } = this.inspectGeneric(record.receipt, validTransition.image);
        const genericCtx = projectGenericRemixContext(validTransition.image, inspection, editor, legacyCandidate, false);
        return genericCtx ? { generic_remix: genericCtx } : {};
      })() : {}),
      ...(steps && steps.length > 0 ? { behavior_steps: steps } : {}),
      ...(genericSteps?.length ? { generic_behavior_steps: genericSteps } : {}),
      ...(interactive?.examination ? { generic_examination: interactive.examination } : {}) });
  }

  lookupApproval(access: Access, head: Head, candidate: CandidateHandle["candidate_id"]) {
    if (branchKey(access) !== branchKey(head)) return invalid();
    return this.atomic(() => this.authority.lookupApproval(access.owner_id, head, candidate));
  }

  private snapshot(access: Access, image: TurnImage, proposal: ResolverProposal, compiler: Stage["compiler"]): Result<ResolverSnapshot> {
    const checkpoint = image.checkpoint;
    if (checkpoint.bridge?.owner === "remix" || image.generic_remix?.active_overlay_room) {
      const native = proposal.operations.find(({ kind }) => kind === "native.line" || kind === "native.character");
      if (native) return nativePaused(native.kind === "native.line" ? "line" : "character");
    }
    if (proposal.operations.some(({ kind }) => kind === "native.relocate") && !validateImage(image, this.executor).ok) return invalid();
    const native = this.executor.project(structuredClone(image), structuredClone(proposal));
    if (!native.ok) return native;
    if (native.value && (native.value.identity.story_sha256 !== checkpoint.story_sha256 ||
        native.value.identity.runtime_build !== checkpoint.runtime_build ||
        native.value.identity.adapter_build !== checkpoint.adapter_build ||
        native.value.identity.checkpoint_format !== checkpoint.checkpoint_format ||
        native.value.pending.kind !== checkpoint.native_state.pending_input.kind)) return invalid();
    const entities = !isGenericNative(checkpoint) && checkpoint.story_sha256 === nativeStory && native.value
      ? nativeInventoryPlanningEntities(image.snapshot.entities, nativePayload.parse(image.native).checkpoint,
        native.value.manifest.capabilities.flatMap(({ effects }) => effects)) : ok(image.snapshot.entities);
    if (!entities.ok) return entities;
    const extension = checkpoint.bridge || proposal.operations.some(isBridgeAction) ? bridgeContext(image) : undefined;
    const beta = this.store.betaAdventure(access);
    const openingEligible = Boolean(beta && image.checkpoint.branch_id === beta.modified && isGenericOpeningActive(image));
    const genericRemix = isGenericNative(checkpoint)
      ? this.genericPlanning(access, image, Boolean(beta && image.checkpoint.branch_id === beta.modified)).planning
      : undefined;
    if (genericRemix && proposal.operations.some(isInteractiveRemix)) {
      genericRemix.interaction_anchor_digest = interactionAnchorDigest(image, genericRemix);
    }
    return ok({ ...image.snapshot, entities: entities.value, native: native.value, compiler_context: compiler,
      ...(extension ? { extension_anchor: extension } : {}),
      ...(openingEligible ? { opening_presentation: { eligible: true,
        ...(image.opening_presentation ? { current: image.opening_presentation } : {}) } } : {}),
      ...(genericRemix ? { generic_remix: genericRemix } : {}) });
  }

  private explainRejection(result: Extract<Resolution, { ok: false }> | Extract<Result<never>, { ok: false }>,
    image: TurnImage, draft: boolean, editor: boolean): Extract<Result<never>, { ok: false }> {
    if (!("trace" in result)) return result;
    const { native, sources } = this.fixtureSources(image, draft);
    const allRules = activeRules(image, this.fixtureRules(image));
    const rules = new Set((editor ? allRules : visibleRules(sources, allRules)).map(({ id }) => id));
    const capabilities = new Set(native ? [nativeInputCapability("line"), nativeInputCapability("character")] : [fixtureCapability]);
    if (image.checkpoint.story_sha256 === nativeStory) capabilities.add(pedestalCapability);
    return withWhy(result, { code: result.error.reason,
      rule_ids: result.trace.rule_ids.filter((id) => rules.has(id)).map((id) => publicReference("rule", id)).slice(0, 16),
      capability_ids: result.trace.capability_ids.filter((id) => capabilities.has(id)).slice(0, 16),
      evidence_ids: result.trace.evidence_ids.filter((id) => sources.evidence.has(id)).slice(0, 16) });
  }

  prepareTurn(access: Access, rawEnvelope: unknown, rawProposal: unknown, trustedCompiler: unknown = null): Result<Preparation> {
    const envelope = validateAccess(access, rawEnvelope);
    if (!envelope) return invalid();
    const owner = access.owner_id;
    return this.atomic<Preparation>(() => {
      const id = requestKey(envelope);
      const envelopeHash = canonicalDigest(envelope);
      const prior = this.store.request(id);
      if (prior && prior.envelope !== envelopeHash) return conflict();
      if (prior?.disposition === "freestyle-stopped") return freestyleStopped();
      const parsed = ResolverProposal.safeParse(rawProposal);
      const compiler = CompilationInput.nullable().safeParse(trustedCompiler);
      if (prior?.proposal && (!parsed.success || !compiler.success ||
          prior.proposal !== canonicalDigest(parsed.data) ||
          (prior.stage && canonicalDigest(prior.stage.compiler) !== canonicalDigest(compiler.data)))) return conflict();
      if (prior?.receipt) return ok({ kind: "committed", record: prior.receipt });
      const live = this.store.head(access);
      const image = live ?? this.store.draft(access);
      const wanted = expected(envelope);
      if (!image) return invalid();
      if (canonicalDigest(image.snapshot.head) !== canonicalDigest(wanted)) return stale();
      if (prior?.disposition === "expired") return expiredEditor();
      if (prior?.disposition === "cancelled") return cancelled();
      const reject = (result: Extract<Result<never>, { ok: false }>) => {
        this.authority.finish(wanted, envelope.request_id);
        return result;
      };
      if (!parsed.success || !compiler.success) return reject(invalid());
      const proposal = parsed.data;
      if (envelope.freestyle) {
        const operation = proposal.operations[0];
        if (!live || envelope.intent !== "play" || proposal.mode !== "PLAY" || proposal.amendment ||
            proposal.operations.length !== 1 ||
            (operation?.kind !== "native.line" && operation?.kind !== "native.character" &&
             operation?.kind !== "remix.navigate" && operation?.kind !== "remix.interact")) return invalid();
        const selection = this.checkFreestyleSelection(envelope);
        if (!selection.ok) return selection;
        const prerequisite = this.checkFreestylePrerequisite(envelope, live);
        if (!prerequisite.ok) return prerequisite;
      }
      const openingDraft = isGenericDraftEditorProposal(image, proposal);
      if (!live && (envelope.intent !== "editor" || proposal.mode !== "EDITOR" ||
          (!openingDraft && (!proposal.amendment?.selection || !compiler.data?.sources.every(({ origin }) => origin === "initial"))))) {
        return reject(failure("NEEDS_APPROVAL", "The fixture draft requires an approved initial directive."));
      }
      if (requestKey(proposal) !== id || canonicalDigest(expected(proposal)) !== canonicalDigest(wanted) ||
          Buffer.byteLength(canonicalJson([proposal, compiler.data])) > limits.checkpoint_bytes) return reject(invalid());
      const openingEdit = proposal.operations.find(({ kind }) => kind === "presentation.opening");
      if (openingEdit || envelope.input.kind === "presentation.opening") {
        if (openingEdit?.kind !== "presentation.opening" || envelope.input.kind !== "presentation.opening" ||
            proposal.operations.length !== 1 || proposal.amendment || proposal.mode !== "EDITOR" ||
            envelope.intent !== "editor" || canonicalDigest(openingEdit) !== canonicalDigest(envelope.input)) {
          return reject(failure("VALIDATION_FAILED", "An opening presentation edit must match its exact standalone Editor input."));
        }
      }
      const genericRemixOp = proposal.operations.find((op) => isGenericRemixAction(op));
      if (genericRemixOp || isGenericRemixAction(envelope.input)) {
        const expectedMode = genericRemixOp && isGenericRemixEditorAction(genericRemixOp) ? "EDITOR" : "PLAY";
        if (genericRemixOp?.kind === "remix.interact" && isSpoolThreadAction(genericRemixOp) && !envelope.freestyle) {
          return reject(failure("CAPABILITY_MISSING", "The approved thread-pinning action requires Modified Freestyle."));
        }
        if (!genericRemixOp || !isGenericRemixAction(envelope.input) || proposal.operations.length !== 1 ||
            proposal.amendment || proposal.mode !== expectedMode || envelope.intent !== expectedMode.toLowerCase() ||
            canonicalDigest(genericRemixOp) !== canonicalDigest(envelope.input)) {
          return reject(failure("VALIDATION_FAILED", "A generic remix action must match its exact standalone input."));
        }
        if (genericRemixOp.kind === "remix.navigate" && image.generic_remix?.checkpoint_suspended === true &&
            this.genericPlanning(access, image, true).planning.anchor_id === "checkpoint") {
          const target = image.generic_remix.entities.find((entity) => entity.id === genericRemixOp.target_id);
          if (genericRemixOp.transition === "take" || genericRemixOp.transition === "drop" ||
              (genericRemixOp.transition === "interact" && target && target.kind !== "location" && target.location_id === "checkpoint")) {
            return reject(failure("CAPABILITY_MISSING", "The earlier checkpoint's entities are suspended and cannot be accessed from this scene."));
          }
        }
      }
      const bridgeAction = proposal.operations.find(isBridgeAction);
      if (bridgeAction || isBridgeAction(envelope.input)) {
        const mode = bridgeAction?.kind === "bridge.author" ? "EDITOR" : "PLAY";
        if (!bridgeAction || !isBridgeAction(envelope.input) || proposal.operations.length !== 1 ||
            proposal.amendment || proposal.mode !== mode || envelope.intent !== mode.toLowerCase() ||
            canonicalJson(bridgeAction) !== canonicalJson(envelope.input)) {
          return reject(failure("VALIDATION_FAILED", "A bridge action must match its exact standalone input."));
        }
      }
      const relocation = proposal.operations.find(({ kind }) => kind === "native.relocate");
      if (relocation || envelope.input.kind === "native.relocate") {
        if (!relocation || envelope.input.kind !== "native.relocate" || proposal.operations.length !== 1 || proposal.amendment ||
            proposal.mode !== "EDITOR" || envelope.intent !== "editor" || canonicalDigest(relocation) !== canonicalDigest(envelope.input)) {
          return reject(failure("VALIDATION_FAILED", "A native relocation must match its exact standalone Editor input."));
        }
      }
      const acceptance = proposal.operations.find(({ kind }) => kind === "offer.accept");
      if (acceptance || envelope.input.kind === "offer.accept") {
        if (envelope.input.kind !== "offer.accept" || acceptance?.kind !== "offer.accept" ||
            acceptance.offer_id !== envelope.input.offer_id ||
            envelope.intent !== "play" || proposal.mode !== "PLAY" || proposal.amendment ||
            proposal.operations.length !== 1) {
          return reject(failure("VALIDATION_FAILED", "An offer acceptance must match the selected offer in its own Play turn."));
        }
      }
      const nativeInput = proposal.operations.find(({ kind }) => kind === "native.line" || kind === "native.character");
      if ((nativeInput?.kind === "native.line" && (envelope.input.kind !== "line" || envelope.input.text !== nativeInput.text)) ||
          (nativeInput?.kind === "native.character" &&
            (envelope.input.kind !== "character" || envelope.input.value !== nativeInput.value))) {
        return reject(failure("VALIDATION_FAILED", "The proposal does not match the request input boundary."));
      }
      if (proposal.operations.some((operation) => operation.kind === "speech.record" &&
          (envelope.input.kind !== "line" || envelope.input.text !== operation.text))) {
        return reject(failure("VALIDATION_FAILED", "Recorded player speech must match the request text."));
      }
      const proposalHash = canonicalDigest(proposal);

      const inspect = !proposal.amendment && proposal.operations.every(({ kind }) => kind === "inspect.entity");
      if ((envelope.intent === "inspect") !== inspect && (envelope.intent === "inspect" || inspect && envelope.intent) ||
          (envelope.intent === "editor" && proposal.mode !== "EDITOR") || (envelope.intent === "play" && proposal.mode !== "PLAY")) {
        return reject(failure("NEEDS_CLARIFICATION", "Separate Play, Editor, and read-only requests."));
      }
      if (prior?.stage && Date.parse(prior.stage.handle.expires_at) > this.clock()) {

        return ok(candidateView(prior.stage));
      }
      if (prior?.claim) return failure("ABORTED", "The expired candidate still has an active execution.", "same_request");
      if (prior?.stage?.editor) {
        this.authority.finish(wanted, envelope.request_id);
        this.store.cancel(id, "expired");
        return expiredEditor();
      }
      const snapshot = this.snapshot(access, image, proposal, compiler.data);
      if (!snapshot.ok) return reject(snapshot);
      const audience = this.authority.context(owner, wanted, envelope.request_id);
      const editorAudience = audience.ok && audience.value.mode === "EDITOR";
      const editor = proposal.mode === "EDITOR" && !inspect;
      let stage: Stage;
      if (editor) {
        const prepared = this.authority.prepare(owner, snapshot.value, proposal, []);
        if (!prepared.ok) return this.explainRejection(prepared, image, !live, editorAudience);
        const display = this.authority.display(owner, prepared.value.handle.candidate_id);
        if (!display.ok) return reject(display);
        stage = { handle: prepared.value.handle, diff: display.value.diff, diff_digest: display.value.digest,
          proposal, compiler: compiler.data, editor };
      } else {
        const resolved = this.authority.resolveWithoutGrant(owner, snapshot.value, proposal);
        if (!resolved.ok) return reject(this.explainRejection(resolved, image, !live, editorAudience));
        if (!supported(resolved.plan)) return reject(failure("CAPABILITY_MISSING", "This operation has no complete executor."));
        if (inspect) {
          const readable = new Set(resolved.plan.operations.flatMap(({ effects }) => effects.filter(({ change }) => change === "read")
            .map(({ entity_id, field }) => canonicalJson([entity_id, field]))));
          const world = image.snapshot.world;
          const facts = resolved.plan.world_mode && world
            ? proposal.operations.flatMap((operation) => operation.kind === "inspect.entity"
              ? worldInspection(world, operation.entity_id, resolved.plan.world_mode === "EDITOR", wanted.expected_revision)
                .filter(({ field }) => readable.has(canonicalJson([operation.entity_id, field])))
                .map(({ field, value }) => canonicalJson({ entity: operation.entity_id, field, value }))
              : [])
            : image.snapshot.entities.flatMap(({ id: entity, surfaces }) => surfaces.flatMap(({ field, domain, coverage, fact }) =>
            domain === "presentation" && coverage === "complete" && fact.state === "present" && readable.has(canonicalJson([entity, field])) ?
              [canonicalJson({ entity, field, value: fact.value })] : []));
          this.authority.finish(wanted, envelope.request_id);
          return ok({ kind: "inspection", facts, time_cost: 0 });
        }
        const handle = CandidateHandle.parse({ ...wanted, version: "1.0.0", request_id: envelope.request_id,
          candidate_id: "candidate:" + randomUUID(), proposal_digest: proposalHash, approval_scope: [],
          expires_at: new Date(this.clock() + 300_000).toISOString() });
        const diff = canonicalJson(jsonEvent.parse({ handle, ...resolved.plan }));
        stage = { handle, diff, diff_digest: digest(diff), proposal, compiler: compiler.data, editor };
      }
      this.store.bind(id, envelopeHash, stage);
      return ok(candidateView(stage));
    });
  }

  private plan(access: Access, image: TurnImage, stage: Stage, permit: Permit | undefined, budget: TurnBudget, draft: boolean): Result<EffectPlan> {
    const proposal = stage.proposal;
    if (canonicalDigest(proposal) !== stage.handle.proposal_digest || digest(stage.diff) !== stage.diff_digest) return invalid();
    if (Date.parse(stage.handle.expires_at) <= this.clock()) {
      return stage.editor ? expiredEditor() : restagePlay();
    }
    const snapshot = this.snapshot(access, image, proposal, stage.compiler);
    if (!snapshot.ok) return snapshot;
    const owner = access.owner_id;
    const audience = this.authority.context(owner, image.snapshot.head, proposal.request_id);
    if (stage.editor && (!permit || permit.candidate_id !== stage.handle.candidate_id || permit.diff_digest !== stage.diff_digest)) {
      return failure("NEEDS_APPROVAL", "The exact candidate needs current Editor authority.");
    }
    const result = stage.editor && permit
      ? this.authority.resolveApproved(owner, snapshot.value, proposal, permit, budget)
      : this.authority.resolveWithoutGrant(owner, snapshot.value, proposal, budget);
    if (budget.remaining() <= 0) return timedOut();
    if (!result.ok) return this.explainRejection(result, image, draft, audience.ok && audience.value.mode === "EDITOR");
    if (!supported(result.plan)) return failure("CAPABILITY_MISSING", "This operation has no complete executor.");
    if (result.plan.time === "native" && image.checkpoint.clocks.policy !== "native_running") {
      return failure("CAPABILITY_MISSING", "The native clock is paused.");
    }
    return ok(result.plan);
  }

  commitTurn(access: Access, rawEnvelope: unknown, candidateId: string, permit?: Permit,
    exact?: { diff: string; browserAvailable: boolean }): Promise<Commit> {
    const envelope = validateAccess(access, rawEnvelope);
    if (!envelope) return Promise.resolve(invalid());
    const id = requestKey(envelope);
    const hash = canonicalDigest(envelope);
    const active = this.inFlight.get(id);
    if (active) {
      if (active.digest !== hash) return Promise.resolve(conflict());
      return active.candidate === candidateId && (!exact || exact.diff === active.diff)
        ? active.promise : Promise.resolve(invalid());
    }
    const budget = turnBudget(this.monotonicClock);
    const result = this.atomic<Work | DurableReceipt>(() => {
      const request = this.store.request(id);
      if (request && request.envelope !== hash) return conflict();
      if (request?.disposition === "freestyle-stopped") return freestyleStopped();
      if (request?.receipt) {
        if (exact && (request.committed_candidate !== candidateId || request.committed_digest !== exact.diff)) return invalid();
        return ok(request.receipt);
      }
      if (exact && (!request || (request.stage && request.stage.handle.candidate_id !== candidateId))) return invalid();
      const live = this.store.head(access);
      const image = live ?? this.store.draft(access);
      const wanted = expected(envelope);
      if (!image) return invalid();
      if (canonicalDigest(image.snapshot.head) !== canonicalDigest(wanted)) return stale();
      const selection = this.checkFreestyleSelection(envelope);
      if (!selection.ok) return selection;
      if (request?.disposition === "expired") return expiredEditor();
      if (request?.disposition === "cancelled") return cancelled();
      const stage = request?.stage;
      if (!stage && request?.proposal && envelope.intent !== "editor") return restagePlay();
      if (!stage || stage.handle.candidate_id !== candidateId || request?.claim ||
          request?.proposal !== stage.handle.proposal_digest || stage.handle.request_id !== envelope.request_id) return invalid();
      if (exact && stage.diff_digest !== exact.diff) return invalid();
      if (!live && !stage.proposal.amendment?.selection && !isGenericDraftEditorProposal(image, stage.proposal)) return invalid();
      if (stage.editor && Date.parse(stage.handle.expires_at) <= this.clock()) {
        this.authority.finish(wanted, envelope.request_id);
        this.store.cancel(id, "expired");
        return expiredEditor();
      }
      let selectedPermit = permit;
      if (exact && stage.editor) {
        if (!exact.browserAvailable) return failure("NEEDS_APPROVAL", "Authenticated browser control is unavailable.");
        const approval = this.authority.lookupApproval(access.owner_id, wanted, stage.handle.candidate_id);
        if (!approval.ok) return approval;
        selectedPermit = { candidate_id: candidateId, source: "approval", reference: approval.value.grant_id, diff_digest: exact.diff };
      }
      const plan = this.plan(access, image, stage, selectedPermit, budget, !live);
      if (!plan.ok) return plan;
      const claim = randomUUID();
      this.store.claim(id, claim);
      const firstOp = plan.value.operations[0]?.operation;
      const beta = isGenericNative(image.checkpoint) ? this.store.betaAdventure(access) : undefined;
      const genericRemixAnchor = firstOp && isGenericRemixAction(firstOp)
        ? (() => {
          const { location_scope, anchor_id, persists_on_revisit, native_room_name } =
            this.genericPlanning(access, image, Boolean(beta && image.checkpoint.branch_id === beta.modified)).planning;
          return { location_scope, anchor_id, persists_on_revisit, ...(native_room_name ? { native_room_name } : {}) };
        })() : undefined;
      const storyBytes = isGenericNative(image.checkpoint) && plan.value.time === "native" ? this.store.storyFor(access) : undefined;
      return ok({ image, stage, plan: plan.value, claim, draft: !live, permit: selectedPermit, genericRemixAnchor, storyBytes });
    });
    if (!result.ok) return Promise.resolve(result);
    if ("receipt" in result.value) return Promise.resolve(ok(result.value));
    const abort = new AbortController();
    const work = result.value;
    const boundPermit = work.permit ? structuredClone(work.permit) : undefined;
    const scope = { ...access };
    const promise = Promise.resolve().then(() => this.execute(scope, envelope, work, boundPermit, abort, budget))
      .then((result) => {
        if (!result.ok && result.error.status === "ABORTED" && this.inFlight.get(id)?.cancelled) return cancelled();
        const settled = this.atomic<Commit>(() => {
          const request = this.store.request(id);
          if (!result.ok && result.error.status === "ABORTED" && request?.disposition === "cancelled") {
            return ok(cancelled());
          }
          if (request?.claim === work.claim) {
            this.store.claim(id, null);
            if (!result.ok && result.error.retry !== "same_request") {
              this.authority.finish(expected(envelope), envelope.request_id);
            }
          }
          return ok(result);
        });
        return settled.ok ? settled.value : result;
      }).finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, { digest: hash, candidate: candidateId, diff: work.stage.diff_digest, promise, abort, cancelled: false });
    return promise;
  }

  private async execute(access: Access, envelope: TurnEnvelope, work: Work, permit: Permit | undefined, abort: AbortController,
    budget: TurnBudget): Promise<Commit> {
    const { image, stage, plan, claim } = work;
    const id = requestKey(envelope);
    const expired = () => abort.signal.aborted || budget.remaining() <= 0;
    const timeout = setTimeout(() => abort.abort(new DOMException("The native turn deadline elapsed.", "TimeoutError")), budget.remaining());
    const interrupted = new Promise<ReturnType<typeof timedOut>>((resolve) => {
      if (abort.signal.aborted) resolve(timedOut());
      else abort.signal.addEventListener("abort", () => resolve(timedOut()), { once: true });
    });
    try {
      if (expired()) return timedOut();
      const valid = validateImage(image, this.executor);
      if (expired()) return timedOut();
      if (!valid.ok) return valid;
      const operation = plan.operations[0]?.operation;
      const crossing = operation && isBridgeAction(operation) ? operation : undefined;
      const openingEdit = operation?.kind === "presentation.opening" ? operation : undefined;
      const genericRemixOp = operation && isGenericRemixAction(operation) ? operation : undefined;
      const executionClaim = { identity: { owner_id: envelope.owner_id, session_id: envelope.session_id, branch_id: envelope.branch_id,
        generation_id: envelope.generation_id, request_id: envelope.request_id }, claim, candidate_id: stage.handle.candidate_id };
      const isolated = async () => {
        if (openingEdit) return executeOpeningPresentation(image, plan, stage.proposal);
        if (genericRemixOp) {
          if (!work.genericRemixAnchor) return invalid();
          return executeGenericRemix(image, plan, stage.proposal, work.genericRemixAnchor);
        }
        if (!crossing) return plan.world_mode ? executeWorld(image, plan, budget) :
          this.executor.execute(structuredClone(image), structuredClone(plan), limits, abort.signal, executionClaim);
        const candidate = executeBridge(image, plan, stage.proposal);
        if (!candidate.ok || crossing.kind !== "bridge.return") return candidate;
        const recreated = await this.executor.recreateNative?.(structuredClone(image), abort.signal, undefined, executionClaim);
        return recreated?.ok ? candidate : recreated ??
          failure("CAPABILITY_MISSING", "The paused native checkpoint cannot be recreated.");
      };
      const executed = await Promise.race([isolated(), interrupted]);
      if (expired()) return timedOut();
      if (!executed.ok) return executed;
      let releasedThread = false;
      if (isGenericNative(image.checkpoint) && plan.time === "native" && work.storyBytes) {
        const source = this.inspectionSource(access, image.checkpoint.story_sha256);
        if (!source || !source.story.equals(work.storyBytes)) return invalid();
        const options = {
          dynamicRooms: image.generic_remix?.dynamic_rooms, storySha256: image.checkpoint.story_sha256, profile: source.profile,
        };
        const beforeRaw = this.inspector.inspect(source.story, nativePayload.parse(image.native).checkpoint, options);
        const beforeInsp = qualifyGenericRoomInspection(beforeRaw, image.checkpoint);
        const afterInsp = qualifyGenericRoomInspection(this.inspector.inspect(source.story, nativePayload.parse(executed.value.native).checkpoint, options),
          image.checkpoint);
        const legacyCandidate = beforeRaw?.room.status === "verified" && beforeInsp?.room.status !== "verified"
          ? beforeRaw.room.id : undefined;
        const advanced = advanceGenericRemixOnNativePlay(image.generic_remix, beforeInsp, afterInsp, legacyCandidate);
        const retained = releaseSpoolThreadAfterNative(advanced, { checkpoint: image.checkpoint, native: executed.value.native });
        releasedThread = advanced !== retained;
        if (retained) executed.value.generic_remix = retained;
      }
      const next = buildImage(image, executed.value, plan, this.executor, budget, stage.proposal, work.genericRemixAnchor);
      if (expired()) return timedOut();
      if (!next.ok) return next;
      const candidate = next.value;
      const events = executed.value.events.map((event) => jsonEvent.parse(event));
      const bridge = bridgeReceipt(image, candidate, crossing?.kind);
      const nativeInputOps = stage.proposal.operations.filter((op) => op.kind === "native.line" || op.kind === "native.character");
      if (nativeInputOps.length > 1) return invalid();
      const nativeInputOp = nativeInputOps[0];
      const nativeInput = nativeInputOp?.kind === "native.line" ? nativeInputOp.text
        : nativeInputOp?.kind === "native.character" ? nativeInputOp.value : undefined;
      const parsedReceipt = DurableReceipt.safeParse({
        version: "1.0.0", rule_ids: plan.trace.rule_ids, capability_ids: plan.trace.capability_ids,
        ...(crossing || plan.world_mode && (candidate.checkpoint.bridge?.owner === "remix" || candidate.snapshot.world?.version === "2.0.0") ?
          { world_proposal: stage.proposal } : {}),
        ...(nativeInput !== undefined ? { input: nativeInput } : {}),
        ...(bridge ? { bridge } : {}),
        ...(isGenericNative(image.checkpoint) && plan.time === "native" ? { generic_native_advance: releasedThread ? "preserve-v3" as const : "preserve-v2" as const } : {}),
        ...(openingEdit ? { opening_presentation_semantics: "native-only-v1" as const } : {}),
        ...(genericRemixOp && work.genericRemixAnchor ? { generic_remix: { proposal: stage.proposal, anchor: work.genericRemixAnchor,
          semantics: isInteractiveRemix(genericRemixOp) ? "interactive-v2" as const : "archive-v2" as const } } : {}),
        recovery: { retry: "same_request", checkpoint: candidate.checkpoint.checkpoint_id },
        receipt: {
          ...RequestIdentity.parse(JSON.parse(id) as unknown), version: "1.0.0", status: "COMMITTED",
          revision: candidate.checkpoint.revision, policy_revision: candidate.checkpoint.policy_revision,
          pre_checkpoint: image.checkpoint.checkpoint_id, post_checkpoint: candidate.checkpoint.checkpoint_id,
          native_output: executed.value.output, event_ids: executed.value.event_ids ?? events.map(() => "event:" + randomUUID()),
          narration_facts: executed.value.facts, time_cost: plan.time === "overlay" ? 1 : executed.value.time_cost,
          in_fiction_result: executed.value.outcome, visibility: stage.editor ? "owner" : "player",
          warnings: plan.trace.semantic.filter(({ outcome }) => outcome === "best_effort").map(({ rule_id }) => "Best-effort judgment: " + rule_id),
        },
      });
      if (!parsedReceipt.success) return invalid();
      const receipt = parsedReceipt.data;
      if (genericRemixOp && isInteractiveRemix(genericRemixOp) &&
          !persistedTransitionValid(image, candidate, events, receipt, plan.proposal_digest)) return invalid();
      this.fault("before_checkpoint");
      const staged = this.atomic(() => {
        if (expired()) return timedOut();
        if (this.store.request(id)?.claim !== claim) return timedOut();
        this.store.insertCheckpoint(candidate, claim);
        return ok(undefined);
      });
      if (!staged.ok) return staged;
      this.fault("after_checkpoint");
      const committed = this.atomic(() => {
        if (expired()) return timedOut();
        const request = this.store.request(id);
        if (request?.claim !== claim || request.stage?.handle.candidate_id !== stage.handle.candidate_id) return timedOut();
        const live = this.store.head(access);
        const current = work.draft && !live ? this.store.draft(access) : live;
        if (!current || current.checkpoint.checkpoint_id !== image.checkpoint.checkpoint_id) return stale();
        const selection = this.checkFreestyleSelection(envelope);
        if (!selection.ok) return selection;
        const fresh = this.plan(access, current, request.stage, permit, budget, work.draft);
        if (!fresh.ok) return fresh;
        if (canonicalDigest(jsonEvent.parse(fresh.value)) !== canonicalDigest(jsonEvent.parse(plan))) return invalid();
        if (expired()) return timedOut();
        if (permit && stage.editor) {
          const consumed = this.authority.consume(access.owner_id, image.snapshot.head, permit, envelope.request_id);
          if (!consumed.ok) return consumed;
        }
        const updated = this.authority.setHead(candidate.snapshot.head, plan.amendment ? "protected_scope" : "publish");
        if (!updated.ok) throw new RejectPublication(updated);
        this.store.publish(id, claim, current, candidate, receipt, events, stage, work.draft);
        this.fault("before_commit");
        if (expired()) throw new RejectPublication(timedOut());
        return ok(receipt);
      });
      if (committed.ok) this.fault("after_commit");
      return committed;
    } catch {
      return unavailable();
    } finally {
      clearTimeout(timeout);

    }
  }

  cancelTurn(access: Access, rawEnvelope: unknown, candidateId: string): Result<void> {
    const envelope = validateAccess(access, rawEnvelope);
    if (!envelope) return invalid();
    const id = requestKey(envelope);
    const stopped = this.atomic<boolean>(() => {
      const request = this.store.request(id);
      if (!request || request.envelope !== canonicalDigest(envelope)) return invalid();
      if (request.receipt) return ok(false);
      if (request.cancelled) return ok(request.disposition === "cancelled");
      if (request.stage?.handle.candidate_id !== candidateId) return invalid();
      if (request.stage.editor) this.authority.revokeCandidate(access.owner_id, candidateId);
      this.authority.finish(expected(envelope), envelope.request_id);
      this.store.cancel(id);
      return ok(true);
    });
    if (!stopped.ok) return stopped;
    const active = this.inFlight.get(id);
    if (stopped.value && active) {
      active.cancelled = true;
      active.abort.abort();
    }
    return ok(undefined);
  }

  collectAbandoned(): Result<number> { return this.atomic(() => ok(this.store.collect(this.clock()))); }
}

