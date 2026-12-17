process.env.AQARI_DATA='/tmp/aqari-test-'+Date.now()+'.json';
const assert=require('assert');const app=require('./api/app');const T=app._test;let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('✓',m)};
// smart search parsing
let f=T.parseSmartSearch('شقة في مدينة نصر 3 غرف أقل من 4 مليون');
ok(f.type==='شقة'&&f.city==='مدينة نصر'&&f.minRooms===3&&f.maxPrice===4000000,'smart search: type/city/rooms/maxPrice');
f=T.parseSmartSearch('فيلا في الشيخ زايد خمس غرف 400 متر');
ok(f.type==='فيلا'&&f.city==='الشيخ زايد'&&f.minRooms===5&&f.minSize===400,'smart search: villa, word rooms, size');
f=T.parseSmartSearch('استوديو في المعادي حتى 900 ألف');
ok(f.type==='استوديو'&&f.maxPrice===900000,'smart search: thousand price');
// filters
const L=[{title:'A',city:'مدينة نصر',area:'',type:'شقة',price:3000000,rooms:3,size:140,description:'',status:'available'},
 {title:'B',city:'المعادي',area:'',type:'شقة',price:5000000,rooms:4,size:180,description:'',status:'available'},
 {title:'C',city:'مدينة نصر',area:'',type:'فيلا',price:15000000,rooms:5,size:400,description:'',status:'sold'}];
ok(T.filterListings(L,{city:'مدينة نصر',type:'شقة'}).length===1,'filters city+type');
ok(T.filterListings(L,{maxPrice:4000000,minRooms:3}).length===1,'filters price+rooms');
// description generator (template, honestly labelled)
const d=T.generateDescription({type:'شقة',city:'المعادي',area:'دجلة',size:150,rooms:3,bathrooms:2,price:4500000});
ok(d.description.includes('المعادي')&&/30,000|٣٠/.test(d.description)&&/قالب/.test(d.method),'description template + honest method (4500000/150=30000/m²)');
// market stats from system listings only
const ms=T.marketStats(L);
ok(ms.byCity['مدينة نصر'].count===2&&ms.byCity['مدينة نصر'].avgPrice===9000000,'market avg by city (3M+15M)/2=9M');
// estimate: insufficient comparables -> honest refusal
let est=T.estimatePrice(L,{city:'مدينة نصر',type:'شقة',size:140,rooms:3});
ok(!est.ok&&est.comparables===1&&/5/.test(est.message),'estimate refuses with <5 comparables');
// estimate: >=5 comparables, hand-checked median price/m²
const comps=[100,110,120,130,140].map((s,i)=>({city:'المعادي',type:'شقة',rooms:3,size:s,price:s*20000})); // all 20000/m²
est=T.estimatePrice(comps,{city:'المعادي',type:'شقة',size:150,rooms:3});
ok(est.ok&&est.comparables===5&&est.estimate===3000000&&/غير مضمون|ليس سعرًا مضمونًا/.test(est.label),'estimate 150m²×20000=3,000,000 labelled not guaranteed');
// viewing conflict logic
const vs=[{listingId:'l1',agentId:'a1',start:'2026-12-20T10:00:00Z',durationMin:60,status:'scheduled'}];
ok(T.viewingConflict(vs,{listingId:'l1',agentId:'a2',start:'2026-12-20T10:30:00Z',durationMin:60}),'conflict same listing overlap');
ok(T.viewingConflict(vs,{listingId:'l2',agentId:'a1',start:'2026-12-20T10:30:00Z',durationMin:60}),'conflict same agent overlap');
ok(!T.viewingConflict(vs,{listingId:'l1',agentId:'a1',start:'2026-12-20T11:00:00Z',durationMin:60}),'no conflict back-to-back');
// HTTP: auth/roles, CRUD, pipeline, viewings
async function call(method,path,body,token){let status,data;const req={method,url:path,headers:token?{authorization:'Bearer '+token}:{},async*[Symbol.asyncIterator](){if(body)yield Buffer.from(JSON.stringify(body))}};
 const res={writeHead(s){status=s},end(x){try{data=JSON.parse(x)}catch(e){data=x}}};await app(req,res);return{status,data}}
(async()=>{
 let a=await call('POST','/api/register',{name:'Admin',email:'a@test',password:'secret1'});ok(a.data.user.role==='superadmin','first user Super Admin');
 let br=await call('POST','/api/register',{name:'Broker',email:'b@test',password:'secret1',role:'broker'});ok(br.data.user.role==='broker','broker role');
 let us=await call('POST','/api/register',{name:'User',email:'u@test',password:'secret1',role:'user'});ok(us.data.user.role==='user','plain user role');
 let denied=await call('POST','/api/listings',{title:'X',city:'المعادي',type:'شقة',price:1000000},us.data.token);
 ok(denied.status===403,'plain user cannot publish listing');
 let noauth=await call('GET','/api/bootstrap');ok(noauth.status===401,'unauthenticated denied');
 let cr=await call('POST','/api/listings',{title:'شقة اختبار',city:'مدينة نصر',area:'الحي الثامن',type:'شقة',price:3200000,rooms:3,bathrooms:2,size:145},br.data.token);
 ok(cr.status===200&&cr.data.listing.status==='available','broker creates listing');
 const lid=cr.data.listing.id;
 let notOwner=await call('POST','/api/listings/update',{id:lid,price:1},us.data.token);ok(notOwner.status===403,'non-owner cannot edit listing');
 let upd=await call('POST','/api/listings/update',{id:lid,price:3100000,status:'reserved'},br.data.token);
 ok(upd.status===200&&upd.data.listing.price===3100000&&upd.data.listing.status==='reserved','owner updates price+status');
 let ss=await call('POST','/api/smart-search',{query:'شقة في مدينة نصر 3 غرف'},us.data.token);
 ok(ss.data.listings.some(l=>l.id===lid),'HTTP smart search finds listing');
 let deal=await call('POST','/api/deals',{clientName:'عميل اختبار',listingId:lid,value:3100000},br.data.token);
 ok(deal.status===200&&deal.data.deal.stage==='lead','deal created in lead stage');
 let mv=await call('POST','/api/deals/move',{id:deal.data.deal.id,stage:'negotiation'},br.data.token);
 ok(mv.data.deal.stage==='negotiation','deal moved to negotiation');
 let badStage=await call('POST','/api/deals/move',{id:deal.data.deal.id,stage:'bogus'},br.data.token);
 ok(badStage.status===400,'invalid stage rejected');
 let v1=await call('POST','/api/viewings',{listingId:lid,clientName:'عميل اختبار',start:'2026-12-21T10:00:00Z',durationMin:60},br.data.token);
 ok(v1.status===200,'viewing scheduled');
 let v2=await call('POST','/api/viewings',{listingId:lid,clientName:'عميل آخر',start:'2026-12-21T10:30:00Z',durationMin:60},br.data.token);
 ok(v2.status===409,'overlapping viewing conflict 409');
 let v3=await call('POST','/api/viewings',{listingId:lid,clientName:'عميل آخر',start:'2026-12-21T11:00:00Z',durationMin:60},br.data.token);
 ok(v3.status===200,'back-to-back viewing allowed');
 let estHttp=await call('POST','/api/estimate',{city:'مدينة نصر',type:'شقة',size:145,rooms:3},br.data.token);
 ok(!estHttp.data.ok&&/لا يمكن التقدير/.test(estHttp.data.message),'HTTP estimate honest with few comparables');
 let smp=await call('POST','/api/sample',{},br.data.token);
 ok(smp.status===200&&smp.data.listings.every(l=>l.sample&&/تجريبي/.test(l.title)),'labelled sample listings');
 let del=await call('POST','/api/listings/delete',{id:lid},br.data.token);ok(del.status===200,'owner deletes listing');
 let boot=await call('GET','/api/bootstrap',null,br.data.token);
 ok(boot.data.analytics.deals===1&&/تجريبي/.test(boot.data.paymentsNote),'bootstrap analytics + test-mode payments note');
 console.log('LOGIC OK',n,'checks');
})().catch(e=>{console.error(e);process.exit(1)});
