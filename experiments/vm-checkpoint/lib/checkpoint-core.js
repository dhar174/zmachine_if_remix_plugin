'use strict';
// ==============================================================================
// checkpoint-core.js -- capture and restore of a live vendored-ifvms ZVM at an
// input boundary (G1-B probe, Issue #12).  Experimental probe code, NOT a
// production adapter or a product checkpoint format.
// ------------------------------------------------------------------------------
// Mechanism (pinned to vendored ifvms revision in identity.runtimeRevision):
//
//   capture: vm.save_file(vm.pc, 1) produces the upstream Quetzal chunks
//   (IFhd identity + UMem raw dynamic memory + Stks in-use call stack) -- the
//   same primitives upstream's Dialog autosave uses.  Everything Quetzal does
//   not cover is serialized explicitly beside it: xorshift RNG seed and mode,
//   the plain-data `io` object, the pending read_data + its buffer, window
//   text/cursor state, the published output transcript, and the request log.
//
//   restore: a FRESH ZVM is constructed from the pinned story bytes and runs
//   its normal start() (so windows/origram/stack exist), then the checkpoint
//   replaces the fresh state: restore_file() rebuilds memory/stacks/pc and
//   re-verifies story identity (returns 0 -> E_STORY_QUETZAL), io/read_data/
//   seed are re-applied AFTER restore_file because its update_header() call
//   zeroes the RNG seed (upstream do_autorestore does the same), the pending
//   Glk request is re-issued against the restored read_data buffer, and the
//   shim's published transcript is overwritten with the serialized one so
//   restore neither republishes the opening text nor loses prior output.
//   Transient fresh-run state (opening output, startup request log, undo
//   entries) is discarded, matching upstream autosave semantics for undo.
//
//   What is deliberately NOT preserved (declared, tested, not silent):
//   in-memory undo history (upstream autosave drops it too), timed input,
//   sound, graphics, Glk file streams, and caches. Startup-derived caches can
//   survive restore; later code/text entries are populated lazily. Mutable
//   dependency histories are unqualified, not generally detected here (#47).
// ==============================================================================

const { createIfvmsAdapter, getAdapterStoryIdentity, REVISION } = require('../../vm-io/adapters/ifvms-adapter.js');
const { implementationIdentity, wireIdentity, capabilityStatement } = require('./checkpoint-contract.js');
const {
    FORMAT, SCHEMA_VERSION, CheckpointError,
    sha256Hex, cloneJson, canonicalEnvelopeString, validateEnvelope,
} = require('./checkpoint-format.js');

// Serialize the live interpreter state at an input boundary into an envelope.
// The adapter must currently be settled at a boundary (line/char request
// pending) or halted.  `context` = { storySha256, storySize }.
function captureCheckpoint(adapter, context) {
    const storyIdentity = getAdapterStoryIdentity(adapter);
    if (!storyIdentity) throw new CheckpointError('E_RUNTIME', 'capture requires an adapter created by the active ifvms module');
    if (!context || context.storySha256 !== storyIdentity.storySha256 || context.storySize !== storyIdentity.storySize) {
        throw new CheckpointError('E_STORY', 'capture story identity does not match the adapter original story bytes');
    }
    const { state, vm } = adapter.__g1bInternals();

    const halted = !!(state.halted || vm.quit);
    const tail = state.requestLog.length ? state.requestLog[state.requestLog.length - 1] : null;
    let kind;
    if (halted) {
        kind = 'halted';
    } else if (!tail || tail.answeredWith !== null) {
        throw new CheckpointError('E_NOT_AT_BOUNDARY', 'VM is not waiting at a line/char input boundary and is not halted');
    } else {
        kind = tail.request === 'char' ? 'char' : 'line';
    }

    // Unseeded capture is refused at the source, not just at restore: with
    // seed 0 the interpreter draws from this process's Math.random, whose
    // state a checkpoint can neither capture nor reconstruct -- restoring
    // would silently switch the RNG semantics to the restoring process's
    // entropy (state-and-vm-bridge §8; Issue #12 requires unsupported modes
    // to fail explicitly).  Seeded mode is the supported deterministic path.
    if (vm.xorshift_seed === 0) {
        throw new CheckpointError('E_RNG',
            'cannot checkpoint an unseeded interpreter: draws come from host Math.random whose state is not reconstructable; put the game in seeded mode first (e.g. the fixture SEED command)');
    }

    assertLiveWindowTopology(vm);

    // Upstream primitive: full Quetzal (IFhd + UMem + Stks) at the current pc.
    const quetzal = Buffer.from(vm.save_file(vm.pc, 1));

    // Interpreter-owned header fields (flags 1/2, screen dimensions and font
    // units, spec revision) live in dynamic memory but are RECOMPUTED by
    // update_header() on every restart/restore -- and the recomputation is
    // window-set-dependent (screen height = sum of window heights), so a
    // restored instance recomputes different bytes than the source last
    // published (observed: 0x20/0x24 = 24 at capture vs 48 after restore
    // because the source computed them before the game opened the upper
    // window).  The source's header block is therefore checkpointed and
    // written back verbatim after restore_file.
    const headerBlock = Buffer.from(vm.m.getUint8Array(0, 0x40));

    const payload = {
        quetzalB64: quetzal.toString('base64'),
        headerBlockB64: headerBlock.toString('base64'),
        rng: {
            seed: vm.xorshift_seed | 0,
            mode: 'seeded', // unseeded capture is refused above (E_RNG)
        },
        io: cloneJson(vm.io),
        readData: kind === 'halted' ? null : cloneJson(vm.read_data),
        windows: windowsPayload(vm),
        publishedOutput: {
            output: state.output,
            gridOutput: state.gridOutput,
        },
        // The trailing entry at a boundary is the pending request itself; the
        // restore path re-issues it, so it is omitted here and regenerated.
        requestLog: cloneJson(kind === 'halted' ? state.requestLog : state.requestLog.slice(0, -1)),
        vmFlags: {
            quit: !!vm.quit,
        },
        undo: {
            preserved: false,
            reason: 'in-memory undo history is dropped on restore, matching upstream ifvms autosave semantics',
        },
    };

    const envelope = {
        format: FORMAT,
        version: SCHEMA_VERSION,
        identity: {
            storySha256: storyIdentity.storySha256,
            storySize: storyIdentity.storySize,
            ...(context.legacyWireIdentity ? wireIdentity(context.genericWireIdentity) : implementationIdentity()),
            schema: SCHEMA_VERSION,
        },
        boundary: kind === 'line'
            ? { kind, maxlen: tail.maxlen }
            : { kind },
        payload,
        integrity: {
            algorithm: 'sha256',
            envelopeSha256: '',
        },
        capabilities: capabilityStatement(),
    };
    envelope.integrity.envelopeSha256 = sha256Hex(canonicalEnvelopeString(envelope));

    // Self-validate the data contract using the same rulebook as restore.
    // Fresh-start window compatibility additionally needs a fresh interpreter
    // and is checked only at restore (#47); capture is not that proof. Beyond digest
    // honesty this refuses AT THE SOURCE the I/O surfaces schema v2 cannot
    // carry (mirroring the E_RNG policy): a nonempty memory-output-stream
    // stack (pending output_stream 3 writes), file-backed
    // transcript/command-recording state (open Glk stream references),
    // redirected input, or nonzero timed-input operands.  The fixture does
    // not exercise these surfaces; a story that does cannot be checkpointed
    // at such a boundary in v2 -- fail explicitly, not silently.
    validateEnvelope(envelope, {
        storySha256: context.storySha256,
        storySize: context.storySize,
        runtimeRevision: REVISION,
        legacyWireIdentity: context.legacyWireIdentity,
        genericWireIdentity: context.genericWireIdentity,
        allowSafeOverlappingParseTable: context.allowSafeOverlappingParseTable,
    });
    return envelope;
}

function windowsPayload(vm) {
    const win = (w) => (w ? { text: w.text, cursorX: w.cursorX, cursorY: w.cursorY, rock: w.rock } : null);
    return {
        main: win(vm.mainwin),
        upper: win(vm.upperwin),
        status: win(vm.statuswin),
    };
}

// Restore into a FRESH interpreter built from the pinned story bytes.  The
// envelope's data contract is validated before VM construction. Fresh-start
// topology qualification is checked afterward, still inside the isolated
// candidate and before restored requests/readiness (#47).
// Returns the restored adapter (same interface as createIfvmsAdapter).
function restoreCheckpoint(envelope, storyBytes, expected = {}, createAdapter = createIfvmsAdapter) {
    // Derive identity from the supplied story bytes, never from the envelope
    // or a caller's expected digest. The caller may impose matching expected
    // values, but cannot override the actual story or pinned runtime.
    const trustedStory = Buffer.from(storyBytes);
    const actualStorySha256 = sha256Hex(trustedStory);
    if (expected.storySha256 !== undefined && expected.storySha256 !== actualStorySha256
        || expected.storySize !== undefined && expected.storySize !== trustedStory.length) {
        throw new CheckpointError('E_STORY', 'expected story identity does not match supplied story bytes');
    }
    if (expected.runtimeRevision !== undefined && expected.runtimeRevision !== REVISION) {
        throw new CheckpointError('E_RUNTIME', 'expected runtime revision does not match the active implementation');
    }
    validateEnvelope(envelope, {
        storySha256: actualStorySha256,
        storySize: trustedStory.length,
        runtimeRevision: REVISION,
        storyBytes: trustedStory,
        legacyWireIdentity: expected.legacyWireIdentity,
        genericWireIdentity: expected.genericWireIdentity,
        allowSafeOverlappingParseTable: expected.allowSafeOverlappingParseTable,
    });

    // The vendored ZVM mutates the story buffer in place: ZVM.prepare wraps
    // the given bytes in the live MemoryView (this.m) and every dynamic-memory
    // write lands in that buffer.  Each interpreter therefore gets its OWN
    // copy -- passing a shared Buffer would leak one instance's game state
    // into the next (observed: a second in-process start saw the first run's
    // taken key and turn counter).  Copies are cheap at fixture size.
    const storyCopy = Buffer.from(trustedStory);
    const adapter = createAdapter(storyCopy);
    const { state, vm, Glk, settle } = adapter.__g1bInternals();

    // Normal startup: identify, restart, run to the FIRST input boundary.  The
    // fresh run's transcript/request state is transient and fully replaced
    // below; it also guarantees restore_file finds windows, origram and a
    // pristine stack, exactly like upstream's autorestore path.
    const opening = adapter.start();
    if (createAdapter !== createIfvmsAdapter && (opening.errors.length || opening.unexpectedGlk.length)) {
        throw new CheckpointError('E_OPENING', 'cannot recreate the generic startup');
    }
    assertMatchingWindowTopology(vm, envelope.payload.windows);

    // Core VM state: memory, stacks, frames, pc.  A Quetzal IFhd mismatch
    // (wrong story bytes) returns 0 -> explicit rejection.
    const quetzalBuf = Buffer.from(envelope.payload.quetzalB64, 'base64');
    const ab = quetzalBuf.buffer.slice(quetzalBuf.byteOffset, quetzalBuf.byteOffset + quetzalBuf.byteLength);
    const rc = vm.restore_file(ab, 1);
    if (rc === 0) {
        throw new CheckpointError('E_STORY_QUETZAL', 'quetzal IFhd does not match the loaded story (wrong story bytes)');
    }
    // Native restore can itself affect windows (notably the v3 collapse).
    assertMatchingWindowTopology(vm, envelope.payload.windows);

    // Interpreter-owned header fields: restore the source's block verbatim
    // (see captureCheckpoint for why update_header()'s recomputation is not
    // accepted).  restore_file has already applied the UMem image, so this
    // only repairs the fields its update_header() call rewrote.
    const headerBlock = Buffer.from(envelope.payload.headerBlockB64, 'base64');
    if (headerBlock.length !== 0x40) {
        throw new CheckpointError('E_STRUCTURE', 'header block must be exactly 0x40 bytes');
    }
    vm.ram.setUint8Array(0, headerBlock);

    // Transient fresh-run leftovers that must not leak into the restored game.
    vm.undo = [];
    vm.undo_len = 0;

    // I/O state (plain data: selectors, streams, transcript, upper-window
    // bookkeeping).  Applied after restore_file so its header update cannot
    // overwrite restored flags.
    vm.io = cloneJson(envelope.payload.io);
    assertLiveWindowTopology(vm);

    // RNG: re-applied AFTER restore_file because update_header() zeroes the
    // seed (upstream do_autorestore re-applies the seed for the same reason).
    vm.xorshift_seed = envelope.payload.rng.seed | 0;

    // Halt state: the fresh instance sits at its own first prompt; a restored
    // halted checkpoint must refuse further input through the SAME shared
    // halt predicate the adapter uses for send() (state.halted || vm.quit).
    if (envelope.boundary.kind === 'halted') {
        vm.quit = true;
        state.halted = true;
        state.requestLog = cloneJson(envelope.payload.requestLog);
    } else {
        // Request log first (without the pending entry), then re-issue the
        // pending request so the shim records it again -- the final log is
        // byte-identical to the source's.
        state.requestLog = cloneJson(envelope.payload.requestLog);
        const rd = cloneJson(envelope.payload.readData);
        vm.read_data = rd;
        const win = vm.io.currentwin ? vm.upperwin : vm.mainwin;
        if (envelope.boundary.kind === 'line') {
            Glk.glk_request_line_event_uni(win, rd.buffer, envelope.boundary.maxlen);
        } else {
            Glk.glk_request_char_event_uni(win);
        }
    }

    // Window text/cursor + published transcript: overwrite whatever the fresh
    // startup printed so nothing is republished and nothing is lost.  The
    // shim's per-window buffers are the same objects the VM holds
    // (vm.mainwin/upperwin/statuswin), so writing here repairs both views.
    applyWindows(vm, envelope.payload.windows);
    state.output = envelope.payload.publishedOutput.output;
    state.gridOutput = envelope.payload.publishedOutput.gridOutput;
    // Sync the adapter's output-delta watermark to the restored transcript so
    // the first post-restore delta contains only NEW output (never a replay of
    // the published prefix).
    settle();

    return adapter;
}

function applyWindows(vm, windows) {
    const apply = (w, saved) => {
        if (!!w !== !!saved) throw new CheckpointError('E_WINDOW_TOPOLOGY', 'window presence changed before applying saved content');
        if (!saved) return;
        w.text = saved.text;
        w.cursorX = saved.cursorX;
        w.cursorY = saved.cursorY;
    };
    apply(vm.mainwin, windows.main);
    apply(vm.upperwin, windows.upper);
    apply(vm.statuswin, windows.status);
}

// Only the pinned shim's main/upper/status roles are qualified. No window
// creation, cache repair, real geometry restoration, or general Glk support.
function assertLiveWindowTopology(vm) {
    for (const [name, type, rock] of [['mainwin', 3, 201], ['upperwin', 4, 203], ['statuswin', 4, 202]]) {
        const win = vm[name];
        if (!win) {
            if (name === 'mainwin') throw new CheckpointError('E_WINDOW_TOPOLOGY', 'live main window is missing');
            continue;
        }
        if (win.type !== type || win.rock !== rock
            || (name === 'mainwin' ? win.parent != null : win.parent !== vm.mainwin)) {
            throw new CheckpointError('E_WINDOW_TOPOLOGY', 'live ' + name + ' does not match its pinned shim role');
        }
    }
    if (vm.io.currentwin === 1 && !vm.upperwin) {
        throw new CheckpointError('E_WINDOW_TOPOLOGY', 'selected upper window is missing');
    }
}

function assertMatchingWindowTopology(vm, saved) {
    assertLiveWindowTopology(vm);
    for (const [role, name] of [['main', 'mainwin'], ['upper', 'upperwin'], ['status', 'statuswin']]) {
        const win = vm[name], entry = saved[role];
        if (!!win !== !!entry || win && win.rock !== entry.rock) {
            throw new CheckpointError('E_WINDOW_TOPOLOGY', 'saved ' + role + ' window does not match fresh-start topology');
        }
    }
}

module.exports = { captureCheckpoint, restoreCheckpoint, capabilityStatement };
