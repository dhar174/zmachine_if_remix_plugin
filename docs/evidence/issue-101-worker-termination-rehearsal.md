# Native worker termination rehearsal

This is a local #101 test of the fixture worker's process boundary. It uses the verified licensed service archive and the exact seeded story. An external test broker relays a bounded request to each fresh container. A parent process in the worker container records its child's exit value and signal separately. The parent captures the worker's standard streams as data. No production launcher, public endpoint, or actual ChatGPT client participates. [Containment issue](https://github.com/dhar174/zmachine_if_remix_plugin/issues/101) · [Threat model](../security/threat-model.md#separated-linux-native-worker-rehearsal)

## Stage the fixed local image

Run these PowerShell blocks on a machine with Docker Engine, a compatible host `node` executable, and the reviewed Node 24 Linux image. Record the host Node version. Both recorded runs used Windows Node 24.13.0 to run the broker. Set `$archive` to the exact retained service archive from composition `0a8d28734b133fd683c789532b565c2fe904dd0c`. Set `$modules` to the production-only dependency directory from that archive's reviewed offline install. The [package procedure](https://github.com/dhar174/zmachine_if_remix_plugin/blob/e3aff4346a247575779e86fa6d8ca904fbd261d8/docs/contracts/issue-32-service-package-v1.md#re-run-the-confined-linux-rehearsal) covers the package and dependency checks. Mount or copy only those two named local inputs. The setup container uses no network.

```powershell
$base = 'sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d'
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -ne 'ed84120f58bf0d79c8f3d234f458cb89c0a2fa967f895f7e021e4ab3e2d3abdd') { throw 'Package digest mismatch' }
if (-not (Test-Path -LiteralPath $modules -PathType Container)) { throw 'Installed dependency directory unavailable' }
$name = 'zirp-101-typed-exit-stage-' + [guid]::NewGuid().ToString('N')
$setup = docker create --pull never --network none --name $name --label 'org.zirp.rehearsal=typed-exit-only' --entrypoint /bin/sh $base -c 'set -eu; mkdir /fixture; tar -xf /tmp/fixture.tar -C /fixture; cp -r /tmp/zirp-runtime-dependencies /fixture/engine/node_modules; rm /tmp/fixture.tar; rm -r /tmp/zirp-runtime-dependencies; test -f /fixture/engine/dist/native/worker.js; test -f /fixture/engine/node_modules/zod/package.json'
if ($LASTEXITCODE -ne 0 -or $setup -notmatch '^[0-9a-f]{64}$') { throw 'Could not stage exact worker image' }
try {
  docker cp $archive "${setup}:/tmp/fixture.tar"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  docker cp $modules "${setup}:/tmp/zirp-runtime-dependencies"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  docker start --attach $setup
  if ($LASTEXITCODE -ne 0) { throw 'Worker image staging failed' }
  $image = docker commit --change 'LABEL org.zirp.rehearsal=typed-exit-only' $setup
  if ($LASTEXITCODE -ne 0 -or $image -notmatch '^sha256:[0-9a-f]{64}$') { throw 'Could not record isolated worker-only image' }
  docker image inspect --format '{{.Id}} {{.Os}} {{.Architecture}} {{index .Config.Labels "org.zirp.rehearsal"}}' $image
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  docker container rm $setup
  if ($LASTEXITCODE -ne 0) { throw 'Disposable worker image setup container could not be removed' }
}
$remaining = docker ps -a --filter "id=$setup" --quiet
if ($LASTEXITCODE -ne 0 -or $remaining) { throw 'Setup container remained' }
'Verified setup container removal.'
```

## Cancel a running turn

Start with the image from [Stage the fixed local image](#stage-the-fixed-local-image). From the root of #30 source revision `4dac9185af67c6f800fb7ceed430bc10a8ecd225`, run `npm --prefix engine run build`. The checked coordinator digest below identifies the only compiled file replaced in the rehearsal image. The seeded story and the compiled adapter keep their recorded digests. The replacement image is a test input for coordinator behavior.

```powershell
$ErrorActionPreference = 'Stop'
$proofBase = $image
if ($proofBase -notmatch '^sha256:[0-9a-f]{64}$') { throw 'Stage the source archive image first' }
$proofService = (Resolve-Path -LiteralPath engine/dist/turn/service.js).Path
$expected = 'edaabf7ff22638cbbe430eadcc086e07f843f444df69a82d480c55a4ba6f1e8a'
if ((Get-FileHash -LiteralPath $proofService -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'Compiled coordinator digest mismatch' }
$name = 'zirp-101-cancel-stage-' + [guid]::NewGuid().ToString('N')
$setup = docker create --pull never --network none --name $name --label 'org.zirp.rehearsal=explicit-cancel-only' --entrypoint /usr/local/bin/node $proofBase -e 'process.exit(0)'
if ($LASTEXITCODE -ne 0 -or $setup -notmatch '^[0-9a-f]{64}$') { throw 'Setup container creation failed' }
try {
  docker cp $proofService "${setup}:/fixture/engine/dist/turn/service.js"
  if ($LASTEXITCODE -ne 0) { throw 'Setup coordinator replacement failed' }
  $image = docker commit --change 'LABEL org.zirp.rehearsal=explicit-cancel-only' $setup
  if ($LASTEXITCODE -ne 0 -or $image -notmatch '^sha256:[0-9a-f]{64}$') { throw 'Test-only image commit failed' }
  docker image inspect --format '{{.Id}} {{.Os}} {{.Architecture}} {{index .Config.Labels "org.zirp.rehearsal"}}' $image
  if ($LASTEXITCODE -ne 0) { throw 'Test-only image inspect failed' }
} finally {
  docker container rm $setup
  if ($LASTEXITCODE -ne 0) { throw 'Setup container could not be removed' }
}
$remaining = @(docker ps -a --filter "id=$setup" --quiet)
if ($LASTEXITCODE -ne 0 -or $remaining.Count) { throw 'Setup container remained' }
'Verified setup replacement and container cleanup.'
```

Set `$mode = 'controlled-cancel'` and run the broker block under [Run the two termination tests](#run-the-two-termination-tests). The test waits for the child to report readiness and checks that SQLite holds the pending claim. The coordinator then cancels the running request and the test broker signals that named test container. Its parent forwards `SIGTERM` to the child and reports the child close result.

On the archive-only baseline, the running request returned `ABORTED` with `same_request`, then the reopened coordinator refused that request with `ABORTED` and `none`. The child reported `{code: null, signal: "SIGTERM"}` and the broker had relayed the close result 188 ms after cancellation. The scope of the defect was the retry advice in the original response. The cancelled request did not publish.

After the scoped fix, both the running request and the reopened coordinator returned `ABORTED` with `none`. The parent again reported the child's `SIGTERM` and the broker had relayed the close result 187 ms after cancellation. The head checkpoint reference, checkpoint IDs, digests and publication flags, and event count stayed unchanged. The cancelled request remained recorded with its stage, claim and receipt cleared. A fresh request committed the brass-key take, cost one native turn and replayed its exact receipt after SQLite reopened. The shared broker block reproduced the cancellation assertions on the corrected image with a 232 ms interval to the relayed close. The separate CPU-limit control on the same corrected image returned `ABORTED` with `same_request` in 1,457 ms, then committed one identical retry and replayed its receipt after reopening SQLite.

The archive-only run used image `sha256:ecca7cb373a26e7716956ccdfed1e843842fe281778f92229d362cbd570d6558`. The corrected image was `sha256:c49103bc0215768c079a12bdfdafecd69279e95d7dd0de1f3a853958b06537e0`. Executing all three PowerShell blocks from this file created a fresh archive image `sha256:597bfa7b5ea00c0e5f3952944e80b91be9403ffadaf7d1632dbf117772b394e3` and corrected image `sha256:b66c1bbec743b798c0ff70e61ed7f277f39a55a19a96f01c2e557722e39e4686`. The fresh controlled run reproduced the same outcome and relayed the child close after 189 ms. The refreshed broker block also passed the `cpu-limit` and `normal-137` controls on the first corrected image, with 1,471 ms and 463 ms fault response times. A post-run inventory verified all four test images and the labeled containers were absent, with the pinned Node base present. The broker's host ran Windows Node 24.13.0 and Docker Engine 29.8.0. Both Linux containers ran Node 24.23.0. The seeded fixture digest was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b` and the adapter digest was `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The cancellation uses the coordinator method directly; production supervision still requires bounded handling when its reporting parent disappears.

## Run the two termination tests

Set `$mode = 'cpu-limit'` and run the following block. Then set `$mode = 'normal-137'` and run it again. The controlled cancellation run uses this same block after preparing the corrected image. All modes use one CPU, 192 MiB, zero swap, 64 PIDs, a read-only root, no external network, and no Docker socket. The coordinator alone has a disposable SQLite tmpfs. The injected child code runs a fixed computation under a configured one-second CPU limit or exits normally with code 137. The cancellation case waits at startup for the owner-scoped coordinator call. Workers otherwise run the unchanged compiled fixture code.

```powershell
$env:ZIRP_PROBE_DOCKER_EXE = (Get-Command docker -ErrorAction Stop).Source
$env:ZIRP_PROBE_WORKER_IMAGE = $image
if ($mode -notin @('cpu-limit','normal-137','controlled-cancel')) { throw 'Set a supported probe mode' }
$env:ZIRP_PROBE_FAILURE_MODE = $mode
$env:ZIRP_PROBE_RUN_ID = 'zirp101-broker-' + [guid]::NewGuid().ToString('N')
@'
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { performance } = require('node:perf_hooks');
const docker=process.env.ZIRP_PROBE_DOCKER_EXE;
const image=process.env.ZIRP_PROBE_WORKER_IMAGE;
const runId=process.env.ZIRP_PROBE_RUN_ID;
const faultMode=process.env.ZIRP_PROBE_FAILURE_MODE;
assert.ok(['cpu-limit','normal-137','controlled-cancel'].includes(faultMode));
const controllingCancel=faultMode==='controlled-cancel';
const workerSupervisor="const { spawn } = require('node:child_process');\nconst max=1048576;\nconst child=spawn(process.execPath,process.argv.slice(1),{env:{},stdio:['pipe','pipe','pipe']});\nconst stdout=[];const stderr=[];let size=0;let errorSize=0;let overflow=false;let ready=false;\nprocess.on('SIGTERM',()=>child.kill('SIGTERM'));\nchild.stdout.on('data',chunk=>{size+=chunk.length;if(size<=max)stdout.push(chunk);else{overflow=true;child.kill();}});\nchild.stderr.on('data',chunk=>{errorSize+=chunk.length;if(errorSize<=16384){stderr.push(chunk);if(!ready&&Buffer.concat(stderr).toString()==='ZIRP_TEST_CHILD_READY\\n'){ready=true;process.stdout.write(JSON.stringify({kind:'ready'})+'\\n');}}else{overflow=true;child.kill();}});\nchild.stdin.on('error',error=>{if(error.code!=='EPIPE'){overflow=true;child.kill();}});\nchild.once('error',()=>{overflow=true;});\nprocess.stdin.pipe(child.stdin);\nchild.once('close',(code,signal)=>{\n  process.stdout.write(JSON.stringify({kind:'child_close',code,signal,overflow,stdout:Buffer.concat(stdout).toString('base64'),stderr:Buffer.concat(stderr).toString('base64')})+'\\n');\n});";
const limits=['--network','none','--ipc','none','--cgroupns','private','--cpus','1','--memory','192m','--memory-swap','192m',
 '--pids-limit','64','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges'];
const nativeArgs=['--max-old-space-size=128','--permission','--allow-fs-read=/fixture/engine/dist/',
 '--allow-fs-read=/fixture/engine/node_modules','--allow-fs-read=/fixture/engine/package.json',
 '--allow-fs-read=/fixture/experiments/vm-checkpoint','--allow-fs-read=/fixture/experiments/vm-io',
 '--allow-fs-read=/fixture/tests/fixtures/zmachine/fixture.z5','/fixture/engine/dist/native/worker.js'];
const coordinatorProgram=`
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {syncBuiltinESMExports} from 'node:module';
import {performance} from 'node:perf_hooks';
import {createInterface} from 'node:readline';
import {PassThrough} from 'node:stream';
const write=data=>process.stdout.write(JSON.stringify(data)+'\\n');
const inFlight=new Map();
const controllingCancel=${controllingCancel};
let ready, drained;
const readyPromise=new Promise(resolve=>{ready=resolve;});
const drainedPromise=new Promise(resolve=>{drained=resolve;});
const lines=createInterface({input:process.stdin});
lines.on('line',line=>{
 const {kind,id,output,error,code,signal}=JSON.parse(line); const child=inFlight.get(id); assert.ok(child);
 if(kind==='ready'){assert.equal(id,3);ready();return;}
 inFlight.delete(id); child.stdout.end(Buffer.from(output,'base64')); child.stderr.end(Buffer.from(error,'base64')); child.emit('close',code,signal);
 if(controllingCancel&&id===3){assert.equal(code,null);assert.equal(signal,'SIGTERM');drained();}
});
let sequence=0; let service;
const original=childProcess.spawn;
childProcess.spawn=(command,args,options)=>{
 if(command!==process.execPath||args?.at(-1)!=='/fixture/engine/dist/native/worker.js') return original(command,args,options);
 const id=++sequence; const proxy=new EventEmitter(); const buffered=[];
 proxy.stdin=new PassThrough(); proxy.stdout=new PassThrough(); proxy.stderr=new PassThrough();
 proxy.stdin.on('data',chunk=>buffered.push(chunk));
 proxy.stdin.on('end',()=>write({kind:'worker',id,input:Buffer.concat(buffered).toString('base64')}));
 proxy.kill=()=>{write({kind:'cancel',id}); return true;};
 inFlight.set(id,proxy); return proxy;
};
syncBuiltinESMExports();
function take(result){assert.ok(result.ok,JSON.stringify(result.error));return result.value;}
function persisted(){const db=new DatabaseSync('/tmp/worker-proof.sqlite',{readOnly:true});try{return {heads:db.prepare('SELECT checkpoint FROM heads').all(),images:db.prepare('SELECT id,digest,published FROM checkpoints ORDER BY id').all(),requests:db.prepare('SELECT cancelled,stage,receipt,claim FROM requests ORDER BY id').all(),events:db.prepare('SELECT COUNT(*) AS count FROM events').get()};}finally{db.close();}}
try {
 const {openNativeFixture,createNativeFixtureExecutor}=await import('/fixture/engine/dist/native/executor.js');
 const {nativePayload,validateCheckpoint}=await import('/fixture/engine/dist/native/checkpoint.js');
 const {coveredInput}=await import('/fixture/engine/dist/native/profiles.js');
 const {TurnService}=await import('/fixture/engine/dist/turn/service.js');
 const started=performance.now(); const initial=take(await openNativeFixture('owner:separate-worker-proof'));
 const bootstrap_ms=Math.round(performance.now()-started);
 const {story_sha256,adapter_build}=initial.checkpoint;
 validateCheckpoint(initial.native.checkpoint,story_sha256);
 assert.equal(initial.native.checkpoint.identity.nodeVersion,process.versions.node);
 assert.equal(initial.native.checkpoint.identity.v8Version,process.versions.v8);
 assert.equal(initial.native.checkpoint.identity.platform,process.platform);
 assert.equal(sequence,2);
 const head=initial.snapshot.head;
 const {owner_id,session_id,branch_id}=head;
 const access={owner_id,session_id,branch_id};
 const input={kind:'line',text:'take brass key'};
 const envelope={...head,version:'1.0.0',request_id:'request:separate-worker-proof',intent:'play',input};
 const proposal={...head,version:envelope.version,request_id:envelope.request_id,mode:'PLAY',
   operations:[{kind:'native.line',text:input.text}],declared_effects:take(coveredInput(story_sha256,nativePayload.parse(initial.native).checkpoint,input)),amendment:null};
 service=new TurnService('/tmp/worker-proof.sqlite',createNativeFixtureExecutor());
 take(service.initialize(initial));
 const prepared=take(service.prepareTurn(access,envelope,proposal));
 assert.equal(prepared.kind,'prepared');
 const before=persisted();
 if(controllingCancel){
  const originalCommit=service.commitTurn(access,envelope,prepared.handle.candidate_id);
  try{await Promise.race([readyPromise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Child readiness not observed')),6000).unref())]);}
  catch(error){await originalCommit;throw error;}
  const running=persisted();
  assert.equal(running.requests.length,1);
  assert.ok(running.requests[0].claim);
  assert.ok(running.requests[0].stage);
  assert.equal(running.requests[0].cancelled,0);
  const cancelledAt=performance.now();
  take(service.cancelTurn(access,envelope,prepared.handle.candidate_id));
  const rejected=await originalCommit;
  assert.equal(rejected.ok,false);assert.equal(rejected.error.status,'ABORTED');
  const fault_ms=Math.round(performance.now()-cancelledAt);
  await Promise.race([drainedPromise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Child termination not observed')),6000).unref())]);
  const drained_ms=Math.round(performance.now()-cancelledAt);
  const after=persisted();
  assert.deepEqual({...after,requests:before.requests},before);
  assert.equal(after.requests.length,1);
  assert.deepEqual({...after.requests[0]},{cancelled:1,stage:null,receipt:null,claim:null});
  assert.equal(sequence,3);
  service.close(); service=new TurnService('/tmp/worker-proof.sqlite',createNativeFixtureExecutor());
  const refused=await service.commitTurn(access,envelope,prepared.handle.candidate_id);
  assert.equal(refused.ok,false);assert.equal(refused.error.status,'ABORTED');assert.equal(refused.error.retry,'none');
  assert.equal(sequence,3);
  const freshEnvelope={...envelope,request_id:'request:after-controlled-cancel'};
  const freshProposal={...proposal,request_id:freshEnvelope.request_id};
  const fresh=take(service.prepareTurn(access,freshEnvelope,freshProposal));
  assert.equal(fresh.kind,'prepared');
  const now=performance.now(); const commit=take(await service.commitTurn(access,freshEnvelope,fresh.handle.candidate_id));
  assert.equal(commit.receipt.in_fiction_result,'success'); assert.equal(commit.receipt.time_cost,1);
  service.close(); service=new TurnService('/tmp/worker-proof.sqlite',createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(access,freshEnvelope,fresh.handle.candidate_id)),commit);
  assert.equal(sequence,5);
  write({kind:'done',coordinator_node:process.version,platform:process.platform,story_sha256,adapter_build,bootstrap_ms,commit_and_replay_ms:Math.round(performance.now()-now),worker_calls:sequence,fault_ms,rejected:rejected.error.status,in_flight_retry_hint:rejected.error.retry,cancelled_request_replay:refused.error.status,cancelled_request_retry_hint:refused.error.retry,drained_ms,checked_game_state_unchanged:true,cancelled_stage_and_claim_cleared:true,fresh_receipt_replay_after_sqlite_reopen:true});
 }else{
  const rejectedAt=performance.now(); const rejected=await service.commitTurn(access,envelope,prepared.handle.candidate_id);
  const fault_ms=Math.round(performance.now()-rejectedAt);
  assert.equal(rejected.ok,false); assert.deepEqual(persisted(),before); assert.equal(sequence,3);
  const now=performance.now(); const commit=take(await service.commitTurn(access,envelope,prepared.handle.candidate_id));
  assert.equal(commit.receipt.in_fiction_result,'success'); assert.equal(commit.receipt.time_cost,1);
  service.close(); service=new TurnService('/tmp/worker-proof.sqlite',createNativeFixtureExecutor());
  assert.deepEqual(take(await service.commitTurn(access,envelope,prepared.handle.candidate_id)),commit);
  assert.equal(sequence,5);
  write({kind:'done',coordinator_node:process.version,platform:process.platform,story_sha256,adapter_build,bootstrap_ms,commit_and_replay_ms:Math.round(performance.now()-now),worker_calls:sequence,fault_ms,rejected:rejected.error.status,retry_hint:rejected.error.retry,unchanged_after_fault:true,receipt_replay_after_sqlite_reopen:true});
 }
} catch(error) {write({kind:'failure',message:error.message});process.exitCode=1;}
finally {service?.close();lines.close();process.stdin.pause();}
`;
function launch(name,flags,entry) {
 return spawn(docker,['run','--rm','-i','--pull','never','--name',name,'--label','org.zirp.rehearsal='+runId,...limits,...flags,
  '--entrypoint','/usr/local/bin/node',image,...entry],{stdio:['pipe','pipe','pipe'],windowsHide:true});
}
(async()=>{
 const coordinator=launch(runId+'-coordinator',['--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777'],['--disable-warning=ExperimentalWarning','--input-type=module','-e',coordinatorProgram]);
 const active=new Map(); const times=[]; const outcomes=[]; const signalDeliveries=[]; let result, failure; let stderr='';
 coordinator.stderr.setEncoding('utf8');
 coordinator.stderr.on('data',chunk=>{if(stderr.length<4096)stderr+=chunk;});
 createInterface({input:coordinator.stdout}).on('line',line=>{
   let request; try{request=JSON.parse(line);}catch{failure='coordinator transport was not structured';coordinator.stdin.end();return;}
   if(request.kind==='done'){result=request;coordinator.stdin.end();return;}
   if(request.kind==='failure'){failure=request.message;coordinator.stdin.end();return;}
   if(request.kind==='cancel'){
     if(request.id!==3||!active.has(3)||signalDeliveries.length!==0){failure='unexpected cancel request';coordinator.stdin.end();return;}
     const ownedName=runId+'-worker-3';
     if(!controllingCancel){failure='unexpected cancellation';coordinator.stdin.end();return;}
     const signal=spawn(docker,['kill','--signal','TERM',ownedName],{stdio:['ignore','pipe','pipe'],windowsHide:true});
     signalDeliveries.push(new Promise(resolve=>{
       let stdout='',stderr='';
       signal.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
       signal.stderr.setEncoding('utf8').on('data',chunk=>{stderr+=chunk;});
       signal.once('error',error=>resolve({error:error.message}));
       signal.once('close',code=>resolve({code,stdout:stdout.trim(),stderr}));
     }));
     return;
   }
   if(request.kind!=='worker'||!Number.isInteger(request.id)||request.id!==times.length+active.size+1||typeof request.input!=='string'||request.input.length>1398112){failure='worker request out of bounds';coordinator.stdin.end();return;}
   const bytes=Buffer.from(request.input,'base64');
   if(bytes.length>1048576){failure='worker request out of bounds';coordinator.stdin.end();return;}
   const start=performance.now();
   const injected=request.id===3;
   const injections={
     'controlled-cancel':"process.stderr.write('ZIRP_TEST_CHILD_READY\\n');await new Promise(resolve=>setTimeout(resolve,10000));",
     'cpu-limit':'const until=Date.now()+6000;while(Date.now()<until){}',
     'normal-137':'process.exit(137)'
   };
   const testImport='--import=data:text/javascript,'+encodeURIComponent(injections[faultMode]);
   const worker=launch(runId+'-worker-'+request.id,['--ulimit',injected?'cpu=1:1':'cpu=2:2','--ulimit','core=0:0'],['-e',workerSupervisor,'--',...(injected?[testImport,...nativeArgs]:nativeArgs)]);
   active.set(request.id,worker);
   const output=[];const errors=[];let length=0;
   worker.stdout.on('data',chunk=>{length+=chunk.length;if(length<=1430000)output.push(chunk);else failure='worker response out of bounds';});
   createInterface({input:worker.stdout}).on('line',line=>{
     let frame;
     try{frame=JSON.parse(line);}catch{failure='invalid worker frame';coordinator.stdin.end();return;}
     if(frame.kind==='ready'){
       if(!controllingCancel||request.id!==3||!active.has(3)){failure='unexpected ready frame';coordinator.stdin.end();return;}
       coordinator.stdin.write(JSON.stringify({kind:'ready',id:3})+'\n');
     }
   });
   worker.stderr.on('data',chunk=>{if(errors.length<8)errors.push(chunk);});
   worker.on('close',(code)=>{
     active.delete(request.id);times.push(Math.round(performance.now()-start));
     const launcherError=Buffer.concat(errors).toString('utf8');
     try {
       assert.equal(code,0,launcherError);
       assert.equal(launcherError,'');
       const frames=Buffer.concat(output).toString('utf8').trim().split('\n').map(line=>JSON.parse(line));
       if(injected&&controllingCancel)assert.deepEqual(frames.shift(),{kind:'ready'});
       assert.equal(frames.length,1);
       const [result]=frames;
       assert.equal(result.kind,'child_close');
       assert.equal(result.overflow,false);
       assert.ok((Number.isInteger(result.code)&&result.code>=0&&result.code<=255&&result.signal===null) ||
         (result.code===null&&typeof result.signal==='string'));
       assert.ok(Buffer.from(result.stdout,'base64').length<=1048576&&Buffer.from(result.stderr,'base64').length<=16384);
       outcomes.push({code:result.code,signal:result.signal});
       if(!coordinator.stdin.writableEnded) coordinator.stdin.write(JSON.stringify({id:request.id,code:result.code,signal:result.signal,output:result.stdout,error:result.stderr})+'\n');
     } catch(error) {failure=error.message;coordinator.stdin.end();}
   });
   worker.stdin.end(bytes);
 });
 const code=await new Promise((done,reject)=>{coordinator.once('close',done);coordinator.once('error',reject);});
 assert.equal(code,0,failure||stderr);assert.ok(!failure,failure);assert.ok(result,stderr);assert.equal(active.size,0);assert.equal(times.length,5);
 const expectedOutcomes={
   'controlled-cancel':{code:null,signal:'SIGTERM'},
   'cpu-limit':{code:null,signal:'SIGKILL'},
   'normal-137':{code:137,signal:null}
 };
 assert.deepEqual(outcomes[2],expectedOutcomes[faultMode]);
 assert.ok(outcomes.filter((_,index)=>index!==2).every(({code,signal})=>code===0&&signal===null));
 if(controllingCancel){
   assert.equal(result.rejected,'ABORTED');
   assert.equal(result.in_flight_retry_hint,'none');
   assert.equal(result.cancelled_request_retry_hint,'none');
   assert.deepEqual(await Promise.all(signalDeliveries),[{code:0,stdout:runId+'-worker-3',stderr:''}]);
 }else{
   assert.equal(result.rejected,faultMode==='cpu-limit'?'ABORTED':'CAPABILITY_MISSING');
   assert.equal(result.retry_hint,faultMode==='cpu-limit'?'same_request':'none');
   assert.equal(signalDeliveries.length,0);
 }
 console.log(JSON.stringify({...result,worker_container_wall_ms:times,fault_mode:faultMode,typed_worker_outcomes:outcomes,coordinator_has_no_docker_mount:true,worker_has_no_coordinator_mount:true}));
})().catch(error=>{console.error(error);process.exitCode=1;});
'@ | node --disable-warning=ExperimentalWarning -
$testExit = $LASTEXITCODE
$remaining = @(docker ps -a --filter "label=org.zirp.rehearsal=$env:ZIRP_PROBE_RUN_ID" --quiet)
if ($LASTEXITCODE -ne 0 -or $remaining.Count) { throw 'At least one temporary worker or coordinator container remained' }
'Verified all labeled coordinator and worker containers were removed.'
if ($testExit -ne 0) { exit $testExit }
```

In the `cpu-limit` run on Linux Node 24.23.0, the child was observed as `{code: null, signal: "SIGKILL"}` and the coordinator returned `ABORTED` with retry hint `same_request`. The configured limit and fixed workload support a CPU-limit explanation. The parent recorded the signal itself. In `normal-137`, the child outcome was `{code: 137, signal: null}` and the coordinator returned `CAPABILITY_MISSING` with retry hint `none`. Both kept the inspected head and checkpoint fields, receipt and claim fields, and event count unchanged. Each replayed its exact successful retry receipt after SQLite reopened. The first pair used image `sha256:69d100554f1469a8663418e6f0f45061b7284b3d6fa07b85a173810c94961474` and recorded fault response times of 1,404 ms and 409 ms. The rerun of the published blocks used image `sha256:2129eac89d200b35d38b221c83ff54d18ec80256801bb84104334d4f9a7bba94` and recorded 1,412 ms and 413 ms with the same outcomes. Removal of all test containers and both untagged test images was verified.

After collecting the result and confirming no containers reference the exact test image, check its `org.zirp.rehearsal` label and remove that untagged image by its ID. Preserve the existing base image. Treat the image ID produced by each new run as a separate observed identity.

Production integration still needs a selected and reviewed supervisor, launch cleanup on cancellation, and explicit handling when the worker container disappears before the parent can send a validated outcome. The runtime checks also still bind prior saves to their recorded implementation identity.

## Concurrent recovery across two sessions

The combined G6 service archive `876bcc47b1fb1aa5d41c9afd2bd160cacefd7cd0f7f8743ea4b7a6eb96f77381` supplies the compiled coordinator and native workers. Both runs used composition `a92d59bf4db86c1dbc09da3a4d7500465898dc99`, seeded story `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`, and compiled adapter `dcd0848a105798679f43c542a8402ea4df28cd1b7ced4aea843f2251430b4e49`. The driver verified all 82 files listed by the `package-files.json` inventory and checked the integrity of the five public npm tarballs. It built a disposable image offline from the pinned Linux amd64 base `sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d` and ran a Linux Node 24.23.0 coordinator and workers. The host broker used Windows Node 24.13.0 and Docker Engine 29.8.0. [Integrated archive report](https://github.com/dhar174/zmachine_if_remix_plugin/blob/1340ecfa9d80270c0b4265227e03772f6c981c0d/docs/evidence/release-readiness.md#integrated-g6-package-rehearsal)

A test broker routed native launches to separate disposable worker containers. Each container used one CPU, 192 MiB RAM, zero swap, a 64-PID limit, UID 1000, a read-only root, and no external networking or Docker socket. The coordinator stored both fixture sessions in one SQLite WAL database on its own tmpfs. The two owners submitted the same request ID and the normal brass-key take in their separate sessions. In one worker, the test-only reporting parent exited with code 86 before producing a typed child result. The broker left that request pending until the coordinator's deadline and then drained the transport.

| Run | Healthy commit | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | --- |
| First | 1,774 ms | 5,000 ms | `sha256:18917d20f2cd743f525055530fbf863a430a8daa7e0635e9375f17a6e4febe9e` |
| Repeat | 1,745 ms | 5,002 ms | `sha256:51cbb05a06bb1a48ca9450d1ae860b29acd858037439f9e7fc267421cff843f1` |

In both runs, the healthy turn committed while the other session's SQLite claim was still active. At the deadline both failed turns returned `ABORTED` with the retry hint `same_request`. After that response, the failed session's inspected head reference, checkpoint rows, request row, and event rows matched their pre-attempt values. An identical retry committed one native turn. The healthy session's inspected state stayed fixed during the retry. Reopening SQLite returned both exact durable receipts without another worker launch. Nine workers ran per trial, with at most two active at once. The native actions produced no persisted event rows in this exercise. Removal of the labeled test containers and images was verified.

Run the local `g6-concurrent-worker-recovery.mjs` driver, SHA-256 `51272a6f768b7078a8776ab585adbe96e46edfba3ca6ec2dc571df96ef6c8978`, with the exact integrated service archive and the directory of five public npm tarballs. The driver uses the local pinned base image and synthetic fixtures. It exercises the compiled coordinator through a test-only broker. Selection and integration of a production supervisor remain open under #101.

## Worker memory-limit recovery across two sessions

Two additional runs reused the exact integrated archive, source, story, adapter, platform, runtime, pinned image, package inventory, and npm inputs listed above. The two owner sessions submitted the same request ID for their own brass-key take. Each worker container used the same 192 MiB cgroup memory bound with zero swap and a two CPU-second process limit. The fault worker's test-only startup code waited 2,350 ms, then attempted to hold up to 48 filled 4 MiB buffers. The wait gave the healthy session time to complete its ordinary turn while both requests were active.

The reporting parent stayed alive. It read `memory.events.local` before launching its child and again at child exit. The fault worker closed with `code: null` and `signal: SIGKILL`, and its cgroup reported one new OOM event and one new OOM kill in each run. The eight other workers in each run reported no new OOM kills. The test broker forwarded the typed child outcome before the five-second deadline. The coordinator did not send a cancellation or receive a partial worker result.

| Run | Healthy commit | Failed turn returned `ABORTED` | Cgroup delta `max / oom / oom_kill` | Disposable image |
| --- | ---: | ---: | --- | --- |
| First | 1,670 ms | 3,035 ms | `19 / 1 / 1` | `sha256:7d768f351b56cdd16c3057debadea8a08b4e641872670da0090f75d116a165c1` |
| Repeat | 1,736 ms | 3,015 ms | `36 / 1 / 1` | `sha256:2a8f3bc9aa48630f5b02babe9dac03000126274f0577e574e7f6754d0834c87d` |

Both failures returned retry hint `same_request` and preserved the affected session's head reference, checkpoint rows, request row including its receipt and claim fields, and event rows. The healthy session committed at one native turn while the other session's SQLite claim was still active. The identical retry committed one turn and left the healthy session's inspected state unchanged. Reopening SQLite returned both exact receipts without another worker launch. Both disposable images and all labeled coordinator and worker containers were removed and the stock base image was retained.

The local `g6-worker-memory-recovery.mjs` driver has SHA-256 `b6dff183d476c4dc4cabe7202dfaab6fb4367bbeda0028d913c10edbfe17ff93`. It takes the same archive and verified public tarball directory as the preceding local driver. These observations verify recovery from a measured cgroup memory kill under the test broker. The integrated production supervisor and launch-binding checks remain open.

## Cancellation and publication ordering

Two runs used the same integrated archive, pinned base image, Linux Node 24.23.0 runtime, worker resource limits, and synthetic story as the concurrent recovery rehearsal. Independent owner sessions submitted the same request ID. The test broker observed the first worker's reporting parent exit with code 86 before sending a child outcome. It held that worker's transport open until the coordinator requested cancellation. The other owner completed an ordinary brass-key take while the failed request's SQLite claim was still active.

| Run | Reporter loss observed | Healthy turn committed | Cancelled turn returned | Cancellation to return | Disposable image |
| --- | ---: | ---: | ---: | ---: | --- |
| First | 554 ms | 1,736 ms | 1,738 ms | 2 ms | `sha256:cea036b433852df0c2dc1ea77660db04531f801f92b4e7486a521e19bd5cc012` |
| Repeat | 522 ms | 1,764 ms | 1,767 ms | 3 ms | `sha256:d050580957620e04f8eda8cd29d12b6478361c043d6f3e83e88da4465b0c95a0` |

- **Cancellation recorded before the outcome settled.** The owner-scoped coordinator call durably recorded cancellation before the worker transport drained. It left the head, checkpoint links, and event rows unchanged, cleared the stage and claim, and published no receipt. The pending caller returned `ABORTED` with `none` before the five-second deadline. Reopening SQLite without an intervening turn returned the same denial. A new request then committed one native turn. After that head change, the original request returned `STALE_REVISION` with `refresh`, and its cancellation record stayed intact.
- **Publication committed before cancellation.** Calling cancel on the other owner's already published request left every inspected row fixed. The exact original commit recovered the same receipt without a worker launch. That receipt and the fresh request's receipt both replayed after SQLite reopened.

The initial probe used an incorrect expectation after a fresh turn advanced the cancelled session. It observed `STALE_REVISION` with `refresh` where the probe expected `ABORTED` with `none`. The [commit path](../../engine/src/turn/service.ts) resolves a published receipt first and checks the current head before the cancellation disposition for an unpublished request. The corrected probe checked the original cancellation both before and after the fresh turn. All three rehearsals removed their disposable containers and images. The two completed runs kept the exact runtime package and worker settings.

The local `g6-worker-cancellation-order.mjs` driver has SHA-256 `49bc978f01f5311d25614ece991dbaad666ffe2e835b0a218f6d0623aa206b17` and accepts the exact service archive and public npm tarball directory. It calls the compiled coordinator through the test broker. The production supervisor's own cancellation, launch binding, and cleanup still require qualification.

## Orphan cleanup after a launcher exits

Two runs used the exact integrated service archive, pinned base image, Linux Node 24.23.0 worker and coordinator, and Windows Node 24.13.0 host broker from the concurrent recovery rehearsal. The host broker routed one launch to a separate test process. That process started a detached worker with the same confinement flags as the ordinary workers and the same launch-specific limits. A test-only startup hook limited how long the detached worker could remain alive. The launcher wrote the exact container ID to the still-running harness and exited with code 86 before forwarding any worker result.

An inspection process confirmed the container was still running after the launcher had exited. A replacement process received the ID from the harness. It verified the exact ID and name, image, current run label, launch label, worker role and containment settings before requesting termination. It found no remaining container with that launch label and confirmed the compiled coordinator was still running. The harness kept the affected transport pending until the coordinator's five-second deadline. The separate healthy session committed while that request's SQLite claim was active.

| Run | Launch through confirmed cleanup | Healthy turn committed | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | ---: | --- |
| First | 1,687 ms | 1,908 ms | 5,002 ms | `sha256:876926b0ddd46e148bc8c25cac97ccf9e3370a6dd2346c457e07dec3a9d560d7` |
| Repeat | 1,648 ms | 1,919 ms | 5,002 ms | `sha256:5a3eb0cbb4c8d0c47d8be8ae9078f9936f0624e590eae414988bc68a080ba126` |

Both affected requests returned `ABORTED` with `same_request` and left the inspected head, checkpoint, request, and event rows unchanged. An identical retry committed one native turn. Reopening SQLite recovered both exact receipts without a worker launch. All launched test containers and trial images were removed, and the pinned stock base was retained.

The local `g6-worker-orphan-recovery.mjs` driver has SHA-256 `3b2aee9432e6370d3f081c001526f2e702306032c778ada3c37e392e26c9b886`. It takes the exact service archive and verified public npm tarball directory. The still-running harness provided the lost launch's ID and invoked the replacement process. Automatic restart, recovery from a durable launch registry when the harness also disappears, and production supervisor qualification remain open.

## Recovery before the launcher records the container ID

Two more runs used the same exact integrated service archive, pinned base image, resource limits, Linux Node 24.23.0 coordinator and worker, and Windows Node 24.13.0 host broker. The disposable test launcher committed a launch intent to a separate SQLite WAL database with `synchronous=FULL`, then created a detached worker. The launcher exited with code 86 before recording or returning the container ID. No process-local worker identity was handed to a replacement.

The surviving test harness invoked a replacement with only the journal path. The replacement reopened the journal, verified the intent was still in its starting state with a null container ID, and used the saved run and lease to discover one running container. It verified the exact container name, image, run and lease labels, worker role, and containment settings before ending that worker. The compiled coordinator stayed running. The replacement recorded the discovered identity and cleanup in the journal. A second replacement reopened the same journal, verified that the worker was absent, and returned the prior cleanup state without issuing another termination.

| Run | Launch through cleanup and journal replay | Healthy turn committed | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | ---: | --- |
| First | 1,522 ms | 1,905 ms | 5,002 ms | `sha256:eca763b8a1a1f0e84475b4c04e4ecb41c9ff5f86fd18f870f02bccb8a18b05b5` |
| Repeat | 1,530 ms | 1,801 ms | 5,000 ms | `sha256:a084a413645f6d7d4510dfca2af871fce2047d0f1850c1ea069b39360c565126` |

Both affected requests returned `ABORTED` with `same_request` and preserved their inspected head, checkpoint, request, and event rows. The other owner committed while the affected request still held its claim. An identical retry published one turn, and both exact receipts replayed after the coordinator's own SQLite database reopened. The harness removed both trials' separate launch journals, labeled containers, and disposable images.

The local `g6-worker-durable-recovery.mjs` driver has SHA-256 `86ca1b4a669149d86bc9a5f613ebba95520cd3413344fd354d0df53ac3e3aa22` and takes the same exact service archive and public npm tarball directory. This exercises a deliberate launcher exit after creation and before recording its container ID. It leaves automatic restart, concurrent recovery, and a crash between worker removal and a durable cleanup record for production qualification.

## Recovery after removal and before recording cleanup

Two further runs used the same integrated service archive, pinned base image, coordinator and worker identities, and resource limits. A replacement verified the worker against the journaled launch intent and durably wrote `removing` with the exact container ID before issuing termination. It confirmed Docker no longer listed the worker by ID or lease, then exited with test code 85 before writing the final cleanup record.

The next replacement got only the journal path from the surviving harness. It observed the durable `removing` record, independently confirmed the worker was absent by ID and lease, and recorded `reaped` without issuing a termination. Another recovery pass reopened the journal and confirmed completion. The compiled coordinator stayed up and the healthy owner committed while the affected request still held its SQLite claim.

| Run | Launch through cleanup and journal replay | Healthy turn committed | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | ---: | --- |
| First | 1,980 ms | 1,893 ms | 5,001 ms | `sha256:4b9021ce708f520b3c749d58dc3321976b7559c36b54fa400e0c4fca0dcb96ce` |
| Repeat | 1,966 ms | 1,930 ms | 5,000 ms | `sha256:c197bcc3885422a91846f237a7c74ad7194d29c68339b445753a69344b545de5` |

Both affected requests returned `ABORTED` with `same_request`, preserved their inspected head, checkpoint, request, and event rows, and committed once on identical retry. The exact receipts for both owners replayed after the coordinator's SQLite database reopened. The launch journals, labeled test containers, and disposable images were removed.

The local `g6-worker-removal-recovery.mjs` driver has SHA-256 `fdfa9202265635fc59320a26d8a427294b534aff7dca6598c6be576ad9bfd350` and takes the same archive and public tarball directory. The harness selected the process order for both intentional exits. The runs cover the worker-already-absent path after removal. They leave automatic restart, concurrent recovery, and recovery when a `removing` worker is still present for the configured supervisor's qualification.

## Competing recovery of a worker that is still running

Two more runs used the same exact integrated service archive, pinned base, Linux Node 24.23.0 coordinator and workers, and resource limits. The original remover verified the worker, recorded its exact container ID in state `removing`, and exited with test code 84 before sending a termination. The surviving harness started two separate replacements with the same journal path.

One replacement acquired the launch's recovery claim with a conditional SQLite update. It waited for a journaled acknowledgment from its rival so both attempts overlapped before any termination. The rival observed the existing claim and returned without contacting the container runtime. The claimant found the recorded worker still running, verified its ID, labels, image, role and confinement, issued one termination, and confirmed absence by ID and lease. It finalized `reaped` under the same claim. A later recovery pass reopened the journal and verified completion without issuing another termination.

| Run | Launch through competing cleanup and replay | Healthy turn committed | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | ---: | --- |
| First | 2,092 ms | 1,817 ms | 5,001 ms | `sha256:b7973f963256cafa6a74f850037b82cd75f7da675636ba21e1a737fed4a2deb1` |
| Repeat | 2,109 ms | 1,927 ms | 5,001 ms | `sha256:055564101fd8dd8df2384accdb4c92f48c6c6940833c098d9d6e67ec9f11c0d0` |

The unaffected owner committed while the other owner's request still held its claim. The affected requests returned `ABORTED` with `same_request`, preserved their inspected head, checkpoint, request, and event rows, and committed once on identical retry. The original receipts for both owners replayed after the coordinator's SQLite database reopened. The launch journals, test containers, and disposable images were removed.

The local driver `g6-worker-competing-recovery.mjs` has SHA-256 `43fbcb5099648647ce1add8dcca3f18f7ab66e897cf20eb2c0062ae75e421710` and takes the same exact service archive and public npm tarball directory. The harness chose the abandonment and replacement ordering. These runs cover two overlapping recovery attempts for one still-running test worker. Automatic recovery and takeover after a process dies while holding an acquired recovery claim remain open in the production supervisor.

## Takeover after a recovery claimant exits

Two runs used the same integrated service archive, pinned base image, Linux Node 24.23.0 coordinator and workers, and confinement limits. The first replacement acquired the durable recovery claim, recorded its token and process ID, and exited with code 83 before sending a termination. The surviving Windows test harness waited for that exact child process to exit. It gave the successor the journal path and the observed exited process ID.

The successor required the journaled claimant to match the observed process and conditionally replaced both its token and process ID. Before calling Docker, it tried the same cleanup update with the former claimant's token and process ID. SQLite updated zero rows, leaving its new claim active and cleanup pending. The successor verified the exact worker was still running, issued one termination, checked absence by ID and lease, and recorded completion under its new claim. Reopening the journal returned the cleanup record without another termination.

| Run | Launch through takeover, cleanup, and journal replay | Healthy turn committed | Failed turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | ---: | --- |
| First | 2,189 ms | 1,880 ms | 5,002 ms | `sha256:5fcb67a2b2cb086b8ca3811a35dda860dacf0e35189e41a559197d6a8bd09476` |
| Repeat | 2,121 ms | 1,954 ms | 5,001 ms | `sha256:5429298c67f13fe17c8c854d576124d350b469ddd4bb6cfe19ee6af73385753a` |

The healthy owner committed while the affected request's claim was active. Both affected requests returned `ABORTED` with `same_request`, preserved the inspected head, checkpoint, request, and event rows, and committed once on identical retry. Both owners' exact receipts replayed after the coordinator's SQLite database reopened. The test removed its launch journals, containers, and disposable images.

The local `g6-worker-claim-takeover.mjs` driver has SHA-256 `319f8b9d93e98061d04e3ce73407bb7506c6883d82c1f1cfdc3e04387d77b595` and takes the same exact service archive and public npm tarball directory. The harness observed the actual exit of the child it had launched and chose when to invoke takeover. The rejected late write was a deliberate SQLite update using the former claim. Automatic proof that a claimant has exited and handling of out-of-date worker results or external termination requests remain open for the configured supervisor.

## Binding worker results to their launches

Two runs used the exact integrated service archive, pinned base image, Linux Node 24.23.0 coordinator and workers, and the same confinement limits. Two owners submitted the same request ID. The test receiver registered a unique launch ID, a digest of the owner, session, branch, generation, request and candidate, and a digest of the worker input. The two launches had different scope digests. Both native workers completed and produced ordinary results.

The harness queried the receiver's binding check with each launch's metadata at the other launch's slot. Both probes were rejected before either turn result reached the executor. It then forwarded the correctly bound result for the second launch while holding the first launch's result. The second owner committed while the first request still held its claim. The receiver rejected a probe with the second launch's reused metadata after consuming its result, and a probe with the first launch's metadata after the deadline closed its slot.

| Run | Healthy turn committed | Held turn returned `ABORTED` | Disposable image |
| --- | ---: | ---: | --- |
| First | 1,823 ms | 5,002 ms | `sha256:daaa8d428e94da36937b5daa45348a549e961605cb2d3f06e41dc3f80207d8b9` |
| Repeat | 1,830 ms | 5,002 ms | `sha256:068b022fa0b3fb9f328114d3062be794e5aeebeef12fa78b991c2fa7095f20c9` |

The held turn returned `ABORTED` with `same_request`, preserved the inspected head, checkpoint, request, and event rows, and committed once on identical retry. Both exact receipts replayed after SQLite reopened without new worker launches. The driver verified removal of the test containers and trial images.

The local `g6-worker-result-binding.mjs` driver has SHA-256 `da3b2cc367a7e92bfa1a13ffa2a205c9c3c53277bba453ad244e205e7bb1a720` and takes the same archive and public npm tarballs. The mismatch, duplicate, and late checks passed metadata to a predicate in the test receiver. The compiled coordinator exercised ordinary native execution and recovery. Authenticated result origin, result validity under the production supervisor, and the configured host's isolation still require qualification.

## Per-worker CPU limit on the MIT preview package

Two local rehearsals on December 5, 2026 Eastern time used the same compiled service archive from composition `2fbb22811945c9cf87430bb0fb2b0209fce49e7f` (SHA-256 `4025389e701e4022230ca757dd2aa9bf7a5c12700f403106f1d09fbe1e5997b0`). The Windows test broker used Node 24.13.0. Each run verified 82 inventoried files and five public npm tarballs used for offline setup with npm 11.12.1. The coordinator and worker containers ran Linux amd64 Node 24.23.0 under Docker 29.8.0 on the pinned base image `sha256:6bf06de8117fff9f34ff54aa84eac04906fef1af102cf31f1f685697afca887d`. The checkpoint validator checked the pinned interpreter revision `6ac63e6b61144d4353a168df16c4ad5c22526f88` and runtime build `d225d898a0c93b7efc020549d16bda391561632c3cc5b06dc62119d498863454`. The compiled adapter was `3eecd3dd599d876968539a139def6fa6ff2e4e132fbdc564671ff0a75f3f4a5c` and the seeded fixture SHA-256 was `96c80b804d4400ed1cf4f9e383727c4d7a0f2925e1eac4e6bbe15bd455190c2b`.

The local test broker ran the coordinator and each worker in separate network-disabled containers with read-only roots, unprivileged identities, one CPU equivalent, 192 MiB memory with zero swap, and a 64-task limit. Workers had neither the coordinator’s SQLite mount nor access to the Docker socket. A reporting parent read the child’s two-second soft and hard CPU limits from `/proc/<pid>/limits`. On one of nine calls the child ran a fixed synthetic CPU workload before the compiled worker entry point. The parent captured the actual child exit and changes in that worker container’s cgroup CPU and memory counters. The other eight calls ran the compiled worker normally.

| Run | Worker container CPU charge | Worker wall time | Healthy turn committed | Fault returned `ABORTED` |
| --- | ---: | ---: | ---: | ---: |
| First | 2,013,041 μs | 2,842 ms | 1,546 ms | 2,875 ms |
| Repeat | 2,008,487 μs | 2,864 ms | 1,563 ms | 2,922 ms |

Both reporting parents recorded a null exit code and `SIGKILL` before the coordinator’s five-second deadline. Neither worker container recorded an increase in its memory-limit, OOM, or OOM-kill counters. The CPU charge includes the reporting parent. The broker observed two active worker containers at peak. Two independent owner sessions used the same request ID. The healthy owner committed while the faulted request still held its claim. The fault returned `same_request`, preserved the head checkpoint, linked checkpoint IDs, digests and publication markers, request claim, stage, receipt, cancellation and checkpoint fields, and the empty request event set, and committed once on identical retry. Both receipts replayed after reopening SQLite. Each run verified removal of its disposable containers and image. The two disposable image IDs were `sha256:6fdec4c5d3cc3759c6f5f8ec46d71a0aa0366b5b158ce9e421e6fd73b35c9639` and `sha256:180af8e781d13786d66e754c316664ea0925b1eeabcc0a6bc67126a2515d6a7b` in run order.

The task-local driver `g6-worker-cpu-recovery-2fbb228.mjs` (SHA-256 `2092ad6a4e89dff713602beb72c5758d85a4ad2aaf572ce87ed15f31ca1b5efb`) takes the service archive and public npm tarball directory. It adapts the local memory-limit rehearsal to check the child’s CPU limit, inject the bounded CPU load, and check signal, charge, and recovery. The first setup stopped before running any turn because the driver still pinned the older rehearsal’s package revision. The two runs above used the corrected pin. The result covers a local SIGKILL during a CPU-limited synthetic workload and coordinator recovery with the test broker. The configured limit and measurements support a CPU-limit explanation. The mechanism sending the signal was not independently instrumented. Production supervisor configuration and qualification remain open.
