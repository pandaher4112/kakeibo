(()=>{
'use strict';
const base=new URL('.',document.currentScript.src);
function importStep(action,signal,ms,message){
  return new Promise((resolve,reject)=>{
    const cancel=()=>finish(reject,new DOMException('Cancelled','AbortError'));
    const finish=(fn,value)=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      fn(value);
    };
    const timer=setTimeout(()=>finish(reject,new Error(message)),ms);
    if(signal.aborted){cancel();return;}
    signal.addEventListener('abort',cancel,{once:true});
    Promise.resolve().then(action).then(
      v=>finish(resolve,v),e=>finish(reject,e));
  });
}
const copyImportMessage='ファイルを取得できませんでした。Googleドライブなどのファイルは「このiPhone内」または「このiPad内」に保存し、そのコピーを選び直してください。';
async function readImportCopy(file,signal,limit,ext,format){
  if(!ext.test(file.name)||file.size>limit*1024*1024)throw Error(limit+'MB以下の'+format+'を選んでください。');
  const reader=new FileReader();
  try{
    const data=await importStep(()=>new Promise((resolve,reject)=>{
      reader.onload=()=>resolve(reader.result);
      reader.onerror=reader.onabort=()=>reject(new Error(copyImportMessage));
      reader.readAsArrayBuffer(file);
    }),signal,25000,copyImportMessage);
    if(!data?.byteLength)throw Error(copyImportMessage);
    return new File([data],file.name,{type:file.type,lastModified:file.lastModified});
  }catch(e){
    if(signal.aborted)throw e;
    throw Error(copyImportMessage);
  }finally{
    if(reader.readyState===FileReader.LOADING)reader.abort();
  }
}
const csvNorm=s=>String(s??'').normalize('NFKC').trim();
function csvTable(text){
  const out=[];let row=[],value='',quoted=false,closed=false;
  const cell=()=>{row.push(value);value='';closed=false;}
  const record=()=>{cell();if(row.some(s=>s.trim()))out.push(row);row=[];}
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'&&text[i+1]==='"'){value+='"';i++;}
      else if(c==='"'){quoted=false;closed=true;}
      else value+=c;
    }else if(c===','){cell();}
    else if(c==='\r'||c==='\n'){if(c==='\r'&&text[i+1]==='\n')i++;record();}
    else if(c==='"'&&!value&&!closed){quoted=true;}
    else if(closed||c==='"'){throw Error('CSVの引用符の形式が正しくありません。元のCSVを選び直してください。');}
    else value+=c;
  }
  if(quoted)throw Error('CSVの途中で引用符が閉じていません。元のCSVを選び直してください。');
  if(row.length||value||closed)record();
  return out;
}
function csvDate(v){
  const k=csvNorm(v).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/);
  if(!k)return '';
  const [,y,m,d]=k.map(Number),date=new Date(Date.UTC(y,m-1,d));
  if(y<2000||y>2199||date.getUTCFullYear()!==y||date.getUTCMonth()+1!==m||date.getUTCDate()!==d)return '';
  return date.toISOString().slice(0,10);
}
function csvYen(v){
  const k=csvNorm(v);
  if(!k||/^[-—–]$/.test(k))return 0;
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(k))return null;
  const n=Number(k.replaceAll(',',''));
  return Number.isSafeInteger(n)&&n<=1000000000?n:null;
}
function parsePayPayCSV(text){
  const [head,...table]=csvTable(text.replace(/^\uFEFF/,''));
  if(!head)throw Error('CSVにデータがありません。');
  const names=head.map(csvNorm), fields=['取引日','出金金額(円)','入金金額(円)','取引内容','取引先','取引方法','取引番号'];
  const loc=fields.map(f=>names.indexOf(f));
  if(loc.some(i=>i<0)||fields.some(f=>names.filter(n=>n===f).length!==1))throw Error('PayPayの取引履歴CSVの列が見つかりません。');
  if(!table.length||table.length>1000)throw Error('明細がありません。または1回の上限（1,000件）を超えています。');
  const seen=new Set();
  return table.map((r,i)=>{
    if(r.length!==head.length)throw Error('明細 '+(i+1)+' 件目の列数が合いません。元のCSVを選び直してください。');
    const [timestamp,outRaw,inRaw,labelRaw,shopRaw,methodRaw,idRaw]=loc.map(j=>r[j]);
    const date=csvDate(timestamp), tm=csvNorm(timestamp).match(/[ T](\d{1,2}):(\d{2})(?::\d{2})?$/);
    const importTime=tm&&+tm[1]<24&&+tm[2]<60?tm[1].padStart(2,'0')+':'+tm[2]:'';
    const out=csvYen(outRaw), incoming=csvYen(inRaw);
    const label=csvNorm(labelRaw), method=csvNorm(methodRaw).slice(0,120)||'取引方法なし', id=csvNorm(idRaw);
    const debit=/^(?:支払い|請求書払い)$/.test(label), refund=label==='返金';
    if(!date||out===null||incoming===null)throw Error('明細 '+(i+1)+' 件目の日付または金額を読めません。');
    const card=/クレジット|カード/.test(method)&&!/ギフトカード/.test(method);
    const valid=debit?out>0&&!incoming:refund?incoming>0&&!out:false;
    // Some card entries use alphanumeric IDs; a payment and its refund can
    // share the same transaction number. Distinguish them and partial refunds.
    const eligible=(debit||refund)&&valid&&/^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/.test(id)&&method!=='取引方法なし';
    const sourceKey=refund?[id,'refund',csvNorm(timestamp).replaceAll('/','-'),incoming].join(':'):[id,'payment'].join(':');
    const repeat=eligible&&seen.has(sourceKey);
    if(eligible)seen.add(sourceKey);
    const reason=!debit&&!refund?'家計の支出・返金ではないため除外':!eligible?'入出金・取引番号・取引方法の形式を確認できないため除外':repeat?'同じ取引がCSV内にあるため除外':'';
    const shop=String(shopRaw||'').trim().replace(/\s+/g,' ').slice(0,160);
    return {date,importTime,out,incoming,label,shop:shop&&shop!=='-'?shop:label,method,sourceKey,card,eligible:eligible&&!repeat,reason,amount:refund?-incoming:out,index:i};
  });
}
async function csvLoadFile(file){
  if(!file||file.size>4*1024*1024||!file.name.toLowerCase().endsWith('.csv'))throw Error('4MB以下のCSVファイルを選んでください。');
  const bytes=await file.arrayBuffer();
  let rows,error;
  for(const enc of ['utf-8','shift_jis']){
    let input;
    try{input=new TextDecoder(enc,{fatal:true}).decode(bytes);}catch{continue;}
    try{rows=parsePayPayCSV(input);break;}catch(e){if(!error)error=e;}
  }
  if(!rows)throw error||Error('CSVはUTF-8かShift_JISで出力してください。');
  if(!globalThis.crypto?.subtle)throw Error('安全に重複確認するため、HTTPSの家計簿URLで開いてください。');
  const encode=new TextEncoder();
  await Promise.all(rows.filter(r=>r.eligible).map(async r=>{
    const buf=await crypto.subtle.digest('SHA-256',encode.encode('paypay:'+r.sourceKey));
    r.csvKey='paypay:'+Array.from(new Uint8Array(buf),n=>n.toString(16).padStart(2,'0')).join('');
  }));
  return rows;
}
const el=id=>document.getElementById(id);
const nk=s=>String(s||'').normalize('NFKC').replace(/\s/g,'').toLowerCase();
const validDate=s=>{if(!/^20\d{2}-\d\d-\d\d$/.test(s))return false;const d=new Date(s+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s};
const validMonth=s=>/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const localDate=()=>dateKeyFromTimestamp(Date.now());
const main=document.querySelector('main');
if(!main)return;
main.insertAdjacentHTML('beforeend',`<style>
#wi p{margin:8px 0}#wi label{display:block;margin:8px 0;font-size:14px}
#wi input:not([type=checkbox]),#wi select{display:block;width:100%;box-sizing:border-box;padding:8px;font-size:16px;border:1px solid var(--line,#999);border-radius:7px;background:var(--paper,#fff);color:var(--ink,#111)}
#wi [aria-invalid=true]{outline:2px solid #b85b09;outline-offset:0}#wi [hidden]{display:none!important}
#wi .wi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:5px 12px}
#wi .wi-row{border:1px solid var(--line,#aaa);border-radius:8px;padding:8px;margin:8px 0}
#wi .wi-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
#wi .wi-pair>div{min-width:0;overflow-wrap:anywhere;padding:7px;border-radius:6px;background:#f6f8f7}
#wi .wi-pair input{min-width:0}
#wi .wi-match{border-inline-start:4px solid #bc7929} #wi .wi-new{border-inline-start:4px solid #368256}
#wi .wi-amount{font-size:1.08rem;font-weight:800} #wi .wi-step{color:#395448;font-weight:700}
#wi button{margin:4px 4px 4px 0}#wi-original{max-width:100%;max-height:65vh}#wi-status[role=alert]{color:#a54506}
</style>
<section id="wi" class="hidden" aria-labelledby="wi-title"><div class="panel">
<h2 id="wi-title">明細取り込み</h2>
<p class="wi-step">1. 支払方法と月度を選ぶ</p>
<div class="wi-grid"><label>支払方法（必須）<select id="wi-scope-method"></select></label><label>支払い月度（必須）<input id="wi-scope-month" type="month"></label></div>
<button id="wi-scope-add" type="button">＋ 支払方法を追加</button>
<p>支払い月度は家計簿でその支払いを記録する計上月です。</p>
<p>画像、カードのPDF、PayPayのCSVを端末内で読み取ります。</p>
<label>形式<select id="wi-kind"><option value="img">カード画像（JPEG・PNG）</option><option value="pdf">カードPDF（三菱UFJニコス・楽天カード）</option><option value="csv">PayPayのCSV</option></select></label>
<label id="wi-img-wrap">画像の種類<select id="wi-img-kind"><option value="auto">自動で判別</option><option value="rakuten">楽天カード</option><option value="paypay">PayPayカード</option><option value="mercari">メルカリ</option></select></label>
<label>明細ファイル（必須）<input id="wi-file" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png"></label>
<p id="wi-status" role="status"></p><p id="wi-outcome" role="status"></p><button id="wi-history" type="button" hidden>登録した月の履歴を見る</button><div id="wi-preview"></div>
<button id="wi-close" type="button">選んだファイルをクリア</button></div></section>`);
const file=el('wi-file'),kind=el('wi-kind'),imgType=el('wi-img-kind'),out=el('wi-preview'),status=el('wi-status');
const scopeMethod=el('wi-scope-method'),scopeMonth=el('wi-scope-month');
let job,url='',loaded=null,draftMethod='';
const methodNames=()=>[...new Set((db.paymentMethods||[]).map(m=>m.name).filter(Boolean))];
function scopeOptions(){
 const before=scopeMethod.value;
 scopeMethod.replaceChildren(new Option('支払方法を選択',''),...[...methodNames(),...(draftMethod?[draftMethod]:[])].map(n=>new Option(n,n)));
 if([...scopeMethod.options].some(o=>o.value===before))scopeMethod.value=before;
}
scopeMonth.value=current;scopeOptions();
el('wi-open').onclick=()=>{scopeOptions();if(!loaded&&!job)scopeMonth.value=current;allowFile();show('wi')};
function allowFile(){
 const ok=!!scopeMethod.value&&validMonth(scopeMonth.value);
 scopeMethod.setAttribute('aria-invalid',String(!scopeMethod.value));
 scopeMonth.setAttribute('aria-invalid',String(!validMonth(scopeMonth.value)));
 file.disabled=!ok;
}
allowFile();
function cleanup(){job?.abort();job=null;loaded=null;if(url){URL.revokeObjectURL(url);url=''}out.replaceChildren()}
function notice(msg,error=false){status.setAttribute('role',error?'alert':'status');status.textContent=msg}
el('wi-history').onclick=()=>show('history');
function rematch(){
 allowFile();
 if(loaded){
  if(file.disabled){out.replaceChildren();return;}
  preview(loaded.info,loaded.k);
 }
}
scopeMethod.onchange=scopeMonth.onchange=rematch;
el('wi-scope-add').onclick=()=>{
 const entered=prompt('新しい支払方法名')?.trim();
 if(!entered||entered.length>64)return;
 const existing=methodNames().find(m=>nk(m)===nk(entered));
 if(!existing)draftMethod=entered;
 scopeOptions();scopeMethod.value=existing||entered;rematch();
};
el('wi-close').onclick=()=>{cleanup();file.value='';notice('');};
kind.onchange=()=>{cleanup();notice('');file.value='';el('wi-img-wrap').hidden=kind.value!=='img';file.accept={img:'.jpg,.jpeg,.png,image/jpeg,image/png',pdf:'.pdf,application/pdf',csv:'.csv,text/csv'}[kind.value]};
imgType.onchange=()=>{if(file.files.length)void file.onchange()};
file.onchange=async()=>{
 cleanup();const f=file.files[0];if(!f||file.disabled)return;
 const controller=job=new AbortController(),signal=controller.signal,k=kind.value;
 try{
  notice('ファイルを取得しています…');
  const [limit,ext,desc]={img:[15,/\.(png|jpe?g)$/i,'JPEGまたはPNG'],pdf:[12,/\.pdf$/i,'PDF'],csv:[4,/\.csv$/i,'CSV']}[k];
  const local=await readImportCopy(f,signal,limit,ext,desc);
  notice('明細を読み取っています…');
  const info=await importStep(async()=>{
   if(k==='img'){
    const lib=await import(new URL('statement-image.mjs?v=lite1',base));
    const v=await lib.readStatementImage(local,msg=>{if(!signal.aborted)notice(msg)},signal,imgType.value);
    return {...v,lib,rows:v.rows.map(r=>({...r,key:r.imageKey,source:v.format==='rakuten'?'楽天カード':v.format==='paypay'?'PayPayカード':'メルカード'}))};
   }
   if(k==='pdf'){
    const lib=await import(new URL('mufg-pdf.mjs?v=lite1',base)), v=await lib.readMufg(local);
    const source=v.issuer==='rakuten'?'楽天カード':'MUFGカード';
    return {due:v.due,omitted:v.excluded?.length||0,rows:v.rows.map(r=>({...r,key:r.importKey,source}))};
   }
   const rows=await csvLoadFile(local);
   return {omitted:rows.filter(r=>!r.eligible).length,rows:rows.filter(r=>r.eligible).map(r=>({...r,key:r.csvKey,source:r.method,time:r.importTime}))};
  },signal,k==='img'?120000:45000,'明細の読み取りが時間内に終わりませんでした。選び直してください。');
  if(signal.aborted)return;
  el('wi-outcome').textContent='';el('wi-history').hidden=true;
  if(k==='img')url=URL.createObjectURL(local);
  if(!info.rows?.length)throw Error('登録対象の明細がありません。');
  notice('');loaded={info,k};if(!file.disabled)preview(info,k);
 }catch(e){
  if(signal.aborted)return;
  notice(e?.message||'明細を読み取れませんでした。',true);file.value='';controller.abort();
 }
};
function preview(info,k){
 const method=scopeMethod.value,month=scopeMonth.value;
 const historyRows=Object.entries(db.months).flatMap(([m,x])=>(x.transactions||[]).filter(t=>t.type==='expense').map(t=>({m,t})));
 const sameScope=historyRows.filter(x=>nk(x.t.method)===nk(method));
 const existing=sameScope.filter(x=>x.m===month).sort((a,b)=>(b.t.date||'').localeCompare(a.t.date||''));
 const byKey=new Map(historyRows.filter(x=>x.t.importKey).map(x=>[x.t.importKey,x]));
 const merc=k==='img'&&info.format==='mercari';
 const groups=k==='csv'?[...new Set(info.rows.map(r=>r.source))]:[];
 const h=(s)=>esc(s??'');
 const amt=v=>{const s=String(v??'').normalize('NFKC').replace(/[¥,\s]/g,'').replace(/^−/,'-');return /^-?\d+$/.test(s)&&Number.isSafeInteger(+s)&&+s!==0?+s:null};
 const draft=info._draft||(info._draft=info.rows.map(src=>({src,date:src.date||'',amount:src.amount??'',shop:src.shop||'',choice:null,matchSig:''})));
 const categories=[...new Set((db.categoryGroups||[]).filter(g=>g.name!=='収入').flatMap(g=>g.categories||[]))];
 const opt=(v,l=v)=>'<option value="'+h(v)+'">'+h(l)+'</option>';
 const flag=(node,valid)=>node.setAttribute('aria-invalid',String(!valid));
 out.innerHTML=`<p class="wi-step">2. 利用日と金額を照合する</p>
 <p><b>${h(method)} ／ ${h(month)} 月度</b>：登録済み ${existing.length}件${info.omitted?' ／ 読取対象外 '+info.omitted+'件':''}</p>
 ${url?'<details><summary>元の画像を見る</summary><img id="wi-original" alt="選んだ画像"></details>':''}
 ${merc?'<label>スクリーンショットの撮影日（必須）<input id="wi-ref" type="date"></label>':''}
 ${groups.length>1?'<label>CSV内の取引方法（今回の支払方法に対応するもの）<select id="wi-group">'+opt('','CSVの取引方法を選択')+groups.map(v=>opt(v)).join('')+'</select></label>':''}
 <p>左が登録済み、右が今回の明細です。同じ利用日・金額の候補は初期設定で登録対象から外します。金額だけが同じ場合も横に表示します。候補は既存データを書き換えません。</p>
 <div class="wi-pair"><div><b>登録済み</b></div><div><b>今回の取込明細</b></div></div>
 <div id="wi-pairs"></div><details id="wi-unmatched" hidden><summary>今回の画像・ファイルに対応がない登録済み明細</summary><div></div></details>
 <p id="wi-review" role="status"></p><button type="button" id="wi-proceed">新規登録の費目入力へ</button><div id="wi-new-panel" hidden></div>`;
 if(url)el('wi-original').src=url;
 const ref=el('wi-ref'),csv=el('wi-group'),panel=el('wi-new-panel'),pairs=el('wi-pairs'),go=el('wi-proceed');
 if(ref){ref.value=info._ref||'';flag(ref,validDate(ref.value));}
 if(csv){csv.value=info._csv?.[method]||'';flag(csv,!!csv.value);}
 const card=x=>x?`<div><div>${h(x.t.date||'利用日なし')}${x.t.importTime?' '+h(x.t.importTime):''}</div><div class="wi-amount">${yen(x.t.amount)}</div><div>${h(x.t.memo||'')}</div><small>${h(x.t.category||'')}${x.m!==month?' ／ 別の月度 '+h(x.m):''}</small></div>`:'<div class="muted">一致する登録済み明細なし</div>';
 const key=(d,a)=>d+'|'+a;
 const possibleMap=new Map();
 for(const x of sameScope){const id=key(x.t.date,Number(x.t.amount));if(!possibleMap.has(id))possibleMap.set(id,[]);possibleMap.get(id).push(x);}
 const shopKey=s=>nk(s).replace(/[・‐ー－―._*]/g,'');
 function renderPairs(){
  panel.hidden=true;panel.replaceChildren();pairs.replaceChildren();
  const consumed=new Set(),shown=new Set(),subset=csv?(csv.value?draft.filter(r=>r.src.source===csv.value):[]):draft;
  const exacts=new Map(subset.map(r=>[r,r.src.key&&byKey.get(r.src.key)]));
  const reserved=new Set([...exacts.values()].filter(Boolean));
  const order=[...subset].sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  for(const r of order){
   const importedTime=r.date===r.src.date?r.src.time||'':'';
   const exact=exacts.get(r);
   const candidates=(possibleMap.get(key(r.date,amt(r.amount)))||[]).filter(x=>!x.t.importTime||!importedTime||x.t.importTime===importedTime);
   const score=x=>(x.m===month?8:0)+(importedTime&&x.t.importTime===importedTime?4:0)+(shopKey(r.shop)&&shopKey(r.shop)===shopKey(x.t.memo)?2:0);
   const ranking=[...candidates].sort((a,b)=>score(b)-score(a));
   const match=exact||ranking.find(x=>!reserved.has(x)&&!consumed.has(x))||ranking[0];
   if(match)consumed.add(match);
   const amountOnly=!match&&amt(r.amount)!==null?existing.filter(x=>Number(x.t.amount)===amt(r.amount)&&!shown.has(x)).sort((a,b)=>score(b)-score(a))[0]:null;
   if(match||amountOnly)shown.add(match||amountOnly);
   const signature=[method,month,r.date,r.amount,match?.t.id||''].join('|');
   if(r.matchSig!==signature){r.choice=null;r.matchSig=signature;}
   const valid=validDate(r.date)&&amt(r.amount)!==null&&!!r.shop.trim();
   r.add=!exact&&(r.choice===null?!match&&valid:r.choice);
   const div=document.createElement('div');div.className='wi-row '+(match?'wi-match':'wi-new');
   div.innerHTML=`<div class="wi-pair">${card(match||amountOnly)}<div><div>${h(r.date||r.src.rawDate||'利用日を確認')}${importedTime?' '+h(importedTime):''}</div><div class="wi-amount">${amt(r.amount)===null?'金額を確認':yen(amt(r.amount))}</div><div>${h(r.shop||'店名を確認')}</div><small data-wi-state>${exact?'登録済み（再登録不可）':match?'重複候補':amountOnly?'金額のみ一致（利用日・時刻を確認）':valid?'新規候補':'読取内容を確認'}</small></div></div>
    <label><input type="checkbox" data-wi-add ${r.add?'checked':''} ${exact?'disabled':''}> ${match&&!exact?'別の取引として新規登録':'新規登録の対象にする'}</label>
    ${exact?'':'<details><summary>利用日・金額・店名を訂正</summary><div class="wi-grid"><label>利用日<input type="date" data-wi-date></label><label>金額<input inputmode="decimal" data-wi-amount></label><label>店名<input maxlength="160" data-wi-shop></label></div></details>'}`;
   pairs.append(div);
   const check=div.querySelector('[data-wi-add]');
   check.onchange=()=>{r.choice=r.add=check.checked;panel.hidden=true;update()};
   for(const name of ['date','amount','shop']){
    const input=div.querySelector('[data-wi-'+name+']');if(!input)continue;input.value=r[name];
    input.onchange=()=>{r[name]=input.value;if(name==='date')r.manualDate=true;renderPairs()};
   }
  }
  const unmatched=existing.filter(x=>!shown.has(x));
  const extra=el('wi-unmatched');extra.hidden=!unmatched.length;extra.querySelector('summary').textContent='対応候補のない登録済み明細（'+unmatched.length+'件）';extra.lastElementChild.innerHTML=unmatched.map(x=>'<div class="wi-row">'+card(x)+'</div>').join('');
  const selected=()=>subset.filter(r=>r.add);
  function update(){
   const list=selected(),bad=list.some(r=>!validDate(r.date)||amt(r.amount)===null||!r.shop.trim());
   go.disabled=!list.length||bad||(ref&&!validDate(ref.value));
   el('wi-review').textContent='取込 '+subset.length+'件 ／ 新規 '+list.length+'件 ／ 見送り '+(subset.length-list.length)+'件'+(bad?' ／ 訂正欄で利用日・金額・店名を確認してください。':'');
  }
  update();
  go.onclick=()=>newDetails(selected());
 }
 if(csv)csv.onchange=()=>{info._csv={...info._csv,[method]:csv.value};flag(csv,!!csv.value);renderPairs()};
 if(ref)ref.oninput=()=>{info._ref=ref.value;flag(ref,validDate(ref.value));for(const r of draft)if(!r.manualDate)r.date=info.lib.transactionDate(r.src.rawDate,ref.value);renderPairs()};
 function newDetails(rows){
  const names=info._cats||(info._cats=categories.slice()), options=()=>opt('','費目を選択')+names.map(x=>opt(x)).join('');
  const byRow=[];
  panel.innerHTML=`<p class="wi-step" tabindex="-1" id="wi-new-title">3. 新規分だけ費目を入力する</p>
    <label>費目を一括設定<select id="wi-category">${options()}</select></label><button type="button" id="wi-newcat">＋ 費目を追加</button>
    <div id="wi-new-rows"></div><p id="wi-total" role="status"></p>
    <label><input type="checkbox" id="wi-confirm"> 新規登録する明細を確認しました</label>
    <button type="button" id="wi-commit">確認済みとして登録</button><button type="button" id="wi-back">照合に戻る</button>`;
  panel.hidden=false;
  const save=el('wi-commit'),confirm=el('wi-confirm');
  for(const r of rows){
   const div=document.createElement('div');div.className='wi-row';div.innerHTML=`<p><b>${h(r.shop)}</b>　${h(r.date)}　${yen(amt(r.amount))}</p><div class="wi-grid">
    <label>費目（必須）<select data-cat>${options()}</select></label><label>計上月（必須）<input type="month" data-month></label><label>引落日（任意）<input type="date" data-due></label></div>`;
   el('wi-new-rows').append(div);
   const cat=div.querySelector('[data-cat]'),bk=div.querySelector('[data-month]'),due=div.querySelector('[data-due]');
   cat.value=r.cat||'';bk.value=r.bookScope===month?r.book:month;due.value=r.due??info.due??'';
   byRow.push({r,cat,bk,due});
   div.oninput=()=>{r.cat=cat.value;r.bookScope=month;r.book=bk.value;r.due=due.value;refresh(true)};
  }
  function refresh(clear=false){
   if(clear)confirm.checked=false;
   let bad=false;
   for(const {r,cat,bk,due} of byRow){
    const checks=[[cat,!!cat.value],[bk,validMonth(bk.value)],[due,!due.value||validDate(due.value)&&due.value>=r.date]];
    for(const [el,ok] of checks){flag(el,ok);bad||=!ok;}
   }
   save.disabled=bad||!confirm.checked;
   el('wi-total').textContent=rows.length+'件 ／ '+yen(rows.reduce((n,r)=>n+amt(r.amount),0))+(bad?' ／ 枠の色が付いた項目を確認してください。':'');
  }
  el('wi-category').onchange=e=>{if(e.target.value)for(const x of byRow)x.r.cat=x.cat.value=e.target.value;refresh(true)};
  el('wi-newcat').onclick=()=>{
   const name=prompt('新しい費目名')?.trim();
   if(!name||name.length>64||names.some(n=>nk(n)===nk(name)))return;
   names.push(name);el('wi-category').add(new Option(name,name));
   for(const {r,cat} of byRow){cat.add(new Option(name,name));if(!cat.value)r.cat=cat.value=name}
   refresh(true);
  };
  el('wi-back').onclick=()=>{panel.hidden=true;go.focus()};
  confirm.onchange=()=>refresh();
  save.onclick=()=>{
   refresh();if(save.disabled)return;
   const next=JSON.parse(JSON.stringify(db)),anchor=next.months[month]||next.months[current]||{},now=Date.now();
   const keys=new Set(Object.values(next.months).flatMap(m=>(m.transactions||[]).map(t=>t.importKey)).filter(Boolean));
   const added=new Set();let count=0;
   for(const {r,cat,bk,due} of byRow){
    if(r.src.key&&keys.has(r.src.key))continue;
    if(r.src.key)keys.add(r.src.key);
    const m=bk.value,category=cat.value;
    if(!next.months[m])next.months[m]={month:m,transactions:[],budgets:JSON.parse(JSON.stringify(anchor.budgets||[])),accounts:JSON.parse(JSON.stringify(anchor.accounts||[])),transfers:[]};
    if(!next.paymentMethods.some(x=>x.name===method))next.paymentMethods.push({name:method,withdrawalDay:null,withdrawalAccount:''});
    if(!next.categoryGroups.some(g=>g.categories.includes(category))){let g=next.categoryGroups.find(g=>g.name==='その他');if(!g)next.categoryGroups.push(g={name:'その他',categories:[]});g.categories.push(category);}
    next.months[m].transactions.push({id:'manual-import-'+now+'-'+Math.random().toString(36).slice(2),type:'expense',date:r.date,category,amount:amt(r.amount),method,memo:r.shop.trim(),paymentDay:null,paid:false,confirmed:true,carryForward:false,paidAt:null,createdAt:now,updatedAt:now,...(r.src.key?{importKey:r.src.key}:{}),...(r.src.time&&r.src.date===r.date?{importTime:r.src.time}:{}),...(due.value?{importDue:due.value}:{})});
    added.add(m);count++;
   }
   if(!count){notice('選択した明細はすでに登録されています。',true);return;}
   try{localStorage.setItem(KEY,JSON.stringify(next));}catch(e){notice('保存できませんでした。既存データは変更していません。',true);return;}
   db=next;current=[...added].sort().at(-1);if(el('filter'))el('filter').value='';historyKind='all';clearHistoryFilters();cleanup();file.value='';notice('');
   el('wi-history').hidden=false;el('wi-outcome').textContent=count+'件を確認済みで登録しました。計上月：'+[...added].sort().join('、');window.scrollTo(0,0);
  };
  refresh();el('wi-new-title').focus();
 }
 renderPairs();
}
})();
