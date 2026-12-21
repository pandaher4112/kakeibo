// Extracts text only. The PDF bytes never leave this browser.
import {getDocument, GlobalWorkerOptions} from '../pdfjs/pdf.min.mjs';
GlobalWorkerOptions.workerSrc = new URL('../pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const cmaps = new URL('../pdfjs/cmaps/', import.meta.url).href;
const widthNormal = s => String(s).replace(/[！-～]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0)).replace(/　/g,' ').replace(/[−‐－]/g,'-');
const compact = s => widthNormal(s).replace(/\s+/g,'');
const join = a => a.slice().sort((a,b)=>a.x-b.x).map(a=>a.s).join(' ');
function date(y,m,d){
  const z=new Date(Date.UTC(y,m-1,d));
  return z.getUTCFullYear()===y && z.getUTCMonth()===m-1 && z.getUTCDate()===d ?
    [y,String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('-') : '';
}
function yen(s){
  const n=compact(s).replace(/円$/,'');
  if(!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)$/.test(n))return null;
  const v=Number(n.replace(/,/g,''));return Number.isSafeInteger(v)?v:null;
}
function band(items, y, left, right, dy=2.3){
  return items.filter(i=>Math.abs(i.y-y)<=dy && i.x>=left && i.x<right);
}
function groups(items, dy){
  const arr=[];
  for(const i of items.slice().sort((a,b)=>b.y-a.y||a.x-b.x)){
    let row=arr[arr.length-1];if(!row||row.y-i.y>dy){row={y:i.y,a:[]};arr.push(row);}
    row.a.push(i);
  }
  return arr;
}
export function extractMufgPages(pages){
  const first=pages[0]||[];
  if(!first.some(i=>/三菱UFJニコス/.test(compact(i.s)))) throw Error('三菱UFJニコスまたは楽天カードの対応する明細書を選んでください。画像だけのPDFや他社の形式には未対応です。');
  const dueLabel=first.find(i=>compact(i.s)==='お支払日');
  const wa=dueLabel&&compact(join(band(first,dueLabel.y,dueLabel.x+25,305,3))).match(/令和(元|\d+)年(\d+)月(\d+)日/);
  const due=wa&&date(wa[1]==='元'?2019:2018+Number(wa[1]),+wa[2],+wa[3]);
  if(!due) throw Error('お支払日を確認できなかったため、登録できません。');
  const feeLabel=first.find(i=>compact(i.s)==='当月ご請求額');
  const billed=feeLabel?yen(join(band(first,feeLabel.y,feeLabel.x+58,310))):null;
  const newLabel=first.find(i=>compact(i.s)==='新規ご利用額(円)');
  const newValues=newLabel?groups(first.filter(i=>i.y<newLabel.y-8&&i.y>newLabel.y-65&&i.x>=newLabel.x&&i.x<newLabel.x+63),2.3).map(g=>yen(join(g.a))).filter(v=>v!==null):[];
  const expected=newValues.length?newValues.reduce((a,b)=>a+b,0):null;
  const rows=[];
  for(const p of pages.slice(1)){
    const dateHeader=p.find(i=>compact(i.s)==='ご利用日');
    const amountHeader=p.find(i=>compact(i.s)==='ご利用金額(円)');
    if(!dateHeader||!amountHeader) continue;
    const left=dateHeader.x-8, shopLeft=dateHeader.x+32, shopRight=amountHeader.x-41;
    const amtLeft=amountHeader.x+3,amtRight=amountHeader.x+52;
    for(const g of groups(p.filter(i=>i.x>=left && i.x<shopLeft && i.y<dateHeader.y-8),1.5)){
      const token=compact(join(g.a)).replace(/\./g,'/');
      if(!/^\d{1,4}\//.test(token)) continue;
      const m=token.match(/^(\d{1,4})\/(\d{1,2})\/(\d{1,2})$/);
      const y=m?+m[1]:0, use=m&&date(y<100?2018+y:y,+m[2],+m[3]);
      const amt=yen(join(band(p,g.y,amtLeft,amtRight)));
      const shop=join(band(p,g.y,shopLeft,shopRight)).trim();
      if(!use||use<'2019-05-01'||use>due||!shop||amt===null) throw Error('読み取れない明細があるため登録を中止しました。別の形式のPDFには未対応です。');
      rows.push({date:use,shop,amount:amt});
    }
  }
  if(!rows.length)throw Error('利用明細を読み取れませんでした。文字を選択できる、対応形式のPDFをお試しください。');
  if(rows.length>1000)throw Error('明細が多すぎます（上限1,000件）。');
  const sum=rows.reduce((n,r)=>n+r.amount,0);
  if(expected===null||sum!==expected)throw Error('利用明細の合計とPDFの「新規ご利用額」を照合できませんでした。漏れや二重登録を防ぐため、このPDFは登録できません。');
  const index=new Map();
  for(const r of rows){
    const k=JSON.stringify([due,r.date,compact(r.shop),r.amount]);
    const seq=(index.get(k)||0)+1;index.set(k,seq);r.importKey='mufg:'+k+':'+seq;
  }
  return {rows,due,billed,sum};
}
const rakutenName=s=>compact(s)==='楽天カード株式会社';
function westernDate(s){
  const m=compact(s).match(/^(\d{4})[\/.\-年](\d{1,2})[\/.\-月](\d{1,2})日?(?:\([月火水木金土日](?:曜)?\))?$/);
  return m&&+m[1]>=2000&&+m[1]<=2199?date(+m[1],+m[2],+m[3]):'';
}
export function extractRakutenPages(pages){
  const first=pages[0]||[];
  if(!first.some(i=>rakutenName(i.s)))throw Error('楽天カードの対応する明細書を選んでください。');
  const dueLabel=first.find(i=>compact(i.s)==='お支払日');
  const dueCandidate=dueLabel&&first.filter(i=>i.y<dueLabel.y-3&&i.y>dueLabel.y-35&&i.x>=dueLabel.x-14&&i.x<dueLabel.x+62)
    .map(i=>westernDate(i.s)).filter(Boolean);
  const due=dueCandidate&&[...new Set(dueCandidate)].length===1?dueCandidate[0]:'';
  if(!due)throw Error('楽天カード明細書のお支払日を確認できません。');
  const billedLabel=first.find(i=>/^\d{4}年\d{1,2}月ご請求金額$/.test(compact(i.s)));
  const billedCandidates=billedLabel?first.filter(i=>i.y<billedLabel.y-2&&i.y>billedLabel.y-33&&i.x>=billedLabel.x-9&&i.x<billedLabel.x+100&&/円$/.test(compact(i.s)))
    .map(i=>yen(i.s)).filter(v=>v!==null):[];
  const billed=billedCandidates.length===1?billedCandidates[0]:null;
  const pending=pages.some(p=>p.some(i=>/お支払金額確定前|ご請求金額確定前/.test(compact(i.s))));
  const rows=[],excluded=[];
  const columnNames=['利用日','利用店名','利用者','支払方法','利用金額','手数料/利息','当月請求額','翌月繰越残高'];
  for(const p of pages){
    for(const header of p.filter(i=>compact(i.s)==='利用日')){
      const heads=columnNames.map(label=>p.find(i=>Math.abs(i.y-header.y)<=3&&compact(i.s)===label));
      if(heads.some(h=>!h))continue;
      const [,shop,user,pay,amount,fee,charge,next]=heads.map(h=>h.x);
      const total=p.find(i=>Math.abs(i.y-header.y)<=3&&compact(i.s)==='支払総額')?.x;
      if(!total||![shop,user,pay,amount,fee,total,charge,next].every((x,i,a)=>i===0||x>a[i-1]))continue;
      const stop=p.filter(i=>i.y<header.y-6&&i.x<120&&/^(?:※|リボのお支払予定|お支払予定表|ご請求金額の明細)/.test(compact(i.s))).reduce((y,i)=>Math.max(y,i.y),0);
      const left=header.x-22, dateRight=shop-9;
      const members=p.filter(i=>i.x>=left&&i.x<dateRight&&i.y<header.y-6&&i.y>stop+2);
      for(const g of groups(members,2)){
        const tok=join(g.a);
        if(!/^\d{4}[\/.\-年]/.test(compact(tok)))continue;
        const use=westernDate(tok);
        if(!use||use>due)throw Error('利用日を確認できない明細があるため、登録できません。');
        const cl=(a,b)=>join(band(p,g.y,a,b,2.4));
        const merchant=cl(shop-9,user-5).trim();
        const who=compact(cl(user-5,pay-5));
        const method=compact(cl(pay-5,amount-2));
        const cost=yen(cl(amount-2,fee-2));
        const surcharge=yen(cl(fee-2,total-2));
        const monthly=yen(cl(charge-4,next-3));
        if(!merchant||!who||!method||cost===null)throw Error('日付・店名・利用金額の列を照合できない明細があります。');
        const reason=!who.includes('*')?'新規利用の印がないため除外':!/^(?:1回払い|一括払い?|一括)$/.test(method)?'リボ・分割など、1回払い以外のため除外':cost<=0||surcharge!==0||monthly!==cost?'返金・調整・手数料などがあるため除外':'';
        if(reason)excluded.push({date:use,shop:merchant,reason});
        else rows.push({date:use,shop:merchant,amount:cost});
      }
    }
  }
  if(!rows.length)throw Error(excluded.length?'登録できる新規の1回払い明細がありません。リボ・分割・返金・繰越分は対象外です。':'楽天カードの利用明細の列を読み取れませんでした。対応する文字付きPDFを選んでください。');
  if(rows.length+excluded.length>1000)throw Error('明細が多すぎます（上限1,000件）。');
  const count=new Map();
  for(const r of rows){
    const k=JSON.stringify([due,r.date,compact(r.shop),r.amount]), seq=(count.get(k)||0)+1;
    count.set(k,seq);r.importKey='rakuten:'+k+':'+seq;
  }
  return {issuer:'rakuten',cardName:'楽天カード',rows,due,billed,pending,excluded,sum:rows.reduce((a,r)=>a+r.amount,0)};
}

export async function readMufg(file){
  if(!file||file.size>12*1024*1024||!file.name.toLowerCase().endsWith('.pdf')) throw Error('12MB以下のPDFファイルを選んでください。');
  const data=new Uint8Array(await file.arrayBuffer());
  if(new TextDecoder().decode(data.slice(0,5))!=='%PDF-')throw Error('PDFファイルとして読み取れません。');
  const job=getDocument({data,cMapUrl:cmaps,cMapPacked:true,useSystemFonts:false,isEvalSupported:false,enableXfa:false,stopAtErrors:true});
  job.onPassword=()=>{void job.destroy();};
  try{
    const doc=await job.promise;
    if(doc.numPages>30) throw Error('30ページ以下の明細書を選んでください。');
    const pages=[];
    for(let n=1;n<=doc.numPages;n++){
      const p=await doc.getPage(n);
      // Safari may provide getReader() without the ReadableStream async iterator
      // used by PDF.js getTextContent(). Read the text chunks directly instead.
      const reader=p.streamTextContent().getReader();
      const items=[];
      try{
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          for(const i of value.items){
            if(i.str?.trim()&&i.transform)items.push({s:i.str,x:i.transform[4],y:i.transform[5]});
          }
        }
        pages.push(items);
      }finally{
        reader.releaseLock();
        p.cleanup();
      }
    }
    return pages[0]?.some(i=>rakutenName(i.s)) ? extractRakutenPages(pages) : extractMufgPages(pages);
  }catch(e){
    if(job.destroyed||e.name==='PasswordException')throw Error('パスワード付きのPDFには対応していません。');
    if(e.name==='InvalidPDFException')throw Error('PDFを開けませんでした。');
    throw e;
  }finally{if(!job.destroyed)await job.destroy();}
}
