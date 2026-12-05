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

## Run the two termination tests

Set `$mode = 'cpu-limit'` and run the following block. Then set `$mode = 'normal-137'` and run it again. Both use one CPU, 192 MiB, zero swap, 64 PIDs, a read-only root, no external network, and no Docker socket. The coordinator alone has a disposable SQLite tmpfs. The injected child code runs a fixed computation under a configured one-second CPU limit or exits normally with code 137. Workers otherwise run the unchanged compiled fixture code.

```powershell
$env:ZIRP_PROBE_DOCKER_EXE = (Get-Command docker -ErrorAction Stop).Source
$env:ZIRP_PROBE_WORKER_IMAGE = $image
if ($mode -notin @('cpu-limit','normal-137')) { throw 'Set a supported probe mode' }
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
assert.ok(['cpu-limit','normal-137'].includes(faultMode));
const workerSupervisor="const { spawn } = require('node:child_process');\nconst max=1048576;\nconst child=spawn(process.execPath,process.argv.slice(1),{env:{},stdio:['pipe','pipe','pipe']});\nconst stdout=[];const stderr=[];let size=0;let errorSize=0;let overflow=false;\nchild.stdout.on('data',chunk=>{size+=chunk.length;if(size<=max)stdout.push(chunk);else{overflow=true;child.kill();}});\nchild.stderr.on('data',chunk=>{errorSize+=chunk.length;if(errorSize<=16384)stderr.push(chunk);else{overflow=true;child.kill();}});\nchild.stdin.on('error',error=>{if(error.code!=='EPIPE'){overflow=true;child.kill();}});\nchild.once('error',()=>{overflow=true;});\nprocess.stdin.pipe(child.stdin);\nchild.once('close',(code,signal)=>{\n  process.stdout.write(JSON.stringify({kind:'child_close',code,signal,overflow,stdout:Buffer.concat(stdout).toString('base64'),stderr:Buffer.concat(stderr).toString('base64')})+'\\n');\n});";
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
const lines=createInterface({input:process.stdin});
lines.on('line',line=>{
 const {id,output,error,code,signal}=JSON.parse(line); const child=inFlight.get(id); assert.ok(child);
 inFlight.delete(id); child.stdout.end(Buffer.from(output,'base64')); child.stderr.end(Buffer.from(error,'base64')); child.emit('close',code,signal);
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
function persisted(){const db=new DatabaseSync('/tmp/worker-proof.sqlite',{readOnly:true});try{return {heads:db.prepare('SELECT checkpoint FROM heads').all(),images:db.prepare('SELECT id,digest,published FROM checkpoints ORDER BY id').all(),requests:db.prepare('SELECT receipt,claim FROM requests').all(),events:db.prepare('SELECT COUNT(*) AS count FROM events').get()};}finally{db.close();}}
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
 const rejectedAt=performance.now(); const rejected=await service.commitTurn(access,envelope,prepared.handle.candidate_id);
 const fault_ms=Math.round(performance.now()-rejectedAt);
 assert.equal(rejected.ok,false); assert.deepEqual(persisted(),before); assert.equal(sequence,3);
 const now=performance.now(); const commit=take(await service.commitTurn(access,envelope,prepared.handle.candidate_id));
 assert.equal(commit.receipt.in_fiction_result,'success'); assert.equal(commit.receipt.time_cost,1);
 service.close(); service=new TurnService('/tmp/worker-proof.sqlite',createNativeFixtureExecutor());
 assert.deepEqual(take(await service.commitTurn(access,envelope,prepared.handle.candidate_id)),commit);
 assert.equal(sequence,5);
 write({kind:'done',coordinator_node:process.version,platform:process.platform,story_sha256,adapter_build,bootstrap_ms,commit_and_replay_ms:Math.round(performance.now()-now),worker_calls:sequence,fault_ms,rejected:rejected.error.status,retry_hint:rejected.error.retry,unchanged_after_fault:true,receipt_replay_after_sqlite_reopen:true});
} catch(error) {write({kind:'failure',message:error.message});process.exitCode=1;}
finally {service?.close();lines.close();process.stdin.pause();}
`;
function launch(name,flags,entry) {
 return spawn(docker,['run','--rm','-i','--pull','never','--name',name,'--label','org.zirp.rehearsal='+runId,...limits,...flags,
  '--entrypoint','/usr/local/bin/node',image,...entry],{stdio:['pipe','pipe','pipe'],windowsHide:true});
}
(async()=>{
 const coordinator=launch(runId+'-coordinator',['--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777'],['--disable-warning=ExperimentalWarning','--input-type=module','-e',coordinatorProgram]);
 const active=new Map(); const times=[]; const outcomes=[]; let result, failure; let stderr='';
 coordinator.stderr.setEncoding('utf8');
 coordinator.stderr.on('data',chunk=>{if(stderr.length<4096)stderr+=chunk;});
 createInterface({input:coordinator.stdout}).on('line',line=>{
   let request; try{request=JSON.parse(line);}catch{failure='coordinator transport was not structured';coordinator.stdin.end();return;}
   if(request.kind==='done'){result=request;coordinator.stdin.end();return;}
   if(request.kind==='failure'){failure=request.message;coordinator.stdin.end();return;}
   if(request.kind!=='worker'||!Number.isInteger(request.id)||request.id!==times.length+active.size+1||typeof request.input!=='string'||request.input.length>1398112){failure='worker request out of bounds';coordinator.stdin.end();return;}
   const bytes=Buffer.from(request.input,'base64');
   if(bytes.length>1048576){failure='worker request out of bounds';coordinator.stdin.end();return;}
   const start=performance.now();
   const injected=request.id===3;
   const testImport='--import=data:text/javascript,'+encodeURIComponent(faultMode==='cpu-limit'?'const until=Date.now()+6000;while(Date.now()<until){}':'process.exit(137)');
   const worker=launch(runId+'-worker-'+request.id,['--ulimit',injected?'cpu=1:1':'cpu=2:2','--ulimit','core=0:0'],['-e',workerSupervisor,'--',...(injected?[testImport,...nativeArgs]:nativeArgs)]);
   active.set(request.id,worker);
   const output=[];const errors=[];let length=0;
   worker.stdout.on('data',chunk=>{length+=chunk.length;if(length<=1430000)output.push(chunk);else failure='worker response out of bounds';});
   worker.stderr.on('data',chunk=>{if(errors.length<8)errors.push(chunk);});
   worker.on('close',(code)=>{
     active.delete(request.id);times.push(Math.round(performance.now()-start));
     const launcherError=Buffer.concat(errors).toString('utf8');
     try {
       assert.equal(code,0,launcherError);
       assert.equal(launcherError,'');
       const result=JSON.parse(Buffer.concat(output).toString('utf8'));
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
 assert.equal(code,0,failure||stderr);assert.ok(!failure,failure);assert.ok(result,stderr);assert.equal(active.size,0);assert.equal(times.length,5);assert.deepEqual(outcomes[2],faultMode==='cpu-limit'?{code:null,signal:'SIGKILL'}:{code:137,signal:null});
 assert.ok(outcomes.filter((_,index)=>index!==2).every(({code,signal})=>code===0&&signal===null));
 assert.equal(result.rejected,faultMode==='cpu-limit'?'ABORTED':'CAPABILITY_MISSING');
 assert.equal(result.retry_hint,faultMode==='cpu-limit'?'same_request':'none');
 console.log(JSON.stringify({...result,worker_container_wall_ms:times,fault_mode:faultMode,typed_worker_outcomes:outcomes,coordinator_has_no_docker_mount:true,worker_has_no_coordinator_mount:true}));
})().catch(error=>{console.error(error);process.exitCode=1;});
'@ | node --disable-warning=ExperimentalWarning -
$testExit = $LASTEXITCODE
$remaining = @(docker ps -a --filter "label=org.zirp.rehearsal=$env:ZIRP_PROBE_RUN_ID" --quiet)
if ($LASTEXITCODE -ne 0 -or $remaining.Count) { throw 'At least one temporary worker or coordinator container remained' }
'Verified all labeled coordinator and worker containers were removed.'
if ($testExit -ne 0) { exit $testExit }
```

In the `cpu-limit` run on Linux Node 24.23.0, the child was observed as `{code: null, signal: "SIGKILL"}` and the coordinator returned `ABORTED` with retry hint `same_request`. The configured limit and fixed workload support a CPU-limit explanation. The parent recorded the signal itself. In `normal-137`, the child outcome was `{code: 137, signal: null}` and the coordinator returned `CAPABILITY_MISSING` with retry hint `none`. Both preserved the published state and replayed the exact successful retry receipt after SQLite reopened. The first pair used image `sha256:69d100554f1469a8663418e6f0f45061b7284b3d6fa07b85a173810c94961474` and recorded fault response times of 1,404 ms and 409 ms. The rerun of the published blocks used image `sha256:2129eac89d200b35d38b221c83ff54d18ec80256801bb84104334d4f9a7bba94` and recorded 1,412 ms and 413 ms with the same outcomes. Removal of all test containers and both untagged test images was verified.

After collecting the result and confirming no containers reference the exact test image, check its `org.zirp.rehearsal` label and remove that untagged image by its ID. Preserve the existing base image. Treat the image ID produced by each new run as a separate observed identity.

Production integration still needs a selected and reviewed supervisor, launch cleanup on cancellation, and explicit handling when the worker container disappears before the parent can send a validated outcome. The runtime checks also still bind prior saves to their recorded implementation identity.
