import test from "node:test";
import assert from "node:assert/strict";
import {readConfig, PROVIDER_NAMES, providerKeyName, providerIsLocal, endpoint, redactor} from "../dist/core/config.js";

const remote = [
  ["nvidia","https://integrate.api.nvidia.com/v1","NVIDIA_API_KEY"],
  ["deepseek","https://api.deepseek.com/","DEEPSEEK_API_KEY"],
  ["zai","https://api.z.ai/api/paas/v4","ZAI_API_KEY"],
  ["zai-coding","https://api.z.ai/api/coding/paas/v4","ZAI_API_KEY"],
  ["moonshot","https://api.moonshot.ai/v1","MOONSHOT_API_KEY"],
  ["mistral","https://api.mistral.ai/openai/v1","MISTRAL_API_KEY"],
  ["gemini","https://generativelanguage.googleapis.com/v1beta/openai","GEMINI_API_KEY"],
];

for (const [name, url, keyName] of remote) {
  test(name + " uses official pinned HTTPS destination and its own API key", () => {
    assert.ok(PROVIDER_NAMES.includes(name));
    assert.equal(providerKeyName(name), keyName);
    assert.equal(providerIsLocal(name), false);
    assert.throws(() => readConfig({provider:name}, {VELL_API_KEY:"wrong-key", VELL_BASE_URL:"https://example.com/v1"}), new RegExp(keyName));
    const config = readConfig({provider:name, model:"fixture-model", stream:false}, {[keyName]:"test-key", VELL_BASE_URL:"https://example.com/v1"});
    assert.equal(config.endpoint.href,url);
    assert.equal(config.key,"test-key");
    assert.equal(config.protocol,"openai");
    assert.equal(config.model,"fixture-model");
    assert.equal(config.stream,false);
    assert.equal(redactor(config.key)("prefix:test-key"),"prefix:[REDACTED]");
  });
}

test("LM Studio supports no-auth localhost and an optional API token without accepting a remote override", () => {
  assert.ok(PROVIDER_NAMES.includes("lmstudio"));
  assert.equal(providerIsLocal("ollama"),true);
  assert.equal(providerIsLocal("lmstudio"),true);
  assert.equal(providerKeyName("lmstudio"),"LM_API_TOKEN");
  const local = readConfig({provider:"lmstudio"}, {VELL_BASE_URL:"https://example.com/v1"});
  assert.equal(local.endpoint.href,"http://127.0.0.1:1234/v1");
  assert.equal(local.key,"");
  assert.equal(readConfig({provider:"lmstudio"}, {LM_API_TOKEN:"fixture-token"}).key,"fixture-token");
  assert.throws(()=>readConfig({provider:"lmstudio"},{LM_API_TOKEN:"bad\r\nheader"}), /Invalid API key/);
});

test("custom endpoints retain strict URL, scheme, and local no-key rules", () => {
  for(const url of ["http://example.com/v1","http://127.0.0.1.evil.com/v1","https://user:password@example.com/v1","https://example.com/v1?q=key","https://example.com/v1#anchor","file:///etc/passwd","https:example.com","https:\\example.com","https://example.com/v1\u0000","http://192.168.1.1:1234/v1"]) {
    assert.throws(()=>endpoint(url));
  }
  assert.equal(readConfig({provider:"custom"},{VELL_BASE_URL:"http://localhost:8080/v1/"}).key,"");
  assert.equal(endpoint("http://[::1]:8080/v1").href,"http://[::1]:8080/v1");
  assert.throws(()=>readConfig({provider:"custom"},{VELL_BASE_URL:"https://example.com/v1"}), /VELL_API_KEY/);
  assert.equal(readConfig({provider:"anthropic-custom"},{VELL_BASE_URL:"https://example.com/v1",VELL_API_KEY:"key"}).protocol,"anthropic");
});

test("old provider defaults and explicit configuration precedence stay intact", () => {
  const c=readConfig({provider:"openrouter",model:"chosen-model"},{VELL_PROVIDER:"nvidia",OPENROUTER_API_KEY:"key",VELL_MODEL:"env-model",VELL_STREAM:"0"});
  assert.equal(c.name,"openrouter");
  assert.equal(c.model,"chosen-model");
  assert.equal(c.stream,false);
  assert.equal(readConfig({}, {OPENROUTER_API_KEY:"key"}).name,"openrouter");
  assert.throws(()=>readConfig({provider:"toString"},{}), /Unknown provider/);
  assert.throws(()=>readConfig({provider:"openai"},{OPENAI_API_KEY:"bad\tkey"}), /Invalid API key/);
});

test("presets route real adapter catalogue and chat requests to documented bases without networking", async t => {
  const {makeProvider}=await import("../dist/providers/index.js");
  const requests=[];
  t.mock.method(globalThis,"fetch", async (url, init)=>{
    const req={url:String(url),method:init.method,headers:init.headers,body:init.body?JSON.parse(init.body):undefined};
    requests.push(req);
    const json=req.method==="GET"?{data:[{id:"fixture-model",name:"Fixture model"}]}:
      {choices:[{message:{content:"fixture reply"},finish_reason:"stop"}],usage:{prompt_tokens:3,completion_tokens:2}};
    return new Response(JSON.stringify(json),{headers:{"content-type":"application/json"}});
  });
  const cases=[
     ...remote.map(([provider,url,keyName])=>({provider,url,keyName,key:"offline-test-key"})),
     {provider:"lmstudio",url:"http://127.0.0.1:1234/v1",keyName:"LM_API_TOKEN",key:""},
     {provider:"lmstudio",url:"http://127.0.0.1:1234/v1",keyName:"LM_API_TOKEN",key:"local-token"},
  ];
  for(const item of cases) {
    const c=readConfig({provider:item.provider,model:"fixture-model",stream:false},{[item.keyName]:item.key});
    const p=makeProvider(c);
    const n=requests.length;
    assert.deepEqual(await p.listModels(),[{id:"fixture-model",label:"Fixture model"}]);
    const emitted=[];
    const result=await p.complete([{role:"user",content:"fixture prompt"}],[],e=>emitted.push(e));
    assert.equal(result.text,"fixture reply");
    assert.equal(result.finish,"stop");
    const [get,post]=requests.slice(n);
    const base=item.url.replace(/\/$/,"");
    assert.equal(get.url,base+"/models");
    assert.equal(post.url,base+"/chat/completions");
    assert.equal(get.headers.Authorization,item.key?"Bearer "+item.key:undefined);
    assert.equal(post.headers.Authorization,item.key?"Bearer "+item.key:undefined);
    assert.equal(post.body.model,"fixture-model");
    assert.equal(post.body.stream,false);
    assert.equal(post.body.messages[0].content,"fixture prompt");
    assert.equal(emitted[0].type,"stream");
    assert.equal(emitted[0].phase,"buffered");
    assert.equal(emitted.find(e=>e.type==="text").text,"fixture reply");
  }
});
