// Aqari AI — عقاري: Arabic-first real-estate platform (listings, CRM pipeline, viewings, market intel).
// Node, zero dependencies. Runs locally via server.js and on Vercel as a serverless function.
// Market intelligence is computed ONLY from listings inside this system; estimates need 5+
// comparables and are labelled estimates, never guaranteed. State is in-memory + data.json
// locally; for production persistence connect Vercel Blob / a database.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const DATA_FILE=process.env.AQARI_DATA||path.join(__dirname,'..','data.json');
const TYPES=['شقة','فيلا','دوبلكس','استوديو','محل','مكتب','أرض'];
const STATUSES=['available','reserved','sold','rented'];
const STAGES=['lead','contacted','viewing','negotiation','won','lost'];
const ROLES=['agency','broker','user'];
let S={users:[],listings:[],deals:[],viewings:[],sessions:{},seq:1};
try{if(fs.existsSync(DATA_FILE))S=Object.assign(S,JSON.parse(fs.readFileSync(DATA_FILE,'utf8')))}catch(e){}
const save=()=>{try{fs.writeFileSync(DATA_FILE,JSON.stringify(S))}catch(e){}};
const id=()=>'id'+(S.seq++);
const hash=p=>{const s=crypto.randomBytes(8).toString('hex');return s+':'+crypto.scryptSync(p,s,32).toString('hex')};
const verify=(p,h)=>{const[s,x]=h.split(':');return crypto.timingSafeEqual(Buffer.from(x,'hex'),crypto.scryptSync(p,s,32))};
const num=v=>{const n=Number(String(v??'').replace(/[,٬\s]/g,'').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d)));return isNaN(n)?0:n};

// ---------- Search + filters ----------
function filterListings(listings,f={}){
  return listings.filter(l=>{
    if(f.city&&!String(l.city).includes(f.city))return false;
    if(f.type&&l.type!==f.type)return false;
    if(f.status&&l.status!==f.status)return false;
    if(f.minPrice&&l.price<num(f.minPrice))return false;
    if(f.maxPrice&&l.price>num(f.maxPrice))return false;
    if(f.minRooms&&l.rooms<num(f.minRooms))return false;
    if(f.minSize&&l.size<num(f.minSize))return false;
    if(f.q){const hay=(l.title+' '+l.city+' '+l.area+' '+l.type+' '+l.description).toLowerCase();
      if(!hay.includes(String(f.q).toLowerCase()))return false}
    return true});
}
const CITIES=['العاصمة الإدارية','مدينة نصر','مصر الجديدة','الشيخ زايد','6 أكتوبر','التجمع الخامس','التجمع','المعادي','الإسكندرية','اسكندرية','القاهرة','الجيزة','حلوان','المنصورة','طنطا','أسيوط','الغردقة','شرم الشيخ','زايد','أكتوبر'];
const TYPE_WORDS={'شقة':'شقة','شقق':'شقة','فيلا':'فيلا','فلل':'فيلا','دوبلكس':'دوبلكس','استوديو':'استوديو','محل':'محل','مكتب':'مكتب','أرض':'أرض','ارض':'أرض'};
const ROOM_WORDS={'غرفة واحدة':1,'غرفتين':2,'غرفتان':2,'ثلاث غرف':3,'أربع غرف':4,'اربع غرف':4,'خمس غرف':5};
function parseSmartSearch(text){
  const q=String(text||'').replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d));const f={};
  for(const[w,t]of Object.entries(TYPE_WORDS))if(q.includes(w)){f.type=t;break}
  for(const c of CITIES)if(q.includes(c)){f.city=c==='اسكندرية'?'الإسكندرية':c;break}
  let m=q.match(/(\d+)\s*(?:غرف|غرفة|اوض|أوض)/);if(m)f.minRooms=+m[1];
  else for(const[w,n]of Object.entries(ROOM_WORDS))if(q.includes(w)){f.minRooms=n;break}
  m=q.match(/(\d+)\s*(?:متر|م2|م²)/);if(m)f.minSize=+m[1];
  m=q.match(/(?:أقل من|اقل من|حتى|بحد أقصى|لحد)\s*([\d.]+)\s*(مليون|ألف|الف)?/);
  if(m)f.maxPrice=Math.round(parseFloat(m[1])*(m[2]==='مليون'?1e6:m[2]?1e3:1));
  m=q.match(/(?:أكثر من|اكثر من|ابتداء من|من)\s*([\d.]+)\s*(مليون|ألف|الف)/);
  if(m)f.minPrice=Math.round(parseFloat(m[1])*(m[2]==='مليون'?1e6:1e3));
  return f;
}
// ---------- Template-based description (honest: not an external AI model) ----------
function generateDescription(l){
  const parts=[`${l.type} للبيع في ${l.city}${l.area?' – '+l.area:''}.`];
  if(l.size)parts.push(`المساحة ${l.size} متر مربع.`);
  if(l.rooms)parts.push(`تتكون من ${l.rooms} غرف${l.bathrooms?' و'+l.bathrooms+' حمام':''}.`);
  if(l.price&&l.size)parts.push(`السعر ${Number(l.price).toLocaleString('ar-EG')} جنيه (نحو ${Math.round(l.price/l.size).toLocaleString('ar-EG')} جنيه للمتر).`);
  else if(l.price)parts.push(`السعر ${Number(l.price).toLocaleString('ar-EG')} جنيه.`);
  parts.push('للاستفسار وحجز معاينة تواصل معنا.');
  return{description:parts.join(' '),method:'وصف مولّد بقالب من بيانات الإعلان (ليس نموذج ذكاء اصطناعي خارجيًا)'};
}
// ---------- Market intelligence: ONLY from listings in this system ----------
const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length):0;
const median=a=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)]};
function marketStats(listings){
  const byCity={},byType={};
  for(const l of listings){(byCity[l.city]=byCity[l.city]||[]).push(l);(byType[l.type]=byType[l.type]||[]).push(l)}
  const agg=g=>Object.fromEntries(Object.entries(g).map(([k,v])=>[k,{count:v.length,avgPrice:avg(v.map(x=>x.price)),
    avgPricePerMeter:avg(v.filter(x=>x.size>0).map(x=>x.price/x.size))}]));
  return{source:'محسوب فقط من إعلانات داخل النظام',totalListings:listings.length,byCity:agg(byCity),byType:agg(byType)};
}
function estimatePrice(listings,{city,type,size,rooms}={}){
  const comps=listings.filter(l=>l.city===city&&l.type===type&&l.price>0&&(!rooms||Math.abs(l.rooms-num(rooms))<=1));
  if(comps.length<5)return{ok:false,comparables:comps.length,
    message:`لا يمكن التقدير بثقة: وجدنا ${comps.length} إعلان مشابه فقط في النظام، ونحتاج 5 على الأقل. لا نخترع أرقام سوق خارجية.`};
  const ppsm=comps.filter(l=>l.size>0).map(l=>l.price/l.size);
  if(num(size)>0&&ppsm.length>=5){const med=median(ppsm);
    return{ok:true,comparables:comps.length,estimate:Math.round(med*num(size)),
      range:[Math.round(Math.min(...ppsm)*num(size)),Math.round(Math.max(...ppsm)*num(size))],
      label:'تقدير استرشادي من إعلانات مشابهة داخل النظام — ليس سعرًا مضمونًا ولا تقييمًا رسميًا'}}
  return{ok:true,comparables:comps.length,estimate:median(comps.map(l=>l.price)),
    range:[Math.min(...comps.map(l=>l.price)),Math.max(...comps.map(l=>l.price))],
    label:'تقدير استرشادي (وسيط أسعار إعلانات مشابهة داخل النظام) — ليس سعرًا مضمونًا ولا تقييمًا رسميًا'};
}
function viewingConflict(viewings,{listingId,agentId,start,durationMin}){
  const s=new Date(start).getTime(),e=s+(num(durationMin)||60)*60000;
  return viewings.some(v=>{if(v.status==='cancelled')return false;
    if(v.listingId!==listingId&&v.agentId!==agentId)return false;
    const vs=new Date(v.start).getTime(),ve=vs+(v.durationMin||60)*60000;return s<ve&&vs<e});
}
function analytics(){
  const byStatus={},byStage={};for(const s of STATUSES)byStatus[s]=S.listings.filter(l=>l.status===s).length;
  for(const s of STAGES)byStage[s]=S.deals.filter(d=>d.stage===s).length;
  return{listings:S.listings.length,byStatus,avgPrice:avg(S.listings.map(l=>l.price)),
    deals:S.deals.length,byStage,viewings:S.viewings.filter(v=>v.status!=='cancelled').length,users:S.users.length};
}
const SAMPLE=[
 {title:'🧪 تجريبي: شقة في مدينة نصر',city:'مدينة نصر',area:'الحي الثامن',type:'شقة',price:3200000,rooms:3,bathrooms:2,size:145},
 {title:'🧪 تجريبي: شقة في المعادي',city:'المعادي',area:'سرايات المعادي',type:'شقة',price:4500000,rooms:3,bathrooms:2,size:160},
 {title:'🧪 تجريبي: فيلا في الشيخ زايد',city:'الشيخ زايد',area:'بيفرلي هيلز',type:'فيلا',price:18000000,rooms:5,bathrooms:4,size:420}];

// ---------- HTTP API ----------
function json(res,code,obj){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
const pubUser=u=>({id:u.id,name:u.name,email:u.email,role:u.role});
async function handler(req,res){
  const url=new URL(req.url,'http://x');const p=url.pathname;
  let body='';for await(const c of req)body+=c;let b={};try{b=body?JSON.parse(body):{}}catch(e){return json(res,400,{error:'JSON غير صالح'})}
  const token=(req.headers.authorization||'').replace('Bearer ','');const me=S.users.find(u=>u.id===S.sessions[token]);
  const need=()=>{if(!me){json(res,401,{error:'سجّل الدخول أولًا'});return false}return true};
  const canPublish=me&&(me.role==='superadmin'||me.role==='agency'||me.role==='broker');
  try{
  if(p==='/api/register'&&req.method==='POST'){
    if(!b.email||!b.password)return json(res,400,{error:'الإيميل وكلمة المرور مطلوبان'});
    if(S.users.some(u=>u.email===b.email))return json(res,409,{error:'الإيميل مسجل'});
    const role=S.users.length===0?'superadmin':(ROLES.includes(b.role)?b.role:'user');
    const u={id:id(),name:b.name||'مستخدم',email:b.email,pass:hash(b.password),role};S.users.push(u);
    const t=crypto.randomBytes(16).toString('hex');S.sessions[t]=u.id;save();return json(res,200,{token:t,user:pubUser(u)})}
  if(p==='/api/login'&&req.method==='POST'){const u=S.users.find(x=>x.email===b.email);
    if(!u||!verify(b.password||'',u.pass))return json(res,401,{error:'بيانات دخول غير صحيحة'});
    const t=crypto.randomBytes(16).toString('hex');S.sessions[t]=u.id;save();return json(res,200,{token:t,user:pubUser(u)})}
  if(!need())return;
  if(p==='/api/bootstrap')return json(res,200,{user:pubUser(me),types:TYPES,statuses:STATUSES,stages:STAGES,
    listings:S.listings,deals:S.deals.filter(d=>me.role==='superadmin'||d.ownerId===me.id),
    viewings:S.viewings.filter(v=>me.role==='superadmin'||v.agentId===me.id),
    market:marketStats(S.listings),analytics:analytics(),
    paymentsNote:'الدفع في وضع تجريبي فقط — لا توجد معالجة دفع حقيقية في هذه النسخة'});
  if(p==='/api/listings'&&req.method==='GET'){
    const f=Object.fromEntries(url.searchParams);return json(res,200,{listings:filterListings(S.listings,f)})}
  if(p==='/api/smart-search'&&req.method==='POST'){const f=parseSmartSearch(b.query);
    return json(res,200,{filters:f,listings:filterListings(S.listings,f)})}
  if(p==='/api/listings'&&req.method==='POST'){
    if(!canPublish)return json(res,403,{error:'النشر للوكالات والوسطاء فقط — حسابك مستخدم عادي'});
    if(!b.title||!b.city||!TYPES.includes(b.type)||!(num(b.price)>0))return json(res,400,{error:'العنوان والمدينة والنوع والسعر مطلوبة'});
    const l={id:id(),ownerId:me.id,title:b.title,city:b.city,area:b.area||'',type:b.type,price:num(b.price),
      rooms:num(b.rooms),bathrooms:num(b.bathrooms),size:num(b.size),description:b.description||'',
      status:STATUSES.includes(b.status)?b.status:'available',sample:!!b.sample,createdAt:new Date().toISOString()};
    S.listings.push(l);save();return json(res,200,{listing:l})}
  const listing=S.listings.find(l=>l.id===(b.id||b.listingId));
  const ownListing=()=>listing&&(me.role==='superadmin'||listing.ownerId===me.id);
  if(p==='/api/listings/update'&&req.method==='POST'){if(!ownListing())return json(res,403,{error:'غير مصرح: صاحب الإعلان فقط'});
    for(const k of['title','city','area','description'])if(b[k]!=null)listing[k]=b[k];
    if(TYPES.includes(b.type))listing.type=b.type;
    if(STATUSES.includes(b.status))listing.status=b.status;
    for(const k of['price','rooms','bathrooms','size'])if(b[k]!=null)listing[k]=num(b[k]);
    save();return json(res,200,{listing})}
  if(p==='/api/listings/delete'&&req.method==='POST'){if(!ownListing())return json(res,403,{error:'غير مصرح: صاحب الإعلان فقط'});
    S.listings=S.listings.filter(l=>l.id!==listing.id);save();return json(res,200,{ok:true})}
  if(p==='/api/describe'&&req.method==='POST')return json(res,200,generateDescription(b));
  if(p==='/api/sample'&&req.method==='POST'){if(!canPublish)return json(res,403,{error:'النشر للوكالات والوسطاء فقط'});
    const made=SAMPLE.map(s=>{const l={id:id(),ownerId:me.id,...s,description:'بيانات تجريبية موسومة وقابلة للحذف — ليست إعلانات حقيقية',
      status:'available',sample:true,createdAt:new Date().toISOString()};S.listings.push(l);return l});
    save();return json(res,200,{listings:made,note:'بيانات تجريبية موسومة — احذفها من زر حذف التجريبي'})}
  if(p==='/api/sample/delete'&&req.method==='POST'){
    S.listings=S.listings.filter(l=>!(l.sample&&(me.role==='superadmin'||l.ownerId===me.id)));save();return json(res,200,{ok:true})}
  if(p==='/api/deals'&&req.method==='POST'){
    if(!canPublish)return json(res,403,{error:'إدارة الصفقات للوكالات والوسطاء فقط'});
    if(!b.clientName)return json(res,400,{error:'اسم العميل مطلوب (يُدخله المستخدم)'});
    if(b.listingId&&!S.listings.some(l=>l.id===b.listingId))return json(res,404,{error:'الإعلان غير موجود'});
    const d={id:id(),ownerId:me.id,clientName:b.clientName,listingId:b.listingId||null,
      stage:STAGES.includes(b.stage)?b.stage:'lead',value:num(b.value),createdAt:new Date().toISOString()};
    S.deals.push(d);save();return json(res,200,{deal:d})}
  const deal=S.deals.find(d=>d.id===b.id);
  if(p==='/api/deals/move'&&req.method==='POST'){
    if(!deal||(me.role!=='superadmin'&&deal.ownerId!==me.id))return json(res,403,{error:'غير مصرح'});
    if(!STAGES.includes(b.stage))return json(res,400,{error:'مرحلة غير معروفة'});
    deal.stage=b.stage;save();return json(res,200,{deal})}
  if(p==='/api/viewings'&&req.method==='POST'){
    if(!canPublish)return json(res,403,{error:'حجز المعاينات للوكالات والوسطاء فقط'});
    if(!listing)return json(res,404,{error:'الإعلان غير موجود'});
    if(!b.clientName||!b.start||isNaN(new Date(b.start)))return json(res,400,{error:'اسم العميل وموعد صالح مطلوبان'});
    const v={listingId:listing.id,agentId:me.id,start:new Date(b.start).toISOString(),durationMin:num(b.durationMin)||60};
    if(viewingConflict(S.viewings,v))return json(res,409,{error:'تعارض مواعيد: توجد معاينة أخرى لنفس الإعلان أو الوكيل في هذا الوقت'});
    const viewing={id:id(),...v,clientName:b.clientName,status:'scheduled'};S.viewings.push(viewing);save();
    return json(res,200,{viewing})}
  if(p==='/api/viewings/cancel'&&req.method==='POST'){const v=S.viewings.find(x=>x.id===b.id);
    if(!v||(me.role!=='superadmin'&&v.agentId!==me.id))return json(res,403,{error:'غير مصرح'});
    v.status='cancelled';save();return json(res,200,{viewing:v})}
  if(p==='/api/market')return json(res,200,{market:marketStats(S.listings)});
  if(p==='/api/estimate'&&req.method==='POST')return json(res,200,estimatePrice(S.listings,b));
  if(p==='/api/analytics')return json(res,200,{analytics:analytics()});
  return json(res,404,{error:'غير موجود'});
  }catch(e){return json(res,500,{error:String(e.message||e)})}
}
module.exports=handler;
module.exports._test={parseSmartSearch,filterListings,generateDescription,marketStats,estimatePrice,viewingConflict,TYPES,STAGES,getState:()=>S};
