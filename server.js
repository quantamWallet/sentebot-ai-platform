const express=require("express");
const cors=require("cors");
const helmet=require("helmet");
const rateLimit=require("express-rate-limit");
const {initializeApp,cert}=require("firebase-admin/app");
const {getAuth}=require("firebase-admin/auth");
const {getDatabase}=require("firebase-admin/database");

const PORT=Number(process.env.PORT||10000);
const dbUrl=process.env.FIREBASE_DATABASE_URL||"https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app";
if(!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON");
let serviceAccount;
try { serviceAccount=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON); }
catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON"); }

initializeApp({credential:cert(serviceAccount),databaseURL:dbUrl});
const auth=getAuth(), db=getDatabase(), app=express();
app.disable("x-powered-by"); app.use(helmet()); app.use(express.json({limit:"20kb"}));

const origins=(process.env.ALLOWED_ORIGINS||"").split(",").map(x=>x.trim()).filter(Boolean);
app.use(cors({origin(origin,cb){if(!origin||origins.includes(origin))return cb(null,true);cb(new Error("Origin is not allowed"));},methods:["GET","POST","OPTIONS"],allowedHeaders:["Authorization","Content-Type","Idempotency-Key"]}));
app.use(rateLimit({windowMs:60000,limit:30,standardHeaders:"draft-7",legacyHeaders:false}));

function fail(res,status,code,message){return res.status(status).json({ok:false,code,message});}
async function userAuth(req,res,next){
  try {const h=req.headers.authorization||"";if(!h.startsWith("Bearer "))return fail(res,401,"AUTH_REQUIRED","Please sign in again.");req.user=await auth.verifyIdToken(h.slice(7),true);next();}
  catch{return fail(res,401,"INVALID_TOKEN","Your Firebase login session is invalid or expired.");}
}
async function adminAuth(req,res,next){
  const ids=(process.env.ADMIN_UIDS||"").split(",").map(x=>x.trim()).filter(Boolean);
  if(!ids.length)return fail(res,503,"ADMIN_NOT_CONFIGURED","Admin access is not configured.");
  try {const h=req.headers.authorization||"";if(!h.startsWith("Bearer "))return fail(res,401,"AUTH_REQUIRED","Administrator sign-in required.");req.user=await auth.verifyIdToken(h.slice(7),true);if(!ids.includes(req.user.uid))return fail(res,403,"ADMIN_ONLY","Not authorized.");next();}
  catch{return fail(res,401,"INVALID_TOKEN","Administrator session is invalid or expired.");}
}
function ugPhone(v){let d=String(v||"").replace(/\D/g,"");if(d.startsWith("256"))d=d.slice(3);if(d.startsWith("0"))d=d.slice(1);return /^7\d{8}$/.test(d)?"256"+d:null;}

app.get("/health",(_req,res)=>res.json({ok:true,service:"SenteBot AI withdrawal API"}));

app.post("/v1/withdrawals",userAuth,async(req,res)=>{
  const uid=req.user.uid, amount=req.body?.amount, network=req.body?.network, phone=ugPhone(req.body?.phoneNumber);
  if(!Number.isSafeInteger(amount)||amount<6000)return fail(res,400,"INVALID_AMOUNT","Minimum withdrawal is UGX 6,000.");
  if(!["MTN","AIRTEL"].includes(network))return fail(res,400,"INVALID_NETWORK","Choose MTN or Airtel.");
  if(!phone)return fail(res,400,"INVALID_PHONE","Enter a valid Uganda mobile number.");
  const id=String(req.get("Idempotency-Key")||req.body?.requestId||"");
  if(!/^[A-Za-z0-9_-]{12,80}$/.test(id))return fail(res,400,"INVALID_REQUEST_ID","A unique request ID is required.");
  const fee=Math.round(amount*.05), payout=amount-fee, now=Date.now();
  const accountRef=db.ref(`financialAccounts/${uid}`);
  try{
    const tx=await accountRef.transaction(current=>{
      if(!current?.wallet)return;
      const a=JSON.parse(JSON.stringify(current));a.withdrawalOperations=a.withdrawalOperations||{};
      if(a.withdrawalOperations[id])return a;
      const available=Number(a.wallet.availableBalance),reserved=Number(a.wallet.reservedBalance);
      if(!Number.isSafeInteger(available)||!Number.isSafeInteger(reserved)||available<amount)return;
      a.wallet.availableBalance=available-amount;a.wallet.reservedBalance=reserved+amount;
      a.withdrawalOperations[id]={uid,requestId:id,requestedAmount:amount,reservedAmount:amount,feeAmount:fee,payoutAmount:payout,currency:"UGX",network,phoneNumber:phone,status:"pending",createdAt:now,updatedAt:now};
      return a;
    },undefined,false);
    const snap=tx.snapshot.val(), op=snap?.withdrawalOperations?.[id];
    if(!op)return fail(res,409,"INSUFFICIENT_BALANCE","Insufficient available balance or wallet not initialized.");
    await db.ref(`withdrawals/${uid}/${id}`).set(op);
    return res.status(tx.committed?201:200).json({ok:true,duplicate:!tx.committed,withdrawal:op});
  }catch(e){console.error(e);return fail(res,500,"CREATE_FAILED","Could not create withdrawal. Check withdrawal history before retrying.");}
});

app.post("/v1/admin/withdrawals/:uid/:id/resolve",adminAuth,async(req,res)=>{
  const {uid,id}=req.params,outcome=req.body?.outcome,ref=String(req.body?.payoutReference||"").trim();
  if(!["approved","failed"].includes(outcome))return fail(res,400,"INVALID_OUTCOME","Outcome must be approved or failed.");
  if(ref.length>100)return fail(res,400,"INVALID_REFERENCE","Payout reference is too long.");
  const accountRef=db.ref(`financialAccounts/${uid}`),now=Date.now();
  try{
    const tx=await accountRef.transaction(current=>{
      if(!current?.wallet||!current.withdrawalOperations?.[id])return;
      const a=JSON.parse(JSON.stringify(current)),op=a.withdrawalOperations[id];
      if(op.status!=="pending")return a;
      const amount=Number(op.reservedAmount),reserved=Number(a.wallet.reservedBalance),available=Number(a.wallet.availableBalance);
      if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(reserved)||!Number.isSafeInteger(available)||reserved<amount)return;
      a.wallet.reservedBalance=reserved-amount;
      if(outcome==="failed"){a.wallet.availableBalance=available+amount;op.status="failed";op.refundAmount=amount;op.refundedAt=now;}
      else{op.status="approved";op.approvedAt=now;op.payoutReference=ref||null;}
      op.updatedAt=now;op.resolvedBy=req.user.uid;return a;
    },undefined,false);
    const op=tx.snapshot.val()?.withdrawalOperations?.[id];
    if(!op)return fail(res,404,"NOT_FOUND","Withdrawal request not found.");
    await db.ref(`withdrawals/${uid}/${id}`).set(op);
    if(op.status==="pending")return fail(res,409,"NOT_RESOLVED","Could not resolve withdrawal; check wallet state.");
    res.json({ok:true,withdrawal:op});
  }catch(e){console.error(e);return fail(res,500,"RESOLVE_FAILED","Could not resolve withdrawal. Check status before retrying.");}
});

app.use((err,_req,res,_next)=>{if(err?.message==="Origin is not allowed")return fail(res,403,"ORIGIN_NOT_ALLOWED",err.message);console.error(err);return fail(res,500,"SERVER_ERROR","Unexpected server error.");});
app.listen(PORT,"0.0.0.0",()=>console.log("SenteBot withdrawal API listening on "+PORT));
