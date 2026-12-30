import test from "node:test";
import assert from "node:assert/strict";
import {sourceLines,visibleCodeLine,reviewRows,paginate,reviewSummary} from "../src/vell/review-model.ts";
const width=s=>Array.from(s).length,safe=s=>s;
test("structured preview preserves delimiter-looking content and operation side",()=>{
 const req={title:"Edit",risk:"write",detail:"ignored",change:{path:"a",kind:"fragment",before:"--- insert ---\r\n\told  ",after:"--- remove ---\nnew"}};
 const rows=reviewRows(req,80,width,safe);
 assert.deepEqual(rows.map(x=>x.kind),["remove","remove","add","add"]);
 assert.equal(rows[0].text,"--- insert ---␍⏎");assert.equal(rows[1].text,"⇥old··");
 assert.equal(rows[2].text,"--- remove ---⏎");
});
test("lossless line boundaries: empty, trailing LF, CRLF and no newline",()=>{
 assert.deepEqual(sourceLines(""),[]);
 assert.deepEqual(sourceLines("a\r\n\nlast"),[{text:"a",eol:"CRLF"},{text:"",eol:"LF"},{text:"last",eol:""}]);
 assert.equal(visibleCodeLine("hello ","CRLF"),"hello·␍⏎");
 assert.equal(reviewSummary({kind:"fragment",path:"a",before:"x",after:"y"}),"Exact fragment · 1 → 1 line");
});
test("long path is also reviewed and no wrapped characters vanish",()=>{
 const req={title:"Write",risk:"write",detail:"ignored",change:{kind:"create",path:"very/long/file/path/that/needs/complete/review.txt",before:null,after:"0123456789abcdefgh"}};
 const rows=reviewRows(req,12,width,safe);
 const p=rows.filter(x=>x.kind==="body").map(x=>x.text).join("");
 assert.equal(p,"Path: "+req.change.path);
 assert.equal(rows.filter(x=>x.kind==="add").map(x=>x.text).join(""),req.change.after);
 assert(paginate(rows,2).every(x=>x.length<=2));
});
test("generic access review keeps all text including blank lines",()=>{
 const r=reviewRows({title:"Read",risk:"read",detail:"first\n\nlast"},80,width,safe);assert.deepEqual(r.map(x=>x.text),["first","","last"]);
});
