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
const book=s=>s.slice(8)>='15'?s.slice(0,7):extraMonth(s.slice(0,7),-1);
const localDate=()=>dateKeyFromTimestamp(Date.now());
const main=document.querySelector('main');
if(!main)return;
main.insertAdjacentHTML('beforeend',`<style>
#wi p{margin:8px 0}#wi label{display:block;margin:8px 0;font-size:14px}
#wi input:not([type=checkbox]),#wi select{display:block;width:100%;box-sizing:border-box;padding:8px;font-size:16px;border:1px solid var(--line,#999);border-radius:7px;background:var(--paper,#fff);color:var(--ink,#111)}
#wi [aria-invalid=true]{outline:2px solid #b85b09;outline-offset:0}#wi [hidden]{display:none!important}
#wi .wi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:5px 12px}
#wi .wi-row{border:1px solid var(--line,#aaa);border-radius:8px;padding:8px;margin:8px 0}
#wi button{margin:4px 4px 4px 0}#wi-original{max-width:100%;max-height:65vh}#wi-status[role=alert]{color:#a54506}
</style>
<section id="wi" class="hidden" aria-labelledby="wi-title"><div class="panel">
<h2 id="wi-title">明細取り込み</h2>
<p>画像、カードのPDF、PayPayのCSVを端末内で読み取ります。登録前に内容を確認してください。</p>
<label>形式<select id="wi-kind"><option value="img">カード画像（JPEG・PNG）</option><option value="pdf">カードPDF（三菱UFJニコス・楽天カード）</option><option value="csv">PayPayのCSV</option></select></label>
<label id="wi-img-wrap">画像の種類<select id="wi-img-kind"><option value="auto">自動で判別</option><option value="rakuten">楽天カード</option><option value="paypay">PayPayカード</option><option value="mercari">メルカリ</option></select></label>
<label>明細ファイル（必須）<input id="wi-file" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png"></label>
<p id="wi-status" role="status"></p><p id="wi-outcome" role="status"></p><button id="wi-history" type="button" hidden>登録した月の履歴を見る</button><div id="wi-preview"></div>
<button id="wi-close" type="button">選んだファイルをクリア</button></div></section>`);
const file=el('wi-file'),kind=el('wi-kind'),imgType=el('wi-img-kind'),out=el('wi-preview'),status=el('wi-status');
let job,url='';
function cleanup(){job?.abort();job=null;if(url){URL.revokeObjectURL(url);url=''}out.replaceChildren()}
function notice(msg,error=false){status.setAttribute('role',error?'alert':'status');status.textContent=msg}
el('wi-history').onclick=()=>show('history');
el('wi-close').onclick=()=>{cleanup();file.value='';notice('');};
kind.onchange=()=>{cleanup();notice('');file.value='';el('wi-img-wrap').hidden=kind.value!=='img';file.accept={img:'.jpg,.jpeg,.png,image/jpeg,image/png',pdf:'.pdf,application/pdf',csv:'.csv,text/csv'}[kind.value]};
imgType.onchange=()=>{if(file.files.length)void file.onchange()};
file.onchange=async()=>{
 cleanup();const f=file.files[0];if(!f)return;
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
  notice('');preview(info,k);
 }catch(e){
  if(signal.aborted)return;
  notice(e?.message||'明細を読み取れませんでした。',true);file.value='';controller.abort();
 }
};
function preview(info,k){
 const cats=[...new Set((db.categoryGroups||[]).filter(g=>g.name!=='収入').flatMap(g=>g.categories||[]))];
 const methods=[...new Set((db.paymentMethods||[]).map(m=>m.name).filter(Boolean))];
 const rows=[], known=Object.values(db.months).flatMap(m=>m.transactions||[]);
 const opts=(a,msg)=>'<option value="">'+msg+'</option>'+a.map(v=>'<option value="'+esc(v)+'">'+esc(v)+'</option>').join('');
 const merc=k==='img'&&info.format==='mercari';
 out.innerHTML=`<p><b>候補 ${info.rows.length}件</b>${info.omitted?' ／ 対象外 '+info.omitted+'件':''}</p>
 ${url?'<details><summary>元の画像を見る</summary><img id="wi-original" alt="選んだ画像"></details>':''}
 ${merc?'<label>スクリーンショットの撮影日（必須）<input id="wi-ref" type="date"></label>':''}
 <p>計上月は利用日をもとに15日始まりで設定します。必要なら変更できます。登録した明細には「確認済み」を付けます。「支払い済み」は自動では付きません。</p>
 <div class="wi-grid"><label>支払方法を一括設定<select id="wi-method"></select></label><label>費目を一括設定<select id="wi-cat"></select></label></div>
 <button type="button" id="wi-newmethod">＋ 支払方法を追加</button><button type="button" id="wi-newcat">＋ 費目を追加</button>
 <p>登録済みの同じ明細は除外します。同じ支払方法・利用日・金額の候補は、別取引と確認した場合だけ選び直してください。</p>
 <div id="wi-rows"></div><p id="wi-summary" role="status"></p>
 <label><input id="wi-confirm" type="checkbox"> 店名・利用日・金額・計上月を確認しました（必須）</label>
 <button type="button" id="wi-commit">選択した明細を登録</button>`;
 if(url)el('wi-original').src=url;
 const ref=el('wi-ref'),confirm=el('wi-confirm'),save=el('wi-commit');
 const catOptions=()=>opts(cats,'費目を選択'),methodOptions=()=>opts(methods,'支払方法を選択');
 const parseAmount=value=>{const s=String(value).normalize('NFKC').replace(/[,，\s¥]/g,'').replace(/^−/,'-');return /^-?\d+$/.test(s)&&Number.isSafeInteger(+s)&&+s!==0?+s:null};
 const mark=(a,need,valid)=>a.setAttribute('aria-invalid',String(need&&!valid));
 const time=r=>r.date.value===r.src.date?r.src.time||'':'';
 function refresh(clear=false){
  if(clear)confirm.checked=false;
  let count=0,sum=0,excluded=0,bad=false;
  for(const r of rows){
   const d=r.date.value,a=parseAmount(r.amount.value),m=r.method.value;
   const exact=!!r.src.key&&known.some(t=>t.importKey===r.src.key);
   const possible=!exact&&!!m&&!!d&&a!==null&&known.some(t=>t.type==='expense'&&nk(t.method)===nk(m)&&t.date===d&&Number(t.amount)===a&&(!t.importTime||!time(r)||t.importTime===time(r)));
   const signature=possible?[m,d,a,time(r)].join('|'):'';
   r.pick.disabled=exact;if(exact||signature&&signature!==r.dup)r.pick.checked=false;r.dup=signature;
   const use=r.pick.checked&&!r.pick.disabled;
   r.flag.textContent=exact?'同じ明細を登録済み':possible?'重複候補（別取引なら選択可）':'';
   if(exact||possible&&!use)excluded++;
   const checks=[[r.date,validDate(d)],[r.amount,a!==null],[r.month,/^20\d{2}-(0[1-9]|1[0-2])$/.test(r.month.value)],[r.method,methods.includes(m)],[r.cat,cats.includes(r.cat.value)],[r.memo,!!r.memo.value.trim()],[r.due,!r.due.value||validDate(r.due.value)&&r.due.value>=d]];
   for(const [c,ok] of checks)mark(c,use,ok);
   if(use){count++;sum+=a||0;bad||=checks.some(([,ok])=>!ok);}
  }
  if(ref){mark(ref,true,validDate(ref.value));bad||=!validDate(ref.value);}
  el('wi-summary').textContent='選択 '+count+'件 ／ '+yen(sum)+(excluded?' ／ 重複・重複候補で除外 '+excluded+'件':'')+(bad?' ／ オレンジの欄を確認してください。':'');
  save.disabled=!count||bad||!confirm.checked;
 }
 el('wi-cat').innerHTML=catOptions();el('wi-method').innerHTML=methodOptions();
 function addOption(type){
  const array=type==='cat'?cats:methods;
  const name=prompt(type==='cat'?'新しい費目名':'新しい支払方法名')?.trim();
  if(!name||name.length>64||array.some(s=>nk(s)===nk(name)))return;
  array.push(name);
  const sources=type==='cat'?rows.map(r=>r.cat):rows.map(r=>r.method);
  const bulk=el(type==='cat'?'wi-cat':'wi-method');
  for(const select of [bulk,...sources])select.add(new Option(name,name));
  bulk.value=name;
  for(const select of sources)if(!select.value)select.value=name;
  refresh(true);
 }
 el('wi-newcat').onclick=()=>addOption('cat');el('wi-newmethod').onclick=()=>addOption('method');
 for(const [id,key] of [['wi-cat','cat'],['wi-method','method']])el(id).onchange=e=>{if(e.target.value)rows.forEach(r=>r[key].value=e.target.value);refresh(true)};
 for(const [i,src] of info.rows.entries()){
  const div=document.createElement('div');div.className='wi-row';
  div.innerHTML=`<label><input type="checkbox" data-pick> 明細 ${i+1} を登録</label><p class="muted" data-flag></p>
  <label>店名・メモ（必須）<input maxlength="160" data-memo></label>
  <div class="wi-grid"><label>利用日（必須）<input type="date" data-date></label><label>金額・円（必須）<input inputmode="decimal" data-amount></label><label>計上月（必須）<input type="month" data-month></label>
  <label>引落日（任意）<input type="date" data-due></label><label>支払方法（必須）<select data-method></select></label><label>費目（必須）<select data-cat></select></label></div><small data-raw></small>`;
  el('wi-rows').append(div);
  const r={src};for(const key of ['pick','flag','memo','date','amount','month','due','method','cat','raw'])r[key]=div.querySelector('[data-'+key+']');
  rows.push(r);r.memo.value=src.shop||'';r.amount.value=src.amount??'';r.date.value=src.date||'';r.month.value=r.date.value?book(r.date.value):'';r.due.value=info.due||'';
  r.method.innerHTML=methodOptions();r.cat.innerHTML=catOptions();
  const matches=methods.filter(s=>nk(s)===nk(src.source));
  if(matches.length===1)r.method.value=matches[0];
  r.pick.checked=!!src.shop&&!!(src.date||src.rawDate)&&src.amount!=null;
  r.raw.textContent=[src.source,src.rawDate,src.detail].filter(Boolean).join(' ／ ');
  div.addEventListener('input',e=>{
   if(e.target===r.month)r.manualMonth=true;
   if(e.target===r.date){r.manualDate=true;if(!r.manualMonth)r.month.value=validDate(r.date.value)?book(r.date.value):'';}
   refresh(true);
  });
 }
 if(ref)ref.oninput=()=>{
  for(const r of rows)if(!r.manualDate){
   r.date.value=info.lib.transactionDate(r.src.rawDate,ref.value);
   if(!r.manualMonth)r.month.value=r.date.value?book(r.date.value):'';
  }
  refresh(true);
 };
 confirm.onchange=()=>refresh();
 save.onclick=()=>{
  refresh();if(save.disabled)return;
  const chosen=rows.filter(r=>r.pick.checked&&!r.pick.disabled);
  const next=JSON.parse(JSON.stringify(db)),anchor=next.months[current]||{},now=Date.now();
  const added=new Set(),stagedKeys=new Set(known.map(t=>t.importKey).filter(Boolean));
  for(const r of chosen){
   if(r.src.key&&stagedKeys.has(r.src.key))continue;
   if(r.src.key)stagedKeys.add(r.src.key);
   const key=r.month.value,method=r.method.value,category=r.cat.value;
   if(!next.months[key])next.months[key]={month:key,transactions:[],budgets:JSON.parse(JSON.stringify(anchor.budgets||[])),accounts:JSON.parse(JSON.stringify(anchor.accounts||[])),transfers:[]};
   if(!next.paymentMethods.some(m=>m.name===method))next.paymentMethods.push({name:method,withdrawalDay:null,withdrawalAccount:''});
   if(!next.categoryGroups.some(g=>g.categories.includes(category))){
    let g=next.categoryGroups.find(g=>g.name==='その他');if(!g)next.categoryGroups.push(g={name:'その他',categories:[]});g.categories.push(category);
   }
   next.months[key].transactions.push({id:'manual-import-'+now+'-'+Math.random().toString(36).slice(2),type:'expense',date:r.date.value,category,amount:parseAmount(r.amount.value),method,memo:r.memo.value.trim(),paymentDay:null,paid:false,confirmed:true,carryForward:false,paidAt:null,createdAt:now,updatedAt:now,...(r.src.key?{importKey:r.src.key}:{}),...(time(r)?{importTime:time(r)}:{}),...(r.due.value?{importDue:r.due.value}:{})});
   added.add(key);
  }
  if(!added.size)return;
  try{localStorage.setItem(KEY,JSON.stringify(next));}catch(e){notice('保存できませんでした。既存データは変更していません。',true);return;}
  db=next;current=[...added].sort().at(-1);if(el('filter'))el('filter').value='';historyKind='all';clearHistoryFilters();render();cleanup();file.value='';notice('');
  el('wi-history').hidden=false;window.scrollTo(0,0);
  el('wi-outcome').textContent=chosen.length+'件を確認済みで登録しました。計上月：'+[...added].sort().join('、');
 };
 refresh();
}
})();
