// Image OCR for the red-amount monthly usage layout. The file stays in memory.
const assets=new URL('./ocr/',import.meta.url);
let loadEngine;
function engine(){
  if(window.Tesseract)return Promise.resolve(window.Tesseract);
  if(!loadEngine)loadEngine=new Promise((ok,no)=>{
    const script=document.createElement('script');script.src=new URL('tesseract.min.js',assets);
    script.onload=()=>window.Tesseract?ok(window.Tesseract):no(Error('画像読み取り機能を起動できませんでした。'));
    script.onerror=()=>no(Error('画像読み取りファイルが見つかりません。ZIPのファイル一式を配置してください。'));
    document.head.append(script);
  }).catch(e=>{loadEngine=null;throw e});
  return loadEngine;
}
function canvas(w,h){
  const c=document.createElement('canvas');c.width=w;c.height=h;
  return [c,c.getContext('2d',{willReadFrequently:true})];
}
async function image(file){
  const url=URL.createObjectURL(file);
  const img=new Image();
  try{
    await new Promise((ok,no)=>{img.onload=ok;img.onerror=()=>no(Error('画像を開けませんでした。JPEGかPNGを選んでください。'));img.src=url;});
    if(img.naturalWidth<260||img.naturalHeight<img.naturalWidth||img.naturalHeight/img.naturalWidth>5)throw Error('この画面形式に対応していません。縦長の利用状況画面を、切り抜かずに選んでください。');
    const w=709,h=Math.round(img.naturalHeight*w/img.naturalWidth),[out,c]=canvas(w,h);
    c.drawImage(img,0,0,w,h);
    return {w,h,p:c.getImageData(0,0,w,h).data};
  }finally{URL.revokeObjectURL(url)}
}
function redCenters({w,h,p}){
  const bands=[];
  let last=-100;
  for(let y=0;y<h;y++){
    let count=0;
    for(let x=Math.round(w*.75);x<w*.97;x+=2){
      const i=(y*w+x)*4;
      if(p[i]>140&&p[i]-p[i+1]>47&&p[i]-p[i+2]>31)count++;
    }
    if(count<=w*.08)continue;
    if(y-last>10)bands.push({first:y,last:y});else bands.at(-1).last=y;
    last=y;
  }
  return bands.filter(b=>b.last-b.first>=28&&b.last-b.first<=73).map(b=>Math.floor((b.last+b.first)/2));
}
const SLOT=110;
// The three text columns are converted to high-contrast strips. Each row
// occupies its own slot so OCR omissions can never shift a later amount.
const crops={
  name:{x0:25,x1:515,d0:-44,d1:-4,threshold:99},
  date:{x0:60,x1:206,d0:7,d1:37,threshold:70},
  amount:{x0:534,x1:669,d0:-17,d1:17,threshold:72}
};
const lum=(p,i)=>.299*p[i]+.587*p[i+1]+.114*p[i+2];
function strip(src,ys,kind){
  const q=crops[kind],wid=q.x1-q.x0,hei=q.d1-q.d0,[c,ctx]=canvas((wid+12)*2,ys.length*SLOT);
  ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.imageSmoothingEnabled=false;
  const [tmp,t]=canvas(wid,hei), data=t.createImageData(wid,hei);
  ys.forEach((y,row)=>{
    const ref=(Math.max(0,Math.min(src.h-1,y+q.d0))*src.w+10)*4;
    const light=lum(src.p,ref)>138;
    for(let v=0;v<hei;v++)for(let x=0;x<wid;x++){
      const py=y+q.d0+v, j=(v*wid+x)*4, i=(py*src.w+x+q.x0)*4;
      const l=py>=0&&py<src.h?lum(src.p,i):(light?255:0);
      const ink=py>=0&&py<src.h&&(kind==='amount'?l<q.threshold:(light?l<138:l>=q.threshold));
      data.data[j]=data.data[j+1]=data.data[j+2]=ink?0:255;data.data[j+3]=255;
    }
    t.putImageData(data,0,0);ctx.drawImage(tmp,12,row*SLOT+12,wid*2,hei*2);
  });
  return c;
}
async function readStrip(w,src,ys,kind){
  await w.setParameters({tessedit_pageseg_mode:'6',preserve_interword_spaces:'0',tessedit_char_whitelist:kind==='amount'?'0123456789,¥￥−-':''});
  const {data}=await w.recognize(strip(src,ys,kind),{},{blocks:true,text:true});
  const vals=ys.map(()=>[]);
  for(const b of data.blocks||[])for(const p of b.paragraphs||[])for(const l of p.lines||[]){
    const row=Math.floor(((l.bbox.y0+l.bbox.y1)/2)/SLOT);
    if(vals[row]&&l.text.trim())vals[row].push(l.text.trim());
  }
  return vals.map(ls=>ls.join(' '));
}
const norm=s=>String(s||'').normalize('NFKC');
export function readAmount(raw){
  const s=norm(raw).replace(/[¥￥\s]/g,'').replace(/−/g,'-');
  if(!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s))return null;
  const n=Number(s.replace(/,/g,''));
  return Number.isSafeInteger(n)&&n!==0&&Math.abs(n)<=100000000?n:null;
}
const iso=d=>d.toISOString().slice(0,10);
export function transactionDate(raw,ref){
  if(!/^(?:19|20)\d{2}-\d\d-\d\d$/.test(ref))return '';
  const d=new Date(ref+'T00:00:00Z');
  if(!Number.isFinite(+d)||iso(d)!==ref)return '';
  const s=norm(raw).replace(/\s+/g,'');
  if(s==='今日')return ref;
  if(s==='昨日'){d.setUTCDate(d.getUTCDate()-1);return iso(d);}
  const rel=s.match(/^(\d{1,2})日前$/);
  if(rel){d.setUTCDate(d.getUTCDate()-Number(rel[1]));return iso(d);}
  const md=s.match(/^(\d{1,2})[\/月](\d{1,2})日?$/);
  if(!md)return '';
  const mo=+md[1],day=+md[2];
  for(let y=d.getUTCFullYear();y>=d.getUTCFullYear()-1;y--){
    const q=new Date(Date.UTC(y,mo-1,day));
    if(q.getUTCMonth()+1===mo&&q.getUTCDate()===day&&q<=d)return iso(q);
  }
  return '';
}
export async function readStatementImage(file,update=()=>{},signal){
  if(!file||file.size>15*1024*1024||!/\.(jpe?g|png)$/i.test(file.name))throw Error('15MB以下のJPEGまたはPNGを選んでください。');
  const stop=()=>{if(signal?.aborted)throw new DOMException('Cancelled','AbortError')};
  const src=await image(file);stop();
  const ys=redCenters(src);
  if(!ys.length||ys.length>40)throw Error('赤い金額欄が見つかりません。このタイプの利用状況画面を、拡大・切り抜きせずに選んでください。');
  let fingerprint='';
  if(globalThis.crypto?.subtle){
    try{fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('')}catch{}
  }
  update('読み取り機能を準備しています…');stop();
  const tess=await engine();stop();
  const worker=await tess.createWorker(['jpn','eng'],1,{
    workerPath:new URL('worker.min.js',assets).href, workerBlobURL:false,
    corePath:new URL('tesseract-core-lstm.wasm.js',assets).href,
    langPath:new URL('lang',assets).href, cacheMethod:'none',
    errorHandler:()=>{}
  });
  let terminated=false;
  const cancel=()=>{terminated=true;void worker.terminate();};
  signal?.addEventListener('abort',cancel,{once:true});
  // Keep enough memory for iPhone Safari by using one worker and three strips.
  try{
    stop();update('店名や利用日を読み取っています…');
    const names=await readStrip(worker,src,ys,'name');stop();
    const dates=await readStrip(worker,src,ys,'date');stop();
    update('金額を読み取っています…');
    const amounts=await readStrip(worker,src,ys,'amount');stop();
    const rows=ys.map((_,i)=>({shop:names[i],rawDate:dates[i],rawAmount:amounts[i],amount:readAmount(amounts[i]),imageKey:fingerprint?('image:'+fingerprint+':'+i):''}));
    return {rows};
  }finally{
    signal?.removeEventListener('abort',cancel);
    if(!terminated)await worker.terminate();
  }
}
