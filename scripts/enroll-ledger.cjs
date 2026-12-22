// Operator-only first initialization. Never run as a deployment or startup hook.
if (!process.env.GEMINI_RECONCILIATION || process.env.GEMINI_API_KEY ||
    !process.env.GEMINI_LEDGER_ID || !process.env.GEMINI_QUOTA_GROUP || process.env.TEST_NAMESPACE) {
  console.error("Reconciliation required");
  process.exit(2);
}
const {reconciliation}=require("../dist/ai/reconciliation");
const {deployment,prepare,disconnectLedger}=require("../dist/ai/ledger");
const {config}=require("../dist/lib/config");
async function enroll(){
  if(config.GEMINI_API_KEY || config.GEMINI_FREE_TIER_ONLY==="true") throw new Error("Disable inference first");
  const evidence=reconciliation(process.env);
  const ledger=deployment();
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(reject,5000);
    ledger.client.once("ready",()=>{clearTimeout(timer);resolve();});
  });
  await prepare(ledger,evidence);
  console.info("Ledger enrolled");
}
enroll().catch(()=>{console.error("Enrollment refused");process.exitCode=1;}).finally(disconnectLedger);
