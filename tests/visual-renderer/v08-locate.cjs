const {chromium}=require('playwright-core'),Chromium=require('@sparticuz/chromium'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const frame=JSON.parse(fs.readFileSync(process.argv[2],'utf8')),needle=String(process.argv[3]);
 const browser=await chromium.launch({executablePath:await Chromium.executablePath(),headless:true,args:Chromium.args});
 try{
  const page=await browser.newPage({viewport:{width:2100,height:1020}});await page.goto('file://'+path.resolve('terminal.html'));
  const lines=await page.evaluate(f=>renderCapture(f.bytes,f.cols,f.rows),frame);
  console.log(JSON.stringify(lines.map((text,row)=>({row,col:text.indexOf(needle),text})).filter(l=>l.col>=0)));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
