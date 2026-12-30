import test from "node:test";
import assert from "node:assert/strict";
import {createServer,request as httpRequest} from "node:http";
import {once} from "node:events";
import {WebRuntime,webSchemas} from "../dist/tools/web.js";
import {publicURL,isPublicIPv4,pickPublicAddress,pinnedOptions,createPinnedRequester} from "../dist/tools/research-network.js";
const workspace={root:"/fixture-repo"};
const allow=async()=>true,deny=async()=>false,identity=s=>s;
const call=(name,args)=>({id:"test-call",name,arguments:JSON.stringify(args)});
const braveKey="brave-fixture-credential-012345";
const tavilyKey="tvly-fixture-credential-012345";
const config={VELL_WEB_SEARCH_PROVIDER:"brave",BRAVE_SEARCH_API_KEY:braveKey,TAVILY_API_KEY:tavilyKey};
const utf8=Buffer.byteLength;
const response=(value,opts={})=>new Response(JSON.stringify(value),{status:200,headers:{"content-type":"application/json"},...opts});
const braveResults=[
 {url:"https://nodejs.org/api/fs.html",title:"Node.js <b>documentation</b>",description:"File API &amp; documentation"},
 {url:"https://nodejs.org/api/fs.html#one",title:"Duplicate",description:"Duplicate"},
 {url:"https://127.0.0.1/private",title:"Unsafe",description:"Unsafe"},
 {url:"https://nodejs.org/api/path.html",title:"Path API",description:"Path handling"}
];
const braveReply={type:"search",web:{results:braveResults}};

test("registered tool shapes are strict and bounded",()=>{
  assert.deepEqual(webSchemas.map(s=>s.name),["web_search","web_fetch"]);
  assert.ok(webSchemas.every(x=>x.parameters.additionalProperties===false));
});
test("web requests never run before approval and require explicit configured provider",async()=>{
  let network=0,approvals=0,dns=0;
  const runtime=new WebRuntime({env:config,fetcher:async()=>{network++;return response(braveReply);},
    resolve:async()=>{dns++;return ["8.8.8.8"];},pageRequest:async()=>({mime:"text/plain",text:"ok"})});
  const denied=await runtime.invoke(workspace,call("web_search",{query:"node fs"}),async r=>{approvals++;assert.equal(r.risk,"read");assert.match(r.detail,/API credits/);assert.match(r.detail,/node fs/);assert.doesNotMatch(r.detail,new RegExp(braveKey));return false;},identity);
  assert.equal(denied.status,"denied");assert.equal(network,0);assert.equal(approvals,1);
  assert.equal((await runtime.invoke(workspace,call("web_fetch",{url:"https://nodejs.org/api/fs.html"}),deny,identity)).status,"denied");
  assert.equal(dns,0);
  const absent=new WebRuntime({env:{BRAVE_SEARCH_API_KEY:braveKey},fetcher:async()=>{network++;return response(braveReply);}});
  assert.match((await absent.invoke(workspace,call("web_search",{query:"query"}),allow,identity)).content,/VELL_WEB_SEARCH_PROVIDER/);assert.equal(network,0);
});

test("Brave and Tavily documented request contracts through actual HTTP loopback fixture",async t=>{
  // Production URLs and credentials cannot be overridden by environment. This
  // dependency injected transport verifies the fixed request then relays it
  // to a temporary local HTTP fixture; no live provider call is made.
  const observed=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=Buffer.concat(chunks).toString();observed.push({method:req.method,url:req.url,headers:req.headers,body});
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify(req.method==="GET"?braveReply:{results:[{url:"https://docs.tavily.com/documentation",title:"Tavily docs",content:"Documentation result"}]}));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const relay=async(url,init)=>{
    const u=new URL(url);
    assert.equal(init.redirect,"error");assert.equal(init.credentials,"omit");
    assert.ok(["https://api.search.brave.com/res/v1/web/search","https://api.tavily.com/search"].includes(u.origin+u.pathname));
    return fetch("http://127.0.0.1:"+server.address().port+u.pathname+u.search,init);
  };
  let runtime=new WebRuntime({env:config,fetcher:relay});
  const a=await runtime.invoke(workspace,call("web_search",{query:"Node.js fs site:nodejs.org",max_results:4}),allow,identity);
  assert.equal(a.status,"ok",a.content);const data=JSON.parse(a.content);
  assert.equal(data.results.length,2);assert.equal(data.results[0].title,"Node.js documentation");assert.match(data.results[0].excerpt,/File API & documentation/);assert.equal(data.results[0].url,"https://nodejs.org/api/fs.html");
  const wire=observed[0];assert.equal(wire.method,"GET");assert.equal(wire.headers["x-subscription-token"],braveKey);
  const params=new URLSearchParams(wire.url.split("?")[1]);assert.equal(params.get("q"),"Node.js fs site:nodejs.org");assert.equal(params.get("count"),"4");assert.equal(params.get("text_decorations"),"false");assert.equal(params.get("result_filter"),"web");
  runtime=new WebRuntime({env:{...config,VELL_WEB_SEARCH_PROVIDER:"tavily"},fetcher:relay});
  const b=await runtime.invoke(workspace,call("web_search",{query:"Tavily docs",max_results:1}),allow,identity);
  assert.equal(b.status,"ok",b.content);assert.equal(JSON.parse(b.content).results[0].excerpt,"Documentation result");
  const tavily=observed[1];assert.equal(tavily.method,"POST");assert.equal(tavily.headers.authorization,"Bearer "+tavilyKey);
  const payload=JSON.parse(tavily.body);assert.equal(payload.query,"Tavily docs");assert.equal(payload.search_depth,"basic");assert.equal(payload.auto_parameters,false);assert.equal(payload.include_answer,false);assert.equal(payload.include_raw_content,false);
  assert.doesNotMatch(a.content,new RegExp(braveKey));assert.doesNotMatch(b.content,new RegExp(tavilyKey));
});
test("search cache requires fresh approval, scoped to workspace/account/query/count and expires",async()=>{
  let clock=1000,calls=0,approvals=0;const env={...config};
  const runtime=new WebRuntime({env,now:()=>clock,fetcher:async()=>{calls++;return response(braveReply);}});
  const invoke=(w=workspace,n=3,auth=allow)=>runtime.invoke(w,call("web_search",{query:"query",max_results:n}),async req=>{approvals++;return auth(req);},identity);
  assert.equal(JSON.parse((await invoke()).content).cached,false);
  assert.equal(JSON.parse((await invoke()).content).cached,true);assert.equal(calls,1);assert.equal(approvals,2);
  assert.equal((await invoke(workspace,3,deny)).status,"denied");assert.equal(calls,1);
  assert.equal(JSON.parse((await invoke({root:"/another"})).content).cached,false);assert.equal(calls,2);
  assert.equal(JSON.parse((await invoke(workspace,4)).content).cached,false);assert.equal(calls,3);
  env.BRAVE_SEARCH_API_KEY=braveKey+"changed";
  assert.equal(JSON.parse((await invoke()).content).cached,false);assert.equal(calls,4);
  clock+=120001;assert.equal(JSON.parse((await invoke()).content).cached,false);assert.equal(calls,5);
});
test("query validation, no secret disclosure, no credential in result",async()=>{
  let calls=0,approval=0;
  const runtime=new WebRuntime({env:config,fetcher:async()=>{calls++;return response({type:"search",web:{results:[{url:"https://nodejs.org/api/",title:"echo "+braveKey,description:"other "+tavilyKey}]}});}});
  const invoke=(q,max_results,redactor=identity)=>runtime.invoke(workspace,call("web_search",{query:q,max_results}),async()=>{approval++;return true;},redactor);
  for(const bad of ["","\nq","a".repeat(801),"abc "+braveKey,"abc "+tavilyKey,"ask model-fixture-key"]){
    const result=await invoke(bad,4,s=>s.replace("model-fixture-key","[REDACTED]"));
    assert.equal(result.status,"error",result.content);
  }
  for(const n of [0,9,1.5,"8"])assert.equal((await invoke("okay",n)).status,"error");
  assert.equal(calls,0);assert.equal(approval,0);
  const result=await invoke("okay",1);assert.equal(result.status,"ok");assert.ok(!result.content.includes(braveKey));assert.ok(!result.content.includes(tavilyKey));
  assert.match(result.content,/REDACTED/);
});
test("malformed, disallowed redirect, non-JSON and oversized search responses fail without raw errors or leaks",async()=>{
  const failures=[
    async()=>new Response(braveKey,{status:401,headers:{"content-type":"text/plain"}}),
    async()=>new Response("<html>"+braveKey,{headers:{"content-type":"text/html"}}),
    async()=>new Response("{bad json",{headers:{"content-type":"application/json"}}),
    async()=>response({web:{results:{}}}),
    async()=>new Response("x".repeat(513*1024),{headers:{"content-type":"application/json"}}),
    async()=>new Response("",{status:302,headers:{location:"https://evil.example.com/", "content-type":"application/json"}}),
    async()=>{throw Error("raw network authorization: "+braveKey);}
  ];
  for(const fetcher of failures){
    const runtime=new WebRuntime({env:config,fetcher});const r=await runtime.invoke(workspace,call("web_search",{query:"test"}),allow,identity);
    assert.equal(r.status,"error",r.content);assert.ok(!r.content.includes(braveKey));
  }
});
test("bounded concurrency and rate limits enforced, cancellation before review and during transport is honest",async()=>{
  let clock=1;const runtime=new WebRuntime({env:config,now:()=>clock,fetcher:async()=>response(braveReply)});
  for(let i=0;i<12;i++)assert.equal((await runtime.invoke(workspace,call("web_search",{query:"test "+i}),allow,identity)).status,"ok");
  assert.match((await runtime.invoke(workspace,call("web_search",{query:"13"}),allow,identity)).content,/limit reached/);
  clock+=60001;assert.equal((await runtime.invoke(workspace,call("web_search",{query:"14"}),allow,identity)).status,"ok");
  let releases=[],started=0;
  const slow=new WebRuntime({env:config,fetcher:async(_u,init)=>new Promise((resolve,reject)=>{started++;releases.push(()=>resolve(response(braveReply)));init.signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true});})});
  const ctrl=new AbortController();
  const a=slow.invoke(workspace,call("web_search",{query:"a"}),allow,identity,ctrl.signal);
  const b=slow.invoke(workspace,call("web_search",{query:"b"}),allow,identity);
  await new Promise(r=>setImmediate(r));assert.equal(started,2);
  assert.match((await slow.invoke(workspace,call("web_search",{query:"c"}),allow,identity)).content,/at most two/i);
  ctrl.abort();assert.equal((await a).status,"cancelled");releases[1]();assert.equal((await b).status,"ok");
  assert.equal((await slow.invoke(workspace,call("web_search",{query:"d"}),allow,identity,ctrl.signal)).status,"cancelled");
});
test("SSRF policy rejects URL ambiguity, credentials, IP forms, non-default ports, non-HTTPS and reserved hostnames",()=>{
  for(const bad of ["http://nodejs.org/", "file:///etc/passwd","https://localhost/","https://foo.local/","https://foo.internal/","https://nodejs.org:444/","https://nodejs.org./","https://user:pass@nodejs.org/","https://0x7f000001/","https://0177.0.0.1/","https://2130706433/","https://[::1]/","https://[::ffff:8.8.8.8]/","https://8.8.8.8/","https://nodejs.org\\@127.0.0.1/","https://nodejs.org/?access_token=abc","https://nodejs.org/\n"]){
    assert.throws(()=>publicURL(bad),undefined,bad);
  }
  assert.equal(publicURL("https://nodejs.org:443/api/fs.html#anchor").href,"https://nodejs.org/api/fs.html");
  for(const ip of ["0.0.0.0","10.1.2.3","100.64.0.1","127.255.0.1","169.254.169.254","172.31.1.1","192.0.0.1","192.0.2.7","192.168.1.1","198.18.0.1","198.51.100.2","203.0.113.1","224.0.0.1","240.0.0.1","255.255.255.255","::1"])assert.equal(isPublicIPv4(ip),false,ip);
  for(const ip of ["1.1.1.1","8.8.8.8","172.32.1.1","100.128.1.1"])assert.equal(isPublicIPv4(ip),true,ip);
});
test("DNS all IPv4 results must be public before pinning; request authenticates approved hostname not resolved IP",async()=>{
  const u=publicURL("https://nodejs.org/api/fs.html?q=test");
  const signal=new AbortController().signal;
  await assert.rejects(()=>pickPublicAddress(u,async()=>["8.8.8.8","127.0.0.1"],signal));
  await assert.rejects(()=>pickPublicAddress(u,async()=>[],signal));
  assert.equal(await pickPublicAddress(u,async host=>{assert.equal(host,"nodejs.org");return ["8.8.8.8","1.1.1.1"];},signal),"8.8.8.8");
  const options=pinnedOptions(u,"8.8.8.8",signal);assert.equal(options.hostname,"8.8.8.8");assert.equal(options.port,443);assert.equal(options.servername,"nodejs.org");assert.equal(options.headers.Host,"nodejs.org");assert.equal(options.path,"/api/fs.html?q=test");assert.equal(options.rejectUnauthorized,true);assert.equal(options.agent,false);assert.equal(options.method,"GET");
  assert.equal(typeof options.checkServerIdentity,"function");
  assert.equal(options.checkServerIdentity("8.8.8.8",{subjectaltname:"DNS:nodejs.org",subject:{CN:"nodejs.org"}}),undefined);
  assert.ok(options.checkServerIdentity("8.8.8.8",{subjectaltname:"DNS:not-nodejs.org",subject:{CN:"not-nodejs.org"}}) instanceof Error);assert.ok(!("Authorization" in options.headers));assert.ok(!("Cookie" in options.headers));
  assert.throws(()=>pinnedOptions(u,"127.0.0.1",signal));
});
test("approved page retrieval strips benign markup, returns actual source URL, bounded text and citation metadata",async()=>{
  let dns=0,requests=0,approved=0;
  const page="<html><head><title>Node &amp; FS</title><script>alert('no')</script></head><body><style>.x{}</style><h1>Docs</h1><p>File methods &lt;data&gt;</p><p>"+("📘".repeat(5000))+"</p><!--hidden--></body></html>";
  const runtime=new WebRuntime({env:config,resolve:async host=>{dns++;assert.equal(host,"nodejs.org");return ["8.8.8.8"];},pageRequest:async(url,ip)=>{requests++;assert.equal(url.href,"https://nodejs.org/api/fs.html");assert.equal(ip,"8.8.8.8");return{mime:"text/html",text:page};}});
  const r=await runtime.invoke(workspace,call("web_fetch",{url:"https://nodejs.org/api/fs.html#docs"}),async req=>{approved++;assert.equal(req.risk,"read");assert.match(req.detail,/https:\/\/nodejs.org\/api\/fs.html/);assert.equal(dns,0);return true;},identity);
  assert.equal(r.status,"ok",r.content);assert.equal(approved,1);assert.equal(dns,1);assert.equal(requests,1);
  const doc=JSON.parse(r.content);assert.equal(doc.title,"Node & FS");assert.equal(doc.url,"https://nodejs.org/api/fs.html");assert.match(doc.text,/File methods <data>/);assert.doesNotMatch(doc.text,/alert\(|hidden|\.x\{/);assert.equal(doc.truncated,true);assert.ok(utf8(r.content)<=32*1024);assert.match(doc.notice,/untrusted/);
});
test("page requests rejected for unresolved/private DNS, credentials, invalid args or approval denial",async()=>{
  let called=0,approved=0;
  const runtime=new WebRuntime({env:config,resolve:async()=>["8.8.8.8","10.0.0.5"],pageRequest:async()=>{called++;return {mime:"text/plain",text:"ok"};}});
  const auth=async()=>{approved++;return true;};
  for(const args of [{url:1},{url:"https://10.0.0.1/"},{url:"https://nodejs.org/?token=private"},{url:"https://nodejs.org/?q="+braveKey},{url:"https://nodejs.org/?q=secret-model-credential"},{url:"https://nodejs.org/",extra:true}]){
    assert.equal((await runtime.invoke(workspace,call("web_fetch",args),auth,s=>s.replace("secret-model-credential","[REDACTED]"))).status,"error");
  }
  assert.equal(approved,0);assert.equal(called,0);
  const r=await runtime.invoke(workspace,call("web_fetch",{url:"https://nodejs.org/"}),auth,identity);assert.equal(r.status,"error");assert.match(r.content,/DNS/);assert.equal(approved,1);assert.equal(called,0);
});
test("search response output remains valid JSON and bounded, with generated control-heavy Unicode citations",async()=>{
  const rows=Array.from({length:8},(_,i)=>({url:"https://nodejs.org/"+i+"?q="+"x".repeat(1850),title:"\"".repeat(256),content:"\"".repeat(1500)}));
  const runtime=new WebRuntime({env:{...config,VELL_WEB_SEARCH_PROVIDER:"tavily"},fetcher:async()=>response({results:rows})});
  const r=await runtime.invoke(workspace,call("web_search",{query:"docs",max_results:8}),allow,identity);
  assert.equal(r.status,"ok");assert.ok(utf8(r.content)<=32*1024);const data=JSON.parse(r.content);assert.ok(data.results.length>0);assert.equal(data.truncated,true);
});

test("pinned page protocol enforces redirects, MIME, encoding and streaming byte caps through actual HTTP fixture",async t=>{
  const received=[];
  const server=createServer(async(req,res)=>{
    received.push(req.url);
    if(req.url==="/redirect"){res.writeHead(302,{Location:"http://127.0.0.1/unsafe"});res.end();return;}
    if(req.url==="/binary"){res.writeHead(200,{"Content-Type":"application/octet-stream"});res.end("bad");return;}
    if(req.url==="/invalid-utf8"){res.writeHead(200,{"Content-Type":"text/plain; charset=UTF-8"});res.end(Buffer.from([0xff,0xfe]));return;}
    if(req.url==="/encoding"){res.writeHead(200,{"Content-Type":"text/plain","Content-Encoding":"gzip"});res.end("bad");return;}
    if(req.url==="/charset"){res.writeHead(200,{"Content-Type":"text/plain; charset=iso-8859-1"});res.end("bad");return;}
    if(req.url==="/declared"){res.writeHead(200,{"Content-Type":"text/plain","Content-Length":513*1024});res.end();return;}
    if(req.url==="/stream"){
      res.writeHead(200,{"Content-Type":"text/plain"});
      for(let i=0;i<9;i++){if(res.destroyed)break;res.write(Buffer.alloc(64*1024,"x"));}
      res.end();return;
    }
    res.writeHead(200,{"Content-Type":"text/plain; charset=UTF-8"});res.end("Actual documentation fixture");
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");t.after(()=>new Promise(resolve=>server.close(resolve)));
  const pinned=createPinnedRequester((options,cb)=>{
    assert.equal(options.hostname,"8.8.8.8");assert.equal(options.servername,"nodejs.org");
    assert.equal(options.agent,false);assert.equal(options.rejectUnauthorized,true);
    // Test-only relay exercises actual request/stream reader and HTTP errors, not TLS authentication.
    return httpRequest({hostname:"127.0.0.1",port:server.address().port,path:options.path,method:options.method,
      signal:options.signal,headers:options.headers,agent:false},cb);
  });
  const signal=new AbortController().signal;
  const result=await pinned(publicURL("https://nodejs.org/ok"),"8.8.8.8",signal);
  assert.deepEqual(result,{mime:"text/plain",text:"Actual documentation fixture"});
  for(const [p,reason] of [["redirect",/HTTP 302/],["binary",/not a supported/],["encoding",/Compressed/],["charset",/character encoding/],["invalid-utf8",/malformed UTF-8/],["declared",/size limit/],["stream",/size limit/]]){
    await assert.rejects(pinned(publicURL("https://nodejs.org/"+p),"8.8.8.8",signal),reason);
  }
  assert.equal(received.filter(p=>p==="/unsafe").length,0);
});

test("malformed repeated HTML tags finish within a bounded local budget",async()=>{
  const html="<title".repeat(70000);
  const runtime=new WebRuntime({env:config,resolve:async()=>["8.8.8.8"],pageRequest:async()=>({mime:"text/html",text:html})});
  const start=performance.now();
  const r=await runtime.invoke(workspace,call("web_fetch",{url:"https://nodejs.org/"}),allow,identity);
  assert.equal(r.status,"ok");assert.ok(performance.now()-start<2000,"adversarial markup extraction took longer than 2 seconds");
  assert.ok(Buffer.byteLength(r.content)<=32*1024);
});
