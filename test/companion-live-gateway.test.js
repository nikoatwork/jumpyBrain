import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,readFile,realpath,writeFile,rm} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';
import {initializeMemoryRoot} from '../dist/index.js';
import {startJumpyBrainHttpServer} from '../dist/adapters/http-server/index.js';
import {startCompanionGateway} from '../integrations/macos-companion/gateway.mjs';
import {attachCompanionLive} from '../integrations/macos-companion/live-gateway.mjs';
import {SwitchCoordinator} from '../integrations/macos-companion/switch-coordinator.mjs';
import {roleCapabilities} from '../dist/adapters/access-control/index.js';
import {startPrefixProxy} from './prefix-proxy-helpers.js';
const documentId='mem_12345678-1234-1234-1234-123456789abc';
const content=body=>`---\nid: ${documentId}\ntype: note\ntitle: Gateway\n---\n${body}`;
async function until(check){for(let i=0;i<300;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('Gateway deadline');}
async function socket(url,options={}){
  const ws=new WebSocket(url,options);await once(ws,'open');let serial=0;const pending=new Map(),packets=[];
  ws.on('message',raw=>{const packet=JSON.parse(raw.toString());packets.push(packet);const request=pending.get(packet.id);if(request){pending.delete(packet.id);clearTimeout(request.timer);request.resolve(packet);}});
  ws.on('close',()=>{for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Gateway closed'));}pending.clear();});
  const rpc=(method,params={})=>{const id=String(++serial);return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject,timer:setTimeout(()=>{pending.delete(id);reject(new Error('Gateway RPC timeout'));},2000)});ws.send(JSON.stringify({id,method,params}));});};
  return{ws,rpc,packets};
}
// A real server, a key the server issued with `role`, and a remote app connection using it.
async function fullFixture(t,role,prefix){
  const temporary=await realpath(await mkdtemp(path.join(os.tmpdir(),'jb-live-bridge-'))),root=path.join(temporary,'brain'),directory=path.join(temporary,'support');
  await initializeMemoryRoot(root);await mkdir(directory,{mode:0o700});const file=path.join(root,'notes','gateway.md');await writeFile(file,content('base\n'));
  const operator=randomBytes(32).toString('hex'),control=randomBytes(32).toString('hex');
  const backend=await startJumpyBrainHttpServer({root,apiKeys:[operator],port:0,autoIndex:false});
  // With a prefix the app connection reaches the brain only through a prefix-stripping proxy.
  const proxy=prefix?await startPrefixProxy(t,backend.url,prefix):null,remoteUrl=proxy?proxy.url:backend.url;
  const admin=(route,method,body)=>fetch(backend.url+route,{method,headers:{Authorization:'Bearer '+operator,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const issue=async(role,name=role+' key')=>{const packet=await(await admin('/access','POST',{name,role})).json();return{token:packet.token,id:packet.credential.id};};
  const revoke=id=>admin('/access/'+id,'DELETE');
  const keys=new Map(),credentials={get:async ref=>keys.get(ref)??null,set:async(ref,key)=>{keys.set(ref,key);},delete:async ref=>{keys.delete(ref);},selectFolder:async()=>root};
  const gateway=await startCompanionGateway({runtimeRoot:process.cwd(),directory,initialRoot:root,port:0,controlKey:control,credentials,localFactory:async()=>({url:backend.url,token:operator,close:async()=>{}}),switchTimeoutMs:500});
  const post=(route,body,headers={})=>fetch(gateway.url+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const native=(route,body)=>post(route,body,{Authorization:'Bearer '+control});
  const key=await issue(role);
  const saved=await native('/companion/profiles',{profile:{name:'Shared',kind:'remote',url:remoteUrl,key:key.token},revision:gateway.store.snapshot().revision});assert.equal(saved.status,200,await saved.clone().text());
  const remote=(await saved.json()).profiles.find(profile=>profile.kind==='remote');
  assert.equal((await native('/companion/switch',{id:remote.id})).status,200);
  const session=await post('/companion/session',{token:control},{Origin:gateway.url});assert.equal(session.status,200);const cookie=session.headers.get('set-cookie').split(';')[0];
  const clients=[];
  // One browser tab: registered for the current generation, then authenticated on the live bridge.
  const connect=async(tabId='tab')=>{
    const generation=gateway.coordinator.generation;
    assert.equal((await post('/companion/register',{tabId,generation},{Cookie:cookie,Origin:gateway.url})).status,200);
    const client=await socket(gateway.url.replace(/^http/,'ws')+'/ws',{origin:gateway.url,headers:{Cookie:cookie}});clients.push(client);
    const hello=await client.rpc('hello',{protocol:2,token:'companion-session',generation,tabId});
    return{client,hello,generation,rpc:(method,params={})=>client.rpc(method,{documentId,clientId:'editor',...params})};
  };
  const first=await connect();assert.equal(first.hello.ok,true);
  // Replacing the key is the only way a connection's role changes.
  const useKey=async token=>{const response=await native('/companion/profiles',{profile:{id:remote.id,name:'Shared',kind:'remote',url:remoteUrl,key:token},revision:gateway.store.snapshot().revision});assert.equal(response.status,200,await response.clone().text());};
  t.after(async()=>{for(const client of clients)client.ws.terminate();await gateway.close();await backend.close();await rm(temporary,{recursive:true,force:true});});
  return{root,file,gateway,backend,proxy,remote,key,issue,revoke,useKey,connect,...first};
}
test('a reader key reads history/recovery through the bridge while every write and arbitrary method is denied',async t=>{
  const f=await fullFixture(t,'reader');assert.equal(f.hello.result.principal.role,'reader','the server role reaches the editor unchanged');
  const opened=await f.rpc('open');assert.equal(opened.ok,true);const base=opened.result;
  await writeFile(f.file,content('external replacement\n'));await until(()=>f.client.packets.some(packet=>packet.event==='document'&&packet.snapshot?.recovery));
  const current=f.client.packets.findLast(packet=>packet.event==='document'&&packet.snapshot?.recovery).snapshot;
  const history=await f.rpc('history.read',{epoch:base.epoch,fromRevision:base.revision,toRevision:current.revision});assert.equal(history.ok,true);assert.ok(history.result.operations.length);
  const recovery=current.recovery,read=await f.rpc('recovery.read',{recoveryId:recovery.recoveryId,expectedBaseHash:recovery.baseContentHash,expectedExternalHash:recovery.externalContentHash,format:'editable'});assert.equal(read.ok,true);assert.equal(read.result.base.body,'base\n');assert.equal(read.result.external.body,'external replacement\n');
  for(const method of ['redo','resync','edit','title','undo','stream.start','stream.chunk','stream.finish','stream.cancel'])assert.equal((await f.rpc(method,{epoch:current.epoch,baseRevision:current.revision,operationId:'denied'})).error.code,'read_only',method);
  assert.equal((await f.rpc('admin.read-everything')).error.code,'unknown_method');
  assert.equal((await f.rpc('drawing.open',{name:'Missing'})).error.code,'drawing_missing');
  // Refused by the gateway or by the brain, a live failure reaches the gateway's support log without the method text.
  const failures=(await f.gateway.diagnostics.snapshot()).events.filter(event=>event.outcome==='failed').map(event=>event.operation+':'+event.code);
  for(const expected of ['live_edit:read_only','live_stream:read_only','live_session:unknown_method','drawing_open:drawing_missing'])assert.ok(failures.includes(expected),expected);
  assert.doesNotMatch(JSON.stringify(failures),/admin|Missing/);
  assert.equal((await f.rpc('history.read',{clientId:'different-tab',epoch:base.epoch,fromRevision:0})).error.code,'document_not_open');
  assert.equal(f.gateway.coordinator.inFlight,0);
  assert.equal(await readFile(f.file,'utf8'),content('external replacement\n'),'the reader changed nothing');
  // The bridge is not the authority: the same key is refused by the server directly.
  const direct=await socket(f.backend.url.replace(/^http/,'ws')+'/ws');t.after(()=>direct.ws.terminate());
  assert.equal((await direct.rpc('hello',{protocol:2,token:f.key.token})).result.principal.role,'reader');
  const directOpen=await direct.rpc('open',{documentId,clientId:'direct'});assert.equal(directOpen.ok,true);
  const refused=await direct.rpc('edit',{documentId,clientId:'direct',epoch:directOpen.result.epoch,baseRevision:directOpen.result.revision,operationId:'direct',start:0,deleteCount:0,insert:'X'});
  assert.equal(refused.ok,false);assert.equal(refused.error.code,'forbidden');
  assert.equal(await readFile(f.file,'utf8'),content('external replacement\n'));
});
for(const role of ['writer','admin'])test(`a ${role} key forwards guarded redo and retains actual canonical source`,async t=>{
  const f=await fullFixture(t,role),opened=(await f.rpc('open')).result;assert.equal(f.hello.result.principal.role,role);
  const edited=await f.rpc('edit',{epoch:opened.epoch,baseRevision:opened.revision,operationId:'change',start:0,deleteCount:1,insert:'B'});assert.equal(edited.ok,true);
  const undo=await f.rpc('undo',{epoch:edited.result.epoch,operationId:'undo'});assert.equal(undo.ok,true);assert.equal(undo.result.body,'base\n');
  const redo=await f.rpc('redo',{epoch:undo.result.epoch,operationId:'redo'});assert.equal(redo.ok,true);assert.equal(redo.result.body,'Base\n');assert.equal(f.gateway.coordinator.inFlight,0);
});
test('a remote served under a path prefix keeps it for upstream HTTP and live traffic; the app UI stays at the gateway root',async t=>{
  const f=await fullFixture(t,'writer','/sherpa');assert.equal(f.remote.url,f.proxy.url);assert.equal(f.hello.result.principal.role,'writer');
  const opened=(await f.rpc('open')).result;
  const edited=await f.rpc('edit',{epoch:opened.epoch,baseRevision:opened.revision,operationId:'prefixed',start:0,deleteCount:1,insert:'B'});assert.equal(edited.ok,true);
  await until(async()=>(await readFile(f.file,'utf8')).endsWith('\nBase\n'));
  assert.ok(f.proxy.seen.includes('/sherpa/ws'),'the live bridge connected under the prefix');
  assert.ok(f.proxy.seen.includes('/sherpa/capabilities'),'the role check used the prefix');
  assert.deepEqual(f.proxy.outside,[],'nothing was sent outside the prefix');
});
test('a revoked key loses its live session; a replaced key restarts tabs under the new role',async t=>{
  const f=await fullFixture(t,'writer'),opened=(await f.rpc('open')).result;
  const edited=await f.rpc('edit',{epoch:opened.epoch,baseRevision:opened.revision,operationId:'before-revoke',start:0,deleteCount:0,insert:'A'});assert.equal(edited.ok,true);
  await until(async()=>(await readFile(f.file,'utf8')).endsWith('\nAbase\n'));
  // Revocation is the server's: it ends the upstream session and the bridge closes the tab's socket.
  const closed=once(f.client.ws,'close');
  assert.deepEqual(await(await f.revoke(f.key.id)).json(),{revoked:true});
  await closed;
  await assert.rejects(f.rpc('edit',{epoch:edited.result.epoch,baseRevision:edited.result.revision,operationId:'after-revoke',start:0,deleteCount:0,insert:'Z'}));
  assert.equal(await f.connect('tab').then(next=>next.hello.ok,()=>false),false,'the revoked key cannot authenticate a new live session');
  assert.ok((await readFile(f.file,'utf8')).endsWith('\nAbase\n'),'nothing was written after the revocation');
  // A reader key replaces it: a new generation, and the old tab's scope is refused.
  const before=f.gateway.coordinator.generation;
  f.gateway.coordinator.unregister('tab',before);
  await f.useKey((await f.issue('reader','Demoted')).token);
  assert.notEqual(f.gateway.coordinator.generation,before);
  const reader=await f.connect('tab');assert.equal(reader.hello.result.principal.role,'reader');
  const reopened=await reader.rpc('open');assert.equal(reopened.ok,true);
  assert.equal((await reader.rpc('edit',{epoch:reopened.result.epoch,baseRevision:reopened.result.revision,operationId:'as-reader',start:0,deleteCount:0,insert:'R'})).error.code,'read_only');
  // And an admin key after that writes again, in yet another generation.
  f.gateway.coordinator.unregister('tab',reader.generation);
  await f.useKey((await f.issue('admin','Promoted')).token);
  await until(()=>reader.client.ws.readyState===WebSocket.CLOSED);
  const admin=await f.connect('tab');assert.equal(admin.hello.result.principal.role,'admin');
  const adminOpen=(await admin.rpc('open')).result;
  assert.equal((await admin.rpc('edit',{epoch:adminOpen.epoch,baseRevision:adminOpen.revision,operationId:'as-admin',start:0,deleteCount:0,insert:'P'})).ok,true);
  await until(async()=>(await readFile(f.file,'utf8')).endsWith('\nPAbase\n'));
  assert.equal(f.gateway.coordinator.inFlight,0);
});
async function controlled(t,{holdHello=false,failDestination=false,principal={id:'fixture',role:'writer'},report}={}){
  const upstream=createServer((_req,res)=>res.end()),wss=new WebSocketServer({server:upstream}),received=[];
  wss.on('connection',ws=>ws.on('message',raw=>{const packet=JSON.parse(raw.toString());received.push({ws,packet});if(packet.method==='hello'&&!holdHello)ws.send(JSON.stringify({id:packet.id,ok:true,result:{protocol:2,...(principal?{principal}:{})}}));}));
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const coordinator=new SwitchCoordinator({timeoutMs:200}),generation=coordinator.generation;coordinator.register('tab',generation);
  const server=createServer((_req,res)=>res.end());let origin, current=true;
  const dest={url:`http://127.0.0.1:${upstream.address().port}`,key:randomBytes(16).toString('hex')};
  const bridge=attachCompanionLive({server,authenticate:request=>{if(request.headers['x-test-session']!=='authorized')throw new Error('Denied');},coordinator,active:()=>({id:'fixture',kind:'remote'}),roleCapabilities,destination:async()=>{if(failDestination)throw new Error('Injected destination failure');return dest;},destinationCurrent:()=>current,origin:()=>origin,report});
  server.listen(0,'127.0.0.1');await once(server,'listening');origin=`http://127.0.0.1:${server.address().port}`;
  const client=await socket(origin.replace(/^http/,'ws')+'/ws',{origin,headers:{'x-test-session':'authorized'}});
  const hello=()=>client.rpc('hello',{protocol:2,token:'companion-session',generation,tabId:'tab'});
  t.after(async()=>{client.ws.terminate();await bridge.close();coordinator.close();for(const ws of wss.clients)ws.terminate();await new Promise(resolve=>wss.close(resolve));await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>upstream.close(resolve))]);});
  return{coordinator,generation,client,hello,received,retire:()=>{current=false;bridge.retireDestination(dest);}};
}

test('a dispatched write stays in the switch barrier until its acknowledgement',async t=>{
  const f=await controlled(t);assert.equal((await f.hello()).ok,true);const writing=f.client.rpc('redo',{documentId,clientId:'editor',epoch:'fixture',operationId:'redo'});await until(()=>f.received.some(entry=>entry.packet.method==='redo'));assert.equal(f.coordinator.inFlight,1);
  let activated=false;const switching=f.coordinator.switch('next',async()=>{activated=true;});f.coordinator.acknowledge('tab',f.coordinator.pending.id,true);await new Promise(resolve=>setTimeout(resolve,20));assert.equal(activated,false);
  const held=f.received.find(entry=>entry.packet.method==='redo');held.ws.send(JSON.stringify({id:held.packet.id,ok:true,result:{saved:true}}));assert.equal((await writing).ok,true);await switching;assert.equal(activated,true);assert.equal(f.coordinator.inFlight,0);
});

test('a brain lost during a write is reported with the change whose result is unknown',async t=>{
  const reports=[],f=await controlled(t,{report:({method,code})=>reports.push(method+':'+code)});assert.equal((await f.hello()).ok,true);
  const writing=f.client.rpc('redo',{documentId,clientId:'editor',epoch:'fixture',operationId:'lost'});writing.catch(()=>{});
  await until(()=>f.received.some(entry=>entry.packet.method==='redo'));
  f.received.find(entry=>entry.packet.method==='redo').ws.terminate();
  await assert.rejects(writing);assert.deepEqual(reports,['hello:offline','redo:unconfirmed']);
});

test('a bridge built without the role table refuses every write',async t=>{
  const upstream=createServer((_req,res)=>res.end()),wss=new WebSocketServer({server:upstream}),received=[];
  wss.on('connection',ws=>ws.on('message',raw=>{const packet=JSON.parse(raw.toString());received.push(packet.method);if(packet.method==='hello')ws.send(JSON.stringify({id:packet.id,ok:true,result:{protocol:2,principal:{id:'fixture',role:'admin'}}}));}));
  upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
  const coordinator=new SwitchCoordinator({timeoutMs:200}),generation=coordinator.generation;coordinator.register('tab',generation);
  const server=createServer((_req,res)=>res.end());let origin;
  const bridge=attachCompanionLive({server,authenticate:()=>{},coordinator,active:()=>({id:'fixture',kind:'remote'}),destination:async()=>({url:`http://127.0.0.1:${upstream.address().port}`,key:'k'}),origin:()=>origin});
  server.listen(0,'127.0.0.1');await once(server,'listening');origin=`http://127.0.0.1:${server.address().port}`;
  const client=await socket(origin.replace(/^http/,'ws')+'/ws',{origin});
  t.after(async()=>{client.ws.terminate();await bridge.close();coordinator.close();for(const ws of wss.clients)ws.terminate();await new Promise(resolve=>wss.close(resolve));await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>upstream.close(resolve))]);});
  assert.equal((await client.rpc('hello',{protocol:2,token:'companion-session',generation,tabId:'tab'})).ok,true);
  assert.equal((await client.rpc('edit',{documentId,clientId:'editor',epoch:'fixture',operationId:'denied'})).error.code,'read_only');
  assert.deepEqual(received,['hello']);
});
test('live drawings pass the bridge: readers watch and get cursors, writers change elements, and the server stays the authority',async t=>{
  const {createDrawing}=await import('../dist/app/drawings/index.js');
  const reader=await fullFixture(t,'reader');await createDrawing(reader.root,'Plan');
  const drawing=(method,params={})=>reader.client.rpc(method,{name:'Plan',clientId:'canvas',...params});
  const opened=await drawing('drawing.open');assert.equal(opened.ok,true,JSON.stringify(opened));
  assert.equal((await drawing('drawing.pointer',{pointer:{x:1,y:2}})).ok,true,'cursors are presence, not writes');
  assert.equal((await drawing('drawing.files.get',{ids:[]})).ok,true);
  const element={id:'r',type:'rectangle',version:1,versionNonce:1,index:'a0'};
  for(const method of ['drawing.update','drawing.files.put'])assert.equal((await drawing(method,{epoch:opened.result.epoch,elements:[element],files:[]})).error.code,'read_only',method);
  assert.equal(reader.gateway.coordinator.inFlight,0);
  // The same reader key is refused by the server directly.
  const direct=await socket(reader.backend.url.replace(/^http/,'ws')+'/ws');t.after(()=>direct.ws.terminate());
  await direct.rpc('hello',{protocol:2,token:reader.key.token});
  const directOpen=await direct.rpc('drawing.open',{name:'Plan',clientId:'direct'});
  assert.equal((await direct.rpc('drawing.update',{name:'Plan',clientId:'direct',epoch:directOpen.result.epoch,elements:[element]})).error.code,'read_only');
  const writer=await fullFixture(t,'writer');await createDrawing(writer.root,'Plan');
  const open=await writer.client.rpc('drawing.open',{name:'Plan',clientId:'canvas'});
  const updated=await writer.client.rpc('drawing.update',{name:'Plan',clientId:'canvas',epoch:open.result.epoch,elements:[element]});
  assert.equal(updated.ok,true,JSON.stringify(updated));assert.equal(updated.result.accepted,1);
  assert.equal(writer.gateway.coordinator.inFlight,0,'the write left the switch barrier on acknowledgement');
  assert.equal((await writer.client.rpc('drawing.close',{name:'Plan',clientId:'canvas'})).ok,true);
  await until(async()=>JSON.parse(await readFile(path.join(writer.root,'drawings','Plan.excalidraw'),'utf8')).elements.length===1);
});
