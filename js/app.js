import {BleTransport} from "./bluetooth.js";
import {PID,hexPid,parsePidResponse,parseSupportedPids,decodeDtc} from "./obd-parser.js";
import {parseVoiceCommand,VOICE_EXAMPLES} from "./voice-commands.js";
import {createTrip,addSample,buildCsv,csvFilename,formatElapsed,serializeTrip,deserializeTrip,tripSummary} from "./trip-recorder.js";
import {nextStationIndex,previousStationIndex,playStationIndex} from "./radio-stations.js";
const $=id=>document.getElementById(id),clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const ble=new BleTransport(log);let elm=null,supported=new Set(),values={},pollTimer=null,pollBusy=false,actionBusy=false,pollCycles=0,optionalCursor=0,tempMode=0,consMode=0,currentStation=-1,pageSuspended=document.hidden,lastDataAt=0;
const averageSamples=[],sampleKeys=Object.keys(PID);
const demoMode=new URLSearchParams(location.search).has("demo");
function log(message){console.info("[OBD SMART]",message)}
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),3000)}
function clock(){$("clock").textContent=new Intl.DateTimeFormat("cs-CZ",{hour:"2-digit",minute:"2-digit"}).format(new Date())}
function fmt(v,d=0){return Number.isFinite(v)?v.toFixed(d).replace(".",","):"—"}
function polar(cx,cy,r,angle){const a=(angle-90)*Math.PI/180;return[cx+r*Math.cos(a),cy+r*Math.sin(a)]}
function makeDial(ticks,max,labelId,groupId){const g=$(groupId),labels=$(labelId);for(let i=0;i<=ticks;i++){const angle=-135+i*270/ticks,[x1,y1]=polar(180,180,145,angle),[x2,y2]=polar(180,180,i%2===0?132:137,angle),line=document.createElementNS("http://www.w3.org/2000/svg","line");line.setAttribute("x1",x1);line.setAttribute("y1",y1);line.setAttribute("x2",x2);line.setAttribute("y2",y2);line.setAttribute("class",i%2===0?"tick":"tick minor");g.append(line);if(i%2===0){const[x,y]=polar(180,180,112,angle),t=document.createElementNS("http://www.w3.org/2000/svg","text");t.setAttribute("x",x);t.setAttribute("y",y+6);t.setAttribute("class","dial-label");const labelValue=Math.round(i/ticks*max);t.textContent=String(labelValue);if(max===8&&labelValue>=7)t.setAttribute("class","dial-label red");labels.append(t)}}}
makeDial(16,8,"rpmLabels","rpmTicks");makeDial(22,220,"speedLabels","speedTicks");
function setGauge(prefix,value,max){const angle=-135+clamp((value||0)/max,0,1)*270,[x,y]=polar(180,180,130,angle),[x0,y0]=polar(180,180,74,angle),needle=$(prefix+"Needle");needle.setAttribute("x1",x0);needle.setAttribute("y1",y0);needle.setAttribute("x2",x);needle.setAttribute("y2",y);const circumference=2*Math.PI*145*270/360;$(prefix+"Arc").style.strokeDasharray=`${circumference*clamp((value||0)/max,0,1)} ${circumference}`}
function fuelConsumption(){let lph=Number.isFinite(values.fuelRate)?values.fuelRate:null,source="PID 015E";if(lph===null&&Number.isFinite(values.maf)&&values.maf>=0){lph=values.maf*3600/(14.7*745);source="odhad z MAF"}if(!Number.isFinite(lph)||lph<0||lph>100)return{};const current=Number.isFinite(values.speed)&&values.speed>1?lph/values.speed*100:null;return{lph,current,source}}
const CONS_MODES=["current","average","idle"];
function consumptionValue(mode=consMode){const fuel=fuelConsumption();return mode===0?fuel.current:mode===1?(averageSamples.length?averageSamples.reduce((a,b)=>a+b,0)/averageSamples.length:null):fuel.lph}
function render(){const v=values;setGauge("rpm",v.rpm,8000);setGauge("speed",v.speed,220);$("rpmDigital").textContent=Number.isFinite(v.rpm)?fmt(v.rpm/1000,1):"—";$("speedDigital").textContent=Number.isFinite(v.speed)?fmt(v.speed):"—";$("rpmValue").innerHTML=Number.isFinite(v.rpm)?fmt(v.rpm)+" <small>RPM</small>":"— <small>RPM</small>";$("speedValue").innerHTML=Number.isFinite(v.speed)?fmt(v.speed)+" <small>km/h</small>":"— <small>km/h</small>";const temp=tempMode===0?v.coolant:v.intake;$("tempTitle").textContent=tempMode===0?"Chladicí kapalina":"Nasávaný vzduch";$("tempValue").textContent=Number.isFinite(temp)?fmt(temp)+" °C":"— °C";const shown=consumptionValue();$("consTitle").textContent=["Spotřeba – aktuální","Spotřeba – průměrná","Spotřeba – volnoběh"][consMode];$("consValue").innerHTML=Number.isFinite(shown)?fmt(shown,1)+` <small>${consMode===2?"l/h":"l/100 km"}</small>`:`— <small>${consMode===2?"l/h":"l/100 km"}</small>`;$("voltageValue").textContent=Number.isFinite(v.voltage)?fmt(v.voltage,1)+" V":"— V";$("loadValue").textContent=Number.isFinite(v.load)?fmt(v.load)+" %":"— %";$("rangeValue").textContent=Number.isFinite(v.fuel)?fmt(v.fuel*4.8)+" km":"— km"}
$("tempToggle").addEventListener("click",()=>{tempMode=1-tempMode;render()});$("consumptionToggle").addEventListener("click",()=>{consMode=(consMode+1)%3;render()});
function setConnection(online,name="ELM327 BLE"){$("bleButton").classList.toggle("connected",online);$("bleLabel").textContent="BLE";$("bleState").textContent=online?(name||"připojeno"):"odpojeno";$("bleButton").title=online?"BLE připojeno – klepnutím odpojit":"Připojit ELM327 přes Bluefy";$("diagState").textContent=online?"Adaptér připojen":"Adaptér není připojen";$("readDtc").disabled=!online;$("clearDtc").disabled=!online;if(!online){values={};supported.clear();render();renderLive()}}
function supportStatus(){const ok=!!(isSecureContext&&navigator.bluetooth?.requestDevice);$("bleLabel").textContent="BLE";$("bleState").textContent=ok?"odpojeno":"nedostupné";$("bleButton").title=ok?"Připojit ELM327 přes Bluefy":"Web Bluetooth není dostupné v tomto prohlížeči"}
function setValue(key,value){if(Number.isFinite(value)){values[key]=value;lastDataAt=Date.now();updateFreshness()}}
function updateFreshness(){compassTick();if(demoMode)return;const el=document.getElementById("dataFreshness");if(!el)return;const age=lastDataAt?Math.floor((Date.now()-lastDataAt)/1000):Infinity;el.textContent=pageSuspended?"Aplikace na pozadí":!elm?"OBD odpojeno":age>8?"Čekám na data":"Data aktuální";el.dataset.state=pageSuspended?"paused":!elm?"offline":age>8?"stale":"online"}
async function queryPid(key){const p=PID[key],raw=await elm.command(hexPid(p.id)),bytes=parsePidResponse(raw,p.id),required=[0x0C,0x10,0x42,0x5E].includes(p.id)?2:1;if(!bytes||bytes.length<required)return null;const value=p.decode(bytes);return Number.isFinite(value)?value:null}
async function loadSupported(){const ids=[];for(const base of [0x00,0x20,0x40]){try{ids.push(...parseSupportedPids(await elm.command("01"+base.toString(16).padStart(2,"0").toUpperCase()),base))}catch(e){log("PID bitmap: "+e.message)}}supported=new Set(ids);log("Podporované PID: "+(ids.map(x=>x.toString(16)).join(", ")||"ECU neposkytla bitmapu"));renderLive()}
const fastKeys=["rpm","speed"],optionalKeys=["fuelRate","coolant","load","intake","maf","fuel","throttle","stft","ltft","map","timing","voltageEcu"];
async function poll(){if(!elm||pollBusy||actionBusy||pageSuspended||document.hidden)return;pollBusy=true;const active=elm;try{const todo=[...fastKeys];if(pollCycles%2===0)todo.push(optionalKeys[optionalCursor%optionalKeys.length]);optionalCursor=(optionalCursor+1)%optionalKeys.length;pollCycles++;for(const key of todo){if(elm!==active)break;const pid=PID[key].id;if(supported.size&&!supported.has(pid))continue;if(!supported.size&&!["rpm","speed","coolant"].includes(key))continue;try{const value=await queryPid(key);if(value!==null)setValue(key,value)}catch(e){log(PID[key].name+": "+e.message);if(elm?.desynchronized)break}}if(elm===active&&!elm.desynchronized&&pollCycles%5===1){try{const raw=await elm.command("ATRV",2500),clean=raw.replace(/ATRV/gi,"").replace(/[\r\n]+/g," ").trim(),m=clean.match(/(?:^|\s)([0-9]{1,2}(?:\.[0-9]{1,2})?)\s*V(?:\s|$)/i),voltage=m?Number(m[1]):NaN;setValue("voltage",voltage>=6&&voltage<=18?voltage:NaN)}catch(e){setValue("voltage",NaN);log("ATRV: "+e.message)}}if(elm===active){const fuel=fuelConsumption();if(Number.isFinite(fuel.current)&&values.speed>1){averageSamples.push(fuel.current);if(averageSamples.length>120)averageSamples.shift()}render();renderLive()}}finally{pollBusy=false;if(elm===active&&!elm.desynchronized&&!pageSuspended&&!document.hidden)pollTimer=setTimeout(poll,1000);else if(elm===active&&elm.desynchronized){toast("ELM327 ztratil synchronizaci. BLE relace se ukončuje.");void disconnect()}}}
function startPolling(){clearTimeout(pollTimer);pollTimer=null;if(pageSuspended||document.hidden||!elm)return;pollCycles=0;optionalCursor=0;averageSamples.length=0;poll()}
function stopPolling(){clearTimeout(pollTimer);pollTimer=null}
function handlePageVisibility(){const hidden=document.hidden;if(hidden){pageSuspended=true;stopPolling();pauseCompass();stopVoiceListening();updateFreshness();log("Aplikace přešla na pozadí; nové OBD dotazy pozastaveny.") ;return}pageSuspended=false;resumeCompass();updateFreshness();if(screenDimWanted&&!screenDimActive)void applyScreenDim(false);if(!elm)return;if(!ble.server?.connected){toast("Bluefy obnovil aplikaci, ale BLE relace není aktivní. Zkontroluj připojení adaptéru.");void disconnect();return}if(elm.desynchronized){toast("OBD relace není synchronizovaná. Odpoj a znovu připoj adaptér.");return}log("Návrat do popředí; obnovuji OBD dotazování.");startPolling()}
document.addEventListener("visibilitychange",handlePageVisibility);window.addEventListener("pageshow",()=>{if(!document.hidden)handlePageVisibility()});window.addEventListener("pagehide",()=>{pageSuspended=true;stopPolling();pauseCompass();stopVoiceListening()});
async function connect(){if(elm||ble.connecting)return;try{$("bleButton").disabled=true;if(!isSecureContext||!navigator.bluetooth?.requestDevice)throw new Error("Web Bluetooth není dostupné. Otevři tuto aplikaci v Bluefy a povol Bluetooth.");toast("Vyhledávám BLE adaptér…");const name=await ble.connect();const pair=ble.characteristicPairs?.[0];if(!pair)throw new Error("Nenalezena kompatibilní dvojice GATT write/notify charakteristik.");await ble.useCharacteristics(pair.write.uuid,pair.notify.uuid);elm=ble.elm;const init=await elm.initialize();init.forEach(([cmd,response])=>log(cmd+": "+(response||"bez odpovědi")));setConnection(true,name);await loadSupported();startPolling();toast("ELM327 připojen – Bluefy BLE aktivní")}catch(e){log(e.message);await ble.disconnect();elm=null;setConnection(false);toast(e.message)}finally{$("bleButton").disabled=false}}
async function disconnect(){stopPolling();const active=elm;elm=null;await ble.disconnect();if(active)await active.close();setConnection(false);toast("BLE adaptér odpojen")}
ble.onDisconnected=()=>{stopPolling();elm=null;setConnection(false);toast("BLE adaptér se odpojil")}
$("bleButton").addEventListener("click",()=>elm?disconnect():connect());
function renderLive(){const grid=$("liveGrid");if(!grid)return;grid.innerHTML="";for(const[key,p]of Object.entries(PID)){const card=document.createElement("div");card.className="live-item";const label=document.createElement("span"),value=document.createElement("strong");label.textContent=p.name;value.textContent=Number.isFinite(values[key])?`${fmt(values[key],key==="rpm"?0:1)} ${p.unit}`:`— ${p.unit}`;card.append(label,value);grid.append(card)}}
async function withDiagnostic(action){if(!elm||actionBusy)return;actionBusy=true;stopPolling();try{await action()}catch(e){toast(e.message)}finally{actionBusy=false;if(elm&&!elm.desynchronized)startPolling();else if(elm?.desynchronized)await disconnect()}}
$("readDtc").addEventListener("click",()=>withDiagnostic(async()=>{const codes=decodeDtc(await elm.command("03",5000));$("dtcList").textContent=codes.length?codes.join(" · "):"ECU nevrátila žádné uložené kódy."}));
$("clearDtc").addEventListener("click",()=>{if(!confirm("Vymazat uložené chybové kódy motoru? Před vymazáním si je poznamenej."))return;withDiagnostic(async()=>{$("dtcList").textContent="Odpověď ECU: "+await elm.command("04",5000)})});
const stations=[
 {name:"KISS",desc:"Hudba, která tě baví",url:"https://icecast1.play.cz/kiss128.mp3"},
 {name:"Evropa 2",desc:"České hity a novinky",url:"https://playerservices.streamtheworld.com/api/livestream-redirect/EVROPA2AAC.aac"},
 {name:"SPIN",desc:"Hip-hop a urban",url:"https://icecast-u2.play.cz/spin128.mp3"},
 {name:"Radiožurnál",desc:"Český rozhlas – Radiožurnál",url:"https://icecast8.play.cz/cro1-128.mp3"},
 {name:"ČRo Dvojka",desc:"Český rozhlas – Dvojka",url:"https://icecast6.play.cz/cro2-128.mp3"},
 {name:"Frekvence 1",desc:"Zábava a hity",url:"https://playerservices.streamtheworld.com/api/livestream-redirect/FREKVENCE1AAC.aac"}
],audio=$("radioAudio");
let radioToken=0,radioTimer=null,radioState="stopped";
let lastStation=Number.parseInt(localStorage.getItem("obd-smart-last-station")??"",10);
if(!(lastStation>=0&&lastStation<stations.length))lastStation=-1;
stations.forEach((s,i)=>{const b=document.createElement("button");b.className="station";const name=document.createElement("strong"),desc=document.createElement("small");name.textContent=s.name;desc.textContent=s.desc;b.append(name,desc);b.addEventListener("click",()=>playStation(i));$("stationGrid").append(b)});
function radioUi(state){
 radioState=state;
 const s=currentStation>=0?stations[currentStation]:null;
 document.querySelectorAll(".station").forEach((el,n)=>{
  el.classList.toggle("active",n===currentStation&&state!=="error");
  el.classList.toggle("loading",n===currentStation&&state==="loading");
 });
 $("radioCurrent").textContent=s?s.name:"Vyber stanici";
 $("radioStatus").textContent={loading:"Načítám stream…",playing:"Přehrávání streamu",paused:"Pozastaveno",error:"Stream se nepodařilo spustit",stopped:"Zastaveno"}[state]||"Internetový stream";
 $("nowTitle").textContent=s&&state!=="stopped"&&state!=="error"?s.name:"Nic nehraje";
 $("nowSubtitle").textContent=s&&state==="loading"?"Načítám internetové rádio…":s&&state!=="stopped"&&state!=="error"?"Internetové rádio":"Vyber rádio nebo Apple Music";
 $("mediaPlay").textContent=state==="playing"?"Ⅱ":"▶";
}
async function playStation(i){
 const station=stations[i],token=++radioToken;
 currentStation=i;lastStation=i;
 try{localStorage.setItem("obd-smart-last-station",String(i))}catch{/* storage unavailable */}
 radioUi("loading");
 clearTimeout(radioTimer);
 try{
  audio.pause();
  audio.src=station.url;
  audio.load();
  await Promise.race([
   audio.play(),
   new Promise((_,reject)=>{radioTimer=setTimeout(()=>reject(new Error("timeout")),15000)})
  ]);
  if(token!==radioToken)return;
  clearTimeout(radioTimer);
  radioUi("playing");
  toast("Přehrávání: "+station.name);
 }catch(error){
  if(token!==radioToken)return;
  clearTimeout(radioTimer);
  // An AbortError means a newer load/pause interrupted this play() call
  // (rapid station switching); it is not a stream failure.
  if(error.name==="AbortError"){radioUi(audio.paused?"paused":"playing");return}
  audio.pause();
  log("Rádio "+station.name+": "+error.message);
  radioUi("error");
  toast("Stanici "+station.name+" se nepodařilo načíst. Zkontroluj připojení a zkus to znovu.");
 }
}
function stopRadio(){
 radioToken++;clearTimeout(radioTimer);
 audio.pause();audio.removeAttribute("src");audio.load();
 currentStation=-1;radioUi("stopped");
}
$("radioStop").addEventListener("click",stopRadio);
audio.addEventListener("playing",()=>{if(currentStation>=0)radioUi("playing")});
audio.addEventListener("waiting",()=>{if(currentStation>=0&&!audio.paused)radioUi("loading")});
audio.addEventListener("stalled",()=>{if(currentStation>=0&&!audio.paused)$("radioStatus").textContent="Stream se zadrhává – čekám na data…"});
audio.addEventListener("error",()=>{
 if(currentStation<0||!audio.getAttribute("src"))return;
 // While a station is loading, the play() promise / timeout in playStation
 // reports a genuine failure. An error event arriving then usually belongs
 // to the load that a rapid station switch just aborted, so it must not
 // kill the new station or clear its timeout. Only a drop mid-playback is
 // reported here.
 if(radioState!=="playing")return;
 clearTimeout(radioTimer);radioUi("error");
 toast("Stream stanice "+stations[currentStation].name+" vypadl. Klepnutím na stanici to zkus znovu.");
});
$("mediaPlay").addEventListener("click",()=>{
 // First press with nothing selected starts the remembered (or first)
 // station instead of asking the driver to go pick one elsewhere.
 if(currentStation<0){void playStation(playStationIndex(currentStation,lastStation,stations.length));return}
 if(audio.paused){
  if(!audio.getAttribute("src")){void playStation(currentStation);return}
  radioUi("loading");
  audio.play().then(()=>radioUi("playing")).catch(error=>{
   if(error.name==="AbortError"){radioUi(audio.paused?"paused":"playing");return}
   radioUi("error");toast("Stream se nepodařilo obnovit. Klepni na stanici znovu.");
  });
 }else{audio.pause();radioUi("paused")}
});
$("mediaPrev").addEventListener("click",()=>playStation(previousStationIndex(currentStation,stations.length)));
$("mediaNext").addEventListener("click",()=>playStation(nextStationIndex(currentStation,stations.length)));
function openAppleMusic(query=""){
 stopRadio();
 const q=String(query||"").trim();
 // Without a MusicKit developer token + user authorisation the web app
 // cannot start playback itself; it can only open Apple Music (search).
 window.location.href=q?`https://music.apple.com/cz/search?term=${encodeURIComponent(q)}`:"music://";
}
$("openMusic").addEventListener("click",()=>openAppleMusic());
function mapUrl(type,destination){const q=String(destination||"").trim();return type==="google"?`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}`:`https://maps.apple.com/?daddr=${encodeURIComponent(q)}&dirflg=d`}
function openMap(type){const q=$("destination").value.trim();if(!q){toast("Zadej nejprve cíl cesty.");$("destination").focus();return}window.open(mapUrl(type,q),"_blank","noopener")}
$("googleMaps").addEventListener("click",()=>openMap("google"));$("appleMaps").addEventListener("click",()=>openMap("apple"));
// "Zakázat stmívání": Bluefy proprietary API first, standard Screen Wake Lock
// as fallback. The button is never disabled - if neither API exists, tapping
// it explains why instead of sitting greyed out.
let screenDimWanted=false,screenDimActive=false,screenDimPending=false,wakeLockSentinel=null;
function bluefyDimApi(){
 const api=window.bluetooth?.setScreenDimEnabled;
 return typeof api==="function"?api:null;
}
function updateScreenDimButton(){
 const button=$("screenDimButton");if(!button)return;
 button.disabled=false;
 button.classList.toggle("enabled",screenDimActive);
 button.classList.toggle("pending",screenDimPending&&!screenDimActive);
 button.setAttribute("aria-pressed",String(screenDimWanted));
 button.setAttribute("aria-label",screenDimWanted?"Povolit automatické zhasnutí displeje":"Zakázat automatické zhasnutí displeje");
 button.title=screenDimActive?"Displej zůstane aktivní (klepnutím povolíš zhasnutí)"
  :screenDimPending?"Zákaz stmívání se aktivuje po klepnutí na displej"
  :"Zakázat automatické zhasnutí displeje";
 button.textContent=screenDimActive?"☀":"◐";
}
async function applyScreenDim(manual=false){
 const api=bluefyDimApi();
 if(api){
  try{
   const result=api.call(window.bluetooth,screenDimWanted);
   if(result&&typeof result.then==="function")await result;
   screenDimActive=screenDimWanted;screenDimPending=false;updateScreenDimButton();
   if(manual)toast(screenDimWanted?"Automatické zhasnutí displeje vypnuto":"Automatické zhasnutí displeje povoleno");
   return true;
  }catch(error){log("Bluefy screen dim API: "+error.message)}
 }
 if(!screenDimWanted){
  if(wakeLockSentinel){try{await wakeLockSentinel.release()}catch{/* already released */}wakeLockSentinel=null}
  screenDimActive=false;screenDimPending=false;updateScreenDimButton();
  if(manual)toast("Automatické zhasnutí displeje povoleno");
  return true;
 }
 if(!("wakeLock" in navigator)||typeof navigator.wakeLock?.request!=="function"){
  screenDimActive=false;screenDimPending=false;screenDimWanted=false;updateScreenDimButton();
  if(manual)toast("Tento prohlížeč neumí zakázat stmívání. Otevři SMART-CAR v Bluefy, nebo vypni automatické zamykání v nastavení iPhonu.");
  return false;
 }
 try{
  wakeLockSentinel=await navigator.wakeLock.request("screen");
  screenDimActive=true;screenDimPending=false;
  wakeLockSentinel.addEventListener("release",()=>{
   wakeLockSentinel=null;screenDimActive=false;
   screenDimPending=screenDimWanted&&!document.hidden;
   updateScreenDimButton();
  });
  updateScreenDimButton();
  if(manual)toast("Automatické zhasnutí displeje vypnuto");
  return true;
 }catch(error){
  // Wake Lock needs a visible page and usually a user gesture; keep the wish
  // and retry on the next tap / return to the foreground.
  log("Wake Lock: "+error.message);
  screenDimActive=false;screenDimPending=true;updateScreenDimButton();
  if(manual)toast("Zákaz stmívání se nepodařilo aktivovat. Klepni na tlačítko ještě jednou.");
  return false;
 }
}
function setScreenDim(enabled,manual=false){
 screenDimWanted=!!enabled;
 return applyScreenDim(manual);
}
$("screenDimButton").addEventListener("click",()=>void setScreenDim(!screenDimWanted,true));
// Any tap can satisfy the Wake Lock user-gesture requirement.
document.addEventListener("pointerdown",()=>{
 if(screenDimWanted&&!screenDimActive&&!bluefyDimApi())void applyScreenDim(false);
},{passive:true});
// Compass: magnetometer (DeviceOrientation) + GPS course over ground.
// Auto mode uses GPS while moving (stable, true direction of travel) and the
// magnetometer at a standstill. Nothing is sent anywhere; sensors only run
// after the driver taps the compass, and pause while the page is hidden.
const COMPASS_CARDINALS=["S","SV","V","JV","J","JZ","Z","SZ"];
const compass={
 mode:"auto",started:false,paused:false,
 orientationState:"idle",orientationGranted:false,orientationListening:false,absoluteSeenAt:0,
 gpsState:"idle",watchId:null,
 magRawHeading:null,magHeading:null,magAt:0,magAccuracy:null,
 gpsHeading:null,gpsAt:0,gpsSpeed:null,latitude:null,longitude:null,
 displayHeading:null,targetHeading:null,source:null,stale:false,
 lastSmoothAt:0,lastRenderAt:0,lastLearnAt:0,offsetSavedAt:0,
 offset:(()=>{try{const v=Number(localStorage.getItem("obd-smart-compass-offset"));return Number.isFinite(v)?v:0}catch{return 0}})(),
 longPressTimer:null,longPressFired:false
};
function normalizeHeading(v){return ((v%360)+360)%360}
function angularDiff(a,b){return ((a-b+540)%360)-180}
function cardinalCs(heading){return COMPASS_CARDINALS[Math.round(normalizeHeading(heading)/45)%8]}
function screenAngle(){
 const angle=window.screen?.orientation?.angle;
 if(Number.isFinite(angle))return normalizeHeading(angle);
 // Legacy iOS window.orientation uses the opposite sign convention.
 if(Number.isFinite(window.orientation))return normalizeHeading(-window.orientation);
 return 0;
}
function compassModeLabel(){return {auto:"AUTO",gps:"GPS",mag:"MAG"}[compass.mode]}
function selectCompassTarget(){
 const now=Date.now();
 const magFresh=Number.isFinite(compass.magHeading)&&now-compass.magAt<3000;
 const gpsFresh=Number.isFinite(compass.gpsHeading)&&now-compass.gpsAt<6000;
 const gpsMoving=gpsFresh&&((Number.isFinite(compass.gpsSpeed)&&compass.gpsSpeed>2)||values.speed>10);
 if(compass.mode==="gps"){
  if(gpsFresh)return{heading:compass.gpsHeading,source:"gps",stale:!gpsMoving};
  if(Number.isFinite(compass.gpsHeading))return{heading:compass.gpsHeading,source:"gps",stale:true};
  return null;
 }
 if(compass.mode==="mag"){
  if(magFresh)return{heading:compass.magHeading,source:"mag",stale:false};
  if(Number.isFinite(compass.magHeading))return{heading:compass.magHeading,source:"mag",stale:true};
  return null;
 }
 if(gpsMoving)return{heading:compass.gpsHeading,source:"gps",stale:false};
 if(magFresh)return{heading:compass.magHeading,source:"mag",stale:false};
 if(gpsFresh)return{heading:compass.gpsHeading,source:"gps",stale:true};
 if(Number.isFinite(compass.magHeading))return{heading:compass.magHeading,source:"mag",stale:true};
 if(Number.isFinite(compass.gpsHeading))return{heading:compass.gpsHeading,source:"gps",stale:true};
 return null;
}
function renderCompass(force=false){
 const now=Date.now();
 if(!force&&now-compass.lastRenderAt<100)return;
 compass.lastRenderAt=now;
 const button=$("compassButton"),headingEl=$("heading"),cardinalEl=$("headingCardinal"),
       sourceEl=$("compassSource"),needle=$("compassNeedle");
 if(!button||!headingEl)return;
 if(demoMode){
  button.dataset.state="active";button.dataset.source="demo";
  headingEl.textContent="342°";cardinalEl.textContent="SZ";sourceEl.textContent="DEMO";
  needle.style.transform="rotate(342deg)";
  button.setAttribute("aria-label","Kompas, demo režim, 342 stupňů, severozápad");
  button.title="Demo režim – ukázkový směr 342°";
  return;
 }
 if(!compass.started){
  button.dataset.state="idle";delete button.dataset.source;
  headingEl.textContent="Klepni";cardinalEl.textContent="kompas";sourceEl.textContent="povolit";
  needle.style.transform="rotate(0deg)";
  button.setAttribute("aria-label","Kompas – klepnutím povolit senzory a polohu");
  button.title="Klepnutím povolit kompas (senzory + poloha)";
  return;
 }
 if(Number.isFinite(compass.displayHeading)){
  const shown=Math.round(normalizeHeading(compass.displayHeading))%360;
  button.dataset.state=compass.stale?"stale":"active";
  button.dataset.source=compass.source||"";
  headingEl.textContent=shown+"°";
  cardinalEl.textContent=cardinalCs(shown);
  sourceEl.textContent=(compass.source==="gps"?"GPS":"MAG")+(compass.stale?" ?":"");
  needle.style.transform=`rotate(${compass.displayHeading}deg)`;
  const sourceName=compass.source==="gps"?"GPS směr jízdy":"magnetometr";
  button.setAttribute("aria-label",`Kompas ${shown} stupňů, zdroj ${sourceName}, režim ${compassModeLabel()}. Klepnutím přepnout zdroj.`);
  button.title=`Kompas: ${sourceName}, režim ${compassModeLabel()} – klepnutím přepnout zdroj (auto/GPS/magnetometr), podržením vynulovat kalibraci držáku`;
  return;
 }
 const denied=(compass.orientationState==="denied"||compass.orientationState==="unavailable")
   &&(compass.gpsState==="denied"||compass.gpsState==="unavailable");
 button.dataset.state=denied?"denied":"waiting";delete button.dataset.source;
 headingEl.textContent=denied?"Bez":"—°";
 cardinalEl.textContent=denied?"signálu":"čekám";
 sourceEl.textContent=compassModeLabel();
 needle.style.transform="rotate(0deg)";
 button.setAttribute("aria-label",denied?"Kompas bez signálu. Klepnutím přepnout zdroj.":"Kompas čeká na signál. Klepnutím přepnout zdroj.");
 button.title=denied?"Kompas nemá signál – zkontroluj povolení senzorů a polohy pro Bluefy/Safari":"Kompas čeká na signál ze senzorů nebo GPS";
}
function updateCompassTarget(){
 if(demoMode){renderCompass(true);return}
 const selected=selectCompassTarget();
 if(!selected){renderCompass(true);return}
 const now=Date.now();
 const snap=!Number.isFinite(compass.displayHeading)||compass.source!==selected.source;
 compass.targetHeading=selected.heading;
 compass.source=selected.source;
 compass.stale=selected.stale;
 if(snap){
  compass.displayHeading=selected.heading;
 }else{
  // Circular low-pass: shortest way around the circle, ~220 ms time constant.
  const dt=clamp(now-compass.lastSmoothAt,0,1000);
  const k=1-Math.exp(-dt/220);
  compass.displayHeading=normalizeHeading(compass.displayHeading+angularDiff(selected.heading,compass.displayHeading)*k);
 }
 compass.lastSmoothAt=now;
 renderCompass();
}
function compassTick(){
 if(demoMode||!compass.started||compass.paused)return;
 updateCompassTarget();
}
// While driving straight with a reliable GPS course, slowly learn the angle
// between the phone in its holder and the car's direction of travel, so the
// magnetometer stays honest at a standstill even if the phone sits askew.
function learnCompassOffset(){
 if(compass.mode!=="auto")return;
 const now=Date.now();
 if(now-compass.lastLearnAt<1000)return;
 if(!Number.isFinite(compass.gpsHeading)||!Number.isFinite(compass.magRawHeading))return;
 if(now-compass.gpsAt>5000||now-compass.magAt>3000)return;
 const fast=(Number.isFinite(compass.gpsSpeed)&&compass.gpsSpeed>=8)||values.speed>=30;
 if(!fast)return;
 if(Number.isFinite(compass.magAccuracy)&&compass.magAccuracy>30)return;
 const corrected=normalizeHeading(compass.magRawHeading+compass.offset);
 const diff=angularDiff(compass.gpsHeading,corrected);
 if(Math.abs(diff)>60)return;
 compass.lastLearnAt=now;
 compass.offset+=diff*0.03;
 if(compass.offset>180)compass.offset-=360;
 if(compass.offset<-180)compass.offset+=360;
 compass.magHeading=normalizeHeading(compass.magRawHeading+compass.offset);
 if(now-compass.offsetSavedAt>5000){
  compass.offsetSavedAt=now;
  try{localStorage.setItem("obd-smart-compass-offset",String(compass.offset))}catch{/* private mode */}
 }
}
function onDeviceOrientation(event){
 if(demoMode||!compass.started||compass.paused)return;
 const now=Date.now();
 let raw=null,accuracy=null;
 if(Number.isFinite(event.webkitCompassHeading)){
  // iOS: already a true-north bearing of the device top edge.
  if(Number.isFinite(event.webkitCompassAccuracy)&&event.webkitCompassAccuracy<0)return;
  raw=event.webkitCompassHeading;
  accuracy=event.webkitCompassAccuracy;
 }else if(event.absolute===true&&Number.isFinite(event.alpha)){
  raw=360-event.alpha;
 }else{
  return; // relative orientation is not a compass
 }
 if(event.type==="deviceorientationabsolute"){
  compass.absoluteSeenAt=now;
 }else if(now-compass.absoluteSeenAt<2000&&!Number.isFinite(event.webkitCompassHeading)){
  return; // the absolute event already covers this reading
 }
 // Sensors report the device top edge; the driver reads the top of the
 // screen, which differs by the screen rotation in landscape.
 compass.magRawHeading=normalizeHeading(raw+screenAngle());
 compass.magHeading=normalizeHeading(compass.magRawHeading+compass.offset);
 compass.magAt=now;
 compass.magAccuracy=Number.isFinite(accuracy)?accuracy:null;
 compass.orientationState="active";
 learnCompassOffset();
 updateCompassTarget();
}
function startOrientationListening(){
 if(compass.orientationListening)return;
 window.addEventListener("deviceorientationabsolute",onDeviceOrientation);
 window.addEventListener("deviceorientation",onDeviceOrientation);
 compass.orientationListening=true;
}
function stopOrientationListening(){
 if(!compass.orientationListening)return;
 window.removeEventListener("deviceorientationabsolute",onDeviceOrientation);
 window.removeEventListener("deviceorientation",onDeviceOrientation);
 compass.orientationListening=false;
}
function onGpsPosition(position){
 if(demoMode||!compass.started||compass.paused)return;
 const coords=position?.coords||{};
 compass.gpsSpeed=Number.isFinite(coords.speed)?coords.speed:null;
 // Kept only so a trip recording can include position when GPS already
 // runs for the compass; recording itself never asks for location.
 compass.latitude=Number.isFinite(coords.latitude)?coords.latitude:null;
 compass.longitude=Number.isFinite(coords.longitude)?coords.longitude:null;
 if(Number.isFinite(coords.heading)){
  compass.gpsHeading=normalizeHeading(coords.heading);
  compass.gpsAt=Date.now();
  compass.gpsState="active";
  learnCompassOffset();
 }
 updateCompassTarget();
}
function onGpsError(error){
 if(demoMode||!compass.started)return;
 if(error?.code===1){
  if(compass.gpsState!=="denied")toast("Poloha není povolená – kompas pojede jen z magnetometru. Polohu povolíš v nastavení Bluefy/Safari.");
  compass.gpsState="denied";
 }else{
  compass.gpsState="error";
 }
 renderCompass(true);
}
function startGps(){
 if(demoMode||compass.mode==="mag"||compass.watchId!==null||compass.paused)return;
 if(!navigator.geolocation){
  compass.gpsState="unavailable";
  renderCompass(true);
  return;
 }
 if(compass.gpsState!=="active")compass.gpsState="waiting";
 compass.watchId=navigator.geolocation.watchPosition(onGpsPosition,onGpsError,{
  enableHighAccuracy:true,maximumAge:1000,timeout:15000
 });
}
function stopGps(){
 if(compass.watchId!==null&&navigator.geolocation)navigator.geolocation.clearWatch(compass.watchId);
 compass.watchId=null;
}
async function requestOrientationPermission(){
 if(typeof DeviceOrientationEvent!=="undefined"&&typeof DeviceOrientationEvent.requestPermission==="function"){
  compass.orientationState="waiting";
  try{
   const result=await DeviceOrientationEvent.requestPermission();
   if(result==="granted"){
    compass.orientationGranted=true;
    compass.orientationState="waiting";
    if(!compass.paused)startOrientationListening();
    return true;
   }
   compass.orientationState="denied";
   toast("Senzory nejsou povolené – kompas použije GPS směr za jízdy. Senzory povolíš v nastavení Bluefy/Safari, pak klepni na kompas znovu.");
  }catch(error){
   compass.orientationState="denied";
   log("DeviceOrientation permission: "+error.message);
   toast("Povolení senzorů se nepodařilo získat – kompas použije GPS směr za jízdy. Dalším klepnutím to zkusíš znovu.");
  }
  return false;
 }
 if("DeviceOrientationEvent" in window){
  compass.orientationGranted=true;
  compass.orientationState="waiting";
  if(!compass.paused)startOrientationListening();
  return true;
 }
 compass.orientationState="unavailable";
 return false;
}
async function startCompass(){
 if(demoMode||compass.started)return;
 compass.started=true;
 compass.paused=document.hidden;
 renderCompass(true);
 // iOS gates orientation behind a permission that needs the tap gesture,
 // so ask for it first and only then start GPS (avoids two prompts at once).
 await requestOrientationPermission();
 startGps();
 renderCompass(true);
}
async function retryCompassPermissions(){
 if(compass.orientationState==="denied")await requestOrientationPermission();
 if(compass.gpsState==="denied"&&compass.mode!=="mag"){
  stopGps();
  compass.gpsState="waiting";
  startGps();
 }
 renderCompass(true);
}
function pauseCompass(){
 if(demoMode||!compass.started)return;
 compass.paused=true;
 stopOrientationListening();
 stopGps();
}
function resumeCompass(){
 if(demoMode||!compass.started)return;
 compass.paused=false;
 if(compass.orientationGranted)startOrientationListening();
 startGps();
 updateCompassTarget();
}
$("compassButton").addEventListener("click",()=>{
 if(compass.longPressFired){compass.longPressFired=false;return}
 if(demoMode){toast("Demo režim – ukázkový směr 342° (SZ).");return}
 if(!compass.started){void startCompass();return}
 if(compass.orientationState==="denied"||compass.gpsState==="denied"){void retryCompassPermissions();return}
 compass.mode={auto:"gps",gps:"mag",mag:"auto"}[compass.mode];
 if(compass.mode==="mag")stopGps();else startGps();
 toast({auto:"Kompas: automaticky (GPS za jízdy, magnetometr při stání)",
        gps:"Kompas: jen GPS směr jízdy",
        mag:"Kompas: jen magnetometr"}[compass.mode]);
 updateCompassTarget();
 renderCompass(true);
});
$("compassButton").addEventListener("pointerdown",()=>{
 compass.longPressFired=false;
 clearTimeout(compass.longPressTimer);
 compass.longPressTimer=setTimeout(()=>{
  compass.longPressFired=true;
  compass.offset=0;
  try{localStorage.removeItem("obd-smart-compass-offset")}catch{/* private mode */}
  if(Number.isFinite(compass.magRawHeading))compass.magHeading=compass.magRawHeading;
  toast("Kalibrace držáku kompasu vynulována. Za jízdy se naučí znovu.");
  updateCompassTarget();
 },700);
});
for(const type of ["pointerup","pointerleave","pointercancel"]){
 $("compassButton").addEventListener(type,()=>clearTimeout(compass.longPressTimer));
}
$("compassButton").addEventListener("contextmenu",event=>event.preventDefault());
// Voice control: push-to-talk Czech commands, no API key, no backend.
// SpeechRecognition (or typed text) -> parseVoiceCommand() -> tool registry
// below. The tool names/arguments are the same ones a future LLM layer
// (ChatGPT / Drobek via proxy + MCP, see docs/AI-ASSISTANT.md) will call for
// free-form phrasing, so both layers share one action surface. Voice never
// deletes DTC or performs other irreversible actions, and navigation always
// asks for confirmation first.
const voice={
 recognition:null,listening:false,timeout:null,pendingConfirm:null,
 supported:!!(window.SpeechRecognition||window.webkitSpeechRecognition),
};
function voicePanelOpen(open=true){$("voicePanel").hidden=!open}
function voiceUi(state,status,transcript,reply){
 const button=$("voiceButton");
 button.dataset.state=state;
 button.setAttribute("aria-label",state==="listening"
  ?"Hlasové ovládání – poslouchám, klepnutím zastavit"
  :"Hlasové ovládání – klepnutím mluvit");
 if(status!==undefined)$("voiceStatus").textContent=status;
 if(transcript!==undefined){
  $("voiceTranscript").textContent=transcript;
  $("voiceTranscript").classList.toggle("interim",state==="listening");
 }
 if(reply!==undefined)$("voiceReply").textContent=reply;
}
function speakCs(text,onDone){
 const done=()=>{if(onDone)onDone()};
 if(!("speechSynthesis" in window)||!text){setTimeout(done,350);return}
 try{
  speechSynthesis.cancel();
  const utterance=new SpeechSynthesisUtterance(text);
  utterance.lang="cs-CZ";
  const czech=speechSynthesis.getVoices().find(v=>v.lang&&v.lang.toLowerCase().startsWith("cs"));
  if(czech)utterance.voice=czech;
  utterance.rate=1.05;
  let finished=false;
  const finish=()=>{if(!finished){finished=true;done()}};
  utterance.onend=finish;utterance.onerror=finish;
  setTimeout(finish,Math.max(2500,text.length*110));
  speechSynthesis.speak(utterance);
 }catch{setTimeout(done,350)}
}
function voiceReply(text,{speak=true,onDone=null}={}){
 voiceUi(voice.listening?"listening":"ready",undefined,undefined,text);
 toast(text);
 if(speak)speakCs(text,onDone);else if(onDone)onDone();
}
function obdSnapshot(){
 const fuel=fuelConsumption();
 return{
  speedKmh:Number.isFinite(values.speed)?Math.round(values.speed):null,
  rpm:Number.isFinite(values.rpm)?Math.round(values.rpm):null,
  coolantC:Number.isFinite(values.coolant)?Math.round(values.coolant):null,
  intakeC:Number.isFinite(values.intake)?Math.round(values.intake):null,
  consumptionCurrent:consumptionValue(0),consumptionAverage:consumptionValue(1),
  consumptionIdleLph:consumptionValue(2),
  rangeKm:Number.isFinite(values.fuel)?Math.round(values.fuel*4.8):null,
  voltage:Number.isFinite(values.voltage)?values.voltage:null,
  loadPercent:Number.isFinite(values.load)?Math.round(values.load):null,
  fuelSource:fuel.source||null,dataAgeMs:lastDataAt?Date.now()-lastDataAt:null,
 };
}
// Trip recording: 1 sample/second from the OBD snapshot, grey dot = off,
// green pulsing dot + elapsed time = recording. Start/stop always ask in
// the dialog (button and voice alike); stopping then asks whether to save
// the CSV to the device. A localStorage backup (every 5 samples) means a
// page reload mid-trip offers to continue or save instead of losing data.
// Compass heading / GPS position are included only when already available
// - recording never triggers new permission prompts.
const TRIP_BACKUP_KEY="obd-smart-trip-recording";
let trip=null,tripTimer=null,tripBackupBroken=false,tripDialogResolve=null,tripBusy=false;
function tripDialog(title,text){
 return new Promise(resolve=>{
  if(tripDialogResolve)tripDialogResolve(false);
  tripDialogResolve=resolve;
  $("tripDialogTitle").textContent=title;
  $("tripDialogText").textContent=text;
  $("tripDialog").hidden=false;
 });
}
function answerTripDialog(answer){
 if(!tripDialogResolve)return false;
 const resolve=tripDialogResolve;
 tripDialogResolve=null;
 $("tripDialog").hidden=true;
 resolve(answer);
 return true;
}
$("tripYes").addEventListener("click",()=>answerTripDialog(true));
$("tripNo").addEventListener("click",()=>answerTripDialog(false));
function updateTripButton(){
 const button=$("tripButton");if(!button)return;
 const recording=!!trip;
 button.dataset.state=recording?"recording":"off";
 button.setAttribute("aria-pressed",String(recording));
 button.setAttribute("aria-label",recording?"Záznam jízdy běží – klepnutím ukončit":"Záznam jízdy – klepnutím spustit");
 button.title=recording?"Záznam jízdy běží – klepnutím ukončit":"Záznam jízdy";
 $("tripLabel").textContent=recording?formatElapsed(Date.now()-trip.startedAt):"Záznam jízdy";
}
function tripSnapshot(){
 return{
  ...obdSnapshot(),
  headingDeg:demoMode?342:(compass.started&&Number.isFinite(compass.displayHeading)?Math.round(compass.displayHeading):null),
  latitude:compass.latitude,longitude:compass.longitude,
 };
}
function backupTrip(){
 if(!trip||tripBackupBroken)return;
 try{localStorage.setItem(TRIP_BACKUP_KEY,serializeTrip(trip))}
 catch(error){
  tripBackupBroken=true;
  log("Záloha záznamu jízdy do localStorage selhala: "+error.message);
 }
}
function clearTripBackup(){
 try{localStorage.removeItem(TRIP_BACKUP_KEY)}catch{/* private mode */}
}
function sampleTrip(){
 if(!trip)return;
 if(!addSample(trip,tripSnapshot())){
  toast("Záznam dosáhl limitu 6 hodin a ukončuje se.");
  void requestTripToggle("limit",true);
  return;
 }
 if(trip.samples.length%5===0)backupTrip();
 updateTripButton();
}
function startTripRecording(resumedTrip=null){
 trip=resumedTrip||createTrip();
 tripBackupBroken=false;
 clearInterval(tripTimer);
 sampleTrip();
 backupTrip();
 tripTimer=setInterval(sampleTrip,1000);
 updateTripButton();
}
async function saveTripCsv(finished){
 const name=csvFilename(finished.startedAt);
 const file=new File([buildCsv(finished)],name,{type:"text/csv;charset=utf-8"});
 if(typeof navigator.canShare==="function"&&navigator.canShare({files:[file]})){
  try{
   await navigator.share({files:[file],title:"Záznam jízdy"});
   return true;
  }catch(error){
   if(error?.name==="AbortError")return false;
   log("Sdílení záznamu selhalo, stahuji soubor: "+error.message);
  }
 }
 const url=URL.createObjectURL(file);
 const link=document.createElement("a");
 link.href=url;link.download=name;
 document.body.append(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),4000);
 return true;
}
async function finishTrip(finished){
 const summary=tripSummary(finished,finished.samples.at(-1)?.t);
 const save=await tripDialog("Uložit záznam do zařízení?",
  `Záznam trval ${formatElapsed(summary.durationMs)} a má ${summary.sampleCount} vzorků. `
  +"Ano = uložit CSV soubor do zařízení. Ne = záznam zahodit a smazat.");
 if(save){
  if(await saveTripCsv(finished)){
   clearTripBackup();
   toast(`Záznam uložen (${formatElapsed(summary.durationMs)}, ${summary.sampleCount} vzorků).`);
   return;
  }
  toast("Uložení zrušeno – záznam zůstává zálohovaný v aplikaci a nabídnu ho po dalším spuštění.");
  return;
 }
 clearTripBackup();
 toast("Záznam zahozen.");
}
async function requestTripToggle(source="button",skipConfirm=false){
 if(tripBusy)return"Záznam jízdy právě řeším, chvíli počkej.";
 tripBusy=true;
 try{
  if(trip){
   const summary=tripSummary(trip);
   const yes=skipConfirm||await tripDialog("Ukončit záznam jízdy?",
    `Záznam běží ${formatElapsed(summary.durationMs)} (${summary.sampleCount} vzorků).`);
   if(!yes)return"Záznam běží dál.";
   clearInterval(tripTimer);tripTimer=null;
   addSample(trip,tripSnapshot());
   const finished=trip;trip=null;updateTripButton();
   await finishTrip(finished);
   return"Záznam jízdy ukončen.";
  }
  const warning=!elm&&!demoMode
   ?" Adaptér není připojený, hodnoty z OBD budou v záznamu chybět.":"";
  const yes=await tripDialog("Spustit záznam jízdy?",
   `Hodnoty z OBD se budou zapisovat každou sekundu.${warning}`);
  if(!yes)return"Záznam nespouštím.";
  startTripRecording();
  toast("Záznam jízdy běží.");
  return"Záznam jízdy spuštěn.";
 }finally{
  tripBusy=false;updateTripButton();
 }
}
$("tripButton").addEventListener("click",()=>void requestTripToggle());
async function restoreTripBackup(){
 let saved=null;
 try{saved=deserializeTrip(localStorage.getItem(TRIP_BACKUP_KEY)||"")}catch{/* private mode */}
 if(!saved||trip)return;
 const summary=tripSummary(saved,saved.samples.at(-1)?.t);
 tripBusy=true;
 try{
  const resume=await tripDialog("Nedokončený záznam jízdy",
   `Našel jsem zálohu záznamu (${formatElapsed(summary.durationMs)}, ${summary.sampleCount} vzorků) `
   +"– aplikace se mezitím obnovila. Pokračovat v záznamu? "
   +"Ne = záznam ukončit a rozhodnout o uložení.");
  if(resume){
   startTripRecording(saved);
   toast("Záznam jízdy pokračuje.");
   return;
  }
  await finishTrip(saved);
 }finally{
  tripBusy=false;updateTripButton();
 }
}
updateTripButton();
window.OBDSmartTrip={
 toggle:requestTripToggle,
 state:()=>({recording:!!trip,...(trip?tripSummary(trip):{durationMs:0,sampleCount:0})}),
 csv:()=>trip?buildCsv(trip):null,
};
const CONS_LABELS={current:"aktuální spotřeba",average:"průměrná spotřeba",idle:"spotřeba při volnoběhu"};
function consumptionAnswer(mode){
 const index=CONS_MODES.indexOf(mode),value=consumptionValue(index);
 const unit=index===2?"litru za hodinu":"litru na sto kilometrů";
 return Number.isFinite(value)
  ?`${CONS_LABELS[mode][0].toUpperCase()+CONS_LABELS[mode].slice(1)} je ${fmt(value,1)} ${unit}.`
  :`Zobrazuji ${CONS_LABELS[mode]}, ale zatím nemám data z auta.`;
}
// Tool registry: the single action surface for the local parser today and
// for an LLM (via MCP) later. Each tool returns a short Czech reply.
const voiceTools={
 navigate_to({destination}={}){
  const target=String(destination||"").trim();
  if(!target)return"Kam mám navigovat? Řekni třeba: naviguj na Václavské náměstí.";
  $("destination").value=target;
  setView("navigation");
  voice.pendingConfirm={tool:"navigate_to",args:{destination:target}};
  $("voiceConfirm").hidden=false;
  const question=`Cíl je ${target}. Spustit navigaci v Apple Maps?`;
  voiceReply(question,{onDone:()=>{if(voice.pendingConfirm&&voice.supported)startVoiceListening({confirmOnly:true})}});
  return question;
 },
 play_radio({station}={}){
  const index=station?stations.findIndex(s=>s.name===station):playStationIndex(currentStation,lastStation,stations.length);
  if(index<0)return"Tuhle stanici neznám. Mám Kiss, Evropu 2, Spin, Radiožurnál, Dvojku a Frekvenci 1.";
  setView("dashboard");
  void playStation(index);
  return`Pouštím rádio ${stations[index].name}.`;
 },
 stop_radio(){
  if(currentStation<0)return"Rádio nehraje.";
  stopRadio();
  return"Rádio vypnuto.";
 },
 next_station(){
  const index=nextStationIndex(currentStation,stations.length);
  void playStation(index);
  return`Další stanice: ${stations[index].name}.`;
 },
 previous_station(){
  const index=previousStationIndex(currentStation,stations.length);
  void playStation(index);
  return`Předchozí stanice: ${stations[index].name}.`;
 },
 play_apple_music({query}={}){
  const q=String(query||"").trim();
  openAppleMusic(q);
  return q
   ?`Otevírám Apple Music a hledám ${q}. Přehrávání potvrď v aplikaci.`
   :"Otevírám Apple Music.";
 },
 set_consumption_view({mode}={}){
  const index=CONS_MODES.indexOf(mode);
  consMode=index>=0?index:0;
  setView("dashboard");
  render();
  return consumptionAnswer(CONS_MODES[consMode]);
 },
 set_temperature_view({mode}={}){
  tempMode=mode==="intake"?1:0;
  setView("dashboard");
  render();
  const value=tempMode===0?values.coolant:values.intake;
  const label=tempMode===0?"teplota chladicí kapaliny":"teplota nasávaného vzduchu";
  return Number.isFinite(value)
   ?`${label[0].toUpperCase()+label.slice(1)} je ${fmt(value)} stupňů.`
   :`Zobrazuji ${label}, ale zatím nemám data z auta.`;
 },
 start_trip_recording(){
  if(trip)return"Záznam jízdy už běží.";
  void requestTripToggle("voice");
  return"Potvrď prosím spuštění záznamu jízdy.";
 },
 stop_trip_recording(){
  if(!trip)return"Záznam jízdy neběží.";
  void requestTripToggle("voice");
  return"Potvrď prosím ukončení záznamu jízdy.";
 },
 get_obd_snapshot({field,mode}={}){
  const snap=obdSnapshot();
  const noData="Zatím nemám data z auta, připoj adaptér.";
  switch(field){
   case "speed":return snap.speedKmh===null?noData:`Jedeš ${snap.speedKmh} kilometrů za hodinu.`;
   case "rpm":return snap.rpm===null?noData:`Motor má ${snap.rpm} otáček za minutu.`;
   case "range":return snap.rangeKm===null?noData:`Odhadovaný dojezd je ${snap.rangeKm} kilometrů.`;
   case "voltage":return snap.voltage===null?noData:`Napětí je ${fmt(snap.voltage,1)} voltu.`;
   case "load":return snap.loadPercent===null?noData:`Zatížení motoru je ${snap.loadPercent} procent.`;
   case "consumption":return consumptionAnswer(mode||"current");
   case "temperature":return voiceTools.set_temperature_view({mode});
   default:return snap;
  }
 },
};
function executeVoiceCommand(text){
 const parsed=parseVoiceCommand(text);
 voicePanelOpen(true);
 voiceUi("processing","Zpracovávám…",`„${parsed.raw}“`);
 // An open trip-recording dialog swallows yes/no first (same confirmation
 // as the button, just answered by voice).
 if(tripDialogResolve&&parsed.intent==="confirm"){
  answerTripDialog(parsed.args.answer);
  const reply=parsed.args.answer?"Dobře.":"Dobře, nechávám to být.";
  voiceReply(reply);
  voiceUi(voice.listening?"listening":"ready","Hlasové ovládání");
  return{parsed,reply};
 }
 // A pending navigation confirmation swallows yes/no first.
 if(voice.pendingConfirm){
  if(parsed.intent==="confirm"){
   const {destination}=voice.pendingConfirm.args;
   voice.pendingConfirm=null;$("voiceConfirm").hidden=true;
   if(parsed.args.answer){
    const reply=`Spouštím navigaci na ${destination}.`;
    voiceReply(reply);
    window.location.href=mapUrl("apple",destination);
    return{parsed,reply};
   }
   const reply="Dobře, navigaci nespouštím.";
   voiceReply(reply);
   return{parsed,reply};
  }
  voice.pendingConfirm=null;$("voiceConfirm").hidden=true;
 }
 let reply;
 if(parsed.intent==="help"){
  reply="Umím navigaci, rádio, Apple Music, přepínání spotřeby a záznam jízdy. Třeba: "+VOICE_EXAMPLES.slice(0,3).join("; ")+".";
 }else if(parsed.intent==="confirm"){
  reply="Teď na nic nečekám. Řekni třeba: pusť rádio Spin.";
 }else if(parsed.tool&&voiceTools[parsed.tool]){
  reply=voiceTools[parsed.tool](parsed.args);
  if(typeof reply!=="string")reply="Hotovo.";
 }else{
  reply="Tomu nerozumím. Zkus třeba: naviguj na Prahu, pusť rádio Spin, nebo zobraz aktuální spotřebu.";
 }
 // navigate_to already spoke its confirmation question.
 if(parsed.tool!=="navigate_to"||!voice.pendingConfirm)voiceReply(reply);
 voiceUi(voice.listening?"listening":"ready","Hlasové ovládání");
 return{parsed,reply};
}
function stopVoiceListening(){
 clearTimeout(voice.timeout);voice.timeout=null;
 if(voice.recognition){
  const recognition=voice.recognition;voice.recognition=null;
  try{recognition.abort()}catch{/* already stopped */}
 }
 if(voice.listening){
  voice.listening=false;
  voiceUi(voice.supported?"ready":"unsupported","Hlasové ovládání");
 }
}
function startVoiceListening({confirmOnly=false}={}){
 if(voice.listening){stopVoiceListening();return}
 voicePanelOpen(true);
 if(!voice.supported){
  voiceUi("unsupported","Rozpoznávání řeči tu není dostupné",undefined,
   "Tento prohlížeč neumí rozpoznávat řeč (na iOS to umí novější Safari, v Bluefy to nemusí fungovat). Příkaz napiš, nebo ho nadiktuj mikrofonem na klávesnici.");
  $("voiceInput").focus();
  return;
 }
 const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
 const recognition=new Recognition();
 voice.recognition=recognition;
 recognition.lang="cs-CZ";
 recognition.interimResults=true;
 recognition.continuous=false;
 recognition.maxAlternatives=1;
 let finalText="";
 recognition.onstart=()=>{
  voice.listening=true;
  voiceUi("listening",confirmOnly?"Poslouchám – ano, nebo ne?":"Poslouchám…","Řekni příkaz…","");
  clearTimeout(voice.timeout);
  voice.timeout=setTimeout(()=>{try{recognition.stop()}catch{/* noop */}},12000);
 };
 recognition.onresult=event=>{
  let interim="";
  for(const result of event.results){
   if(result.isFinal)finalText+=result[0].transcript;
   else interim+=result[0].transcript;
  }
  const shown=(finalText||interim).trim();
  if(shown)voiceUi("listening",undefined,`„${shown}“`);
 };
 recognition.onerror=event=>{
  const messages={
   "not-allowed":"Mikrofon není povolený. Povol ho pro Bluefy/Safari v nastavení, nebo příkaz napiš níže.",
   "service-not-allowed":"Rozpoznávání řeči tu není povolené. Příkaz napiš, nebo nadiktuj klávesnicí.",
   "no-speech":"Nic jsem neslyšel. Klepni na mikrofon a zkus to znovu.",
   "audio-capture":"Mikrofon není dostupný. Příkaz napiš níže.",
   "network":"Rozpoznávání řeči potřebuje síť a ta teď není. Příkaz napiš níže.",
   "aborted":null,
  };
  const message=messages[event.error]??"Rozpoznávání řeči selhalo. Příkaz napiš níže.";
  voice.listening=false;voice.recognition=null;clearTimeout(voice.timeout);
  voiceUi("ready","Hlasové ovládání");
  if(message)voiceReply(message);
 };
 recognition.onend=()=>{
  clearTimeout(voice.timeout);
  const wasListening=voice.listening;
  voice.listening=false;
  if(voice.recognition===recognition)voice.recognition=null;
  voiceUi(voice.supported?"ready":"unsupported","Hlasové ovládání");
  if(wasListening&&finalText.trim())executeVoiceCommand(finalText.trim());
 };
 try{recognition.start()}catch(error){
  log("SpeechRecognition: "+error.message);
  voice.listening=false;voice.recognition=null;
  voiceReply("Rozpoznávání řeči se nepodařilo spustit. Příkaz napiš, nebo nadiktuj klávesnicí.");
  $("voiceInput").focus();
 }
}
$("voiceButton").addEventListener("click",()=>{
 if(voice.listening){stopVoiceListening();return}
 startVoiceListening();
});
$("voiceClose").addEventListener("click",()=>{
 stopVoiceListening();
 voice.pendingConfirm=null;$("voiceConfirm").hidden=true;
 voicePanelOpen(false);
});
$("voiceForm").addEventListener("submit",event=>{
 event.preventDefault();
 const text=$("voiceInput").value.trim();
 if(!text)return;
 $("voiceInput").value="";
 executeVoiceCommand(text);
});
$("voiceYes").addEventListener("click",()=>executeVoiceCommand("ano"));
$("voiceNo").addEventListener("click",()=>executeVoiceCommand("ne"));
if(!voice.supported){
 $("voiceButton").dataset.state="unsupported";
 $("voiceButton").title="Hlasové ovládání – rozpoznávání řeči tu není dostupné, klepnutím napsat příkaz";
}
// Exposed for a future LLM/MCP bridge and for automated tests: the same
// parser + tool registry the microphone button uses.
window.OBDSmartVoice={parse:parseVoiceCommand,execute:executeVoiceCommand,tools:voiceTools,snapshot:obdSnapshot};
// Portrait compass/microphone alignment, measured from the real gauge
// boxes and handed to CSS as custom properties (both controls are fixed
// and share the same variable, so they cannot drift apart): microphone
// (left) and compass (right) share one horizontal line through the
// middle of the gap between the gauges. Landscape positioning is pure
// CSS (compass absolute in the cockpit, microphone on its marked point)
// and is not driven from here.
function alignControls(){
 if(document.body.dataset.view!=="dashboard")return;
 if(!matchMedia("(orientation: portrait)").matches)return;
 const speed=document.querySelector(".speed-card .gauge")?.getBoundingClientRect();
 const rpm=document.querySelector(".rpm-card .gauge")?.getBoundingClientRect();
 const cockpit=document.querySelector(".cockpit")?.getBoundingClientRect();
 if(!speed||!rpm||!cockpit||!speed.height||!rpm.height||!cockpit.height)return;
 const root=document.documentElement.style;
 const gapCenter=(speed.bottom+rpm.top)/2;
 root.setProperty("--portrait-gap-center",gapCenter+"px");
 root.setProperty("--portrait-compass-right",Math.max(2,innerWidth-cockpit.right+2)+"px");
}
let alignQueued=false;
function scheduleAlign(){
 if(alignQueued)return;
 alignQueued=true;
 requestAnimationFrame(()=>{alignQueued=false;alignControls();requestAnimationFrame(alignControls)});
}
// Align synchronously first (no visible jump), then keep re-measuring
// whenever the layout can settle or change: load, fonts, resize,
// rotation (iOS reports the old size first, hence the delayed retries),
// Safari toolbar (visualViewport), returning to the page/dashboard and
// compass state changes.
alignControls();
scheduleAlign();
window.addEventListener("load",()=>{scheduleAlign();setTimeout(scheduleAlign,250)});
document.fonts?.ready?.then(scheduleAlign).catch(()=>{});
window.addEventListener("resize",scheduleAlign);
window.addEventListener("orientationchange",()=>{scheduleAlign();setTimeout(scheduleAlign,120);setTimeout(scheduleAlign,350)});
window.visualViewport?.addEventListener("resize",scheduleAlign);
window.addEventListener("pageshow",scheduleAlign);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)scheduleAlign()});
if(window.ResizeObserver){
 const alignObserver=new ResizeObserver(scheduleAlign);
 for(const el of document.querySelectorAll(".cockpit,.speed-card,.rpm-card"))alignObserver.observe(el);
}
if(window.MutationObserver){
 const compassButton=document.getElementById("compassButton");
 if(compassButton)new MutationObserver(scheduleAlign)
  .observe(compassButton,{attributes:true,attributeFilter:["data-state","data-source"]});
}
function setView(id){
 document.body.dataset.view=id;
 document.querySelectorAll(".view").forEach(v=>v.classList.toggle("active",v.id===id));
 document.querySelectorAll(".bottom-nav button").forEach(b=>b.classList.toggle("selected",b.dataset.view===id));
 if(id==="diagnostics")renderLive();
 if(id==="dashboard"){alignControls();scheduleAlign()}
 // Dashboard keeps the display awake; other sections restore normal auto-dimming.
 void setScreenDim(id==="dashboard");
}
document.querySelectorAll(".bottom-nav button").forEach(b=>b.addEventListener("click",()=>setView(b.dataset.view)));
if(!document.getElementById("dataFreshness")){const freshness=document.createElement("span");freshness.id="dataFreshness";freshness.className="data-freshness";freshness.textContent="OBD odpojeno";document.querySelector(".topbar").append(freshness)}clock();setInterval(clock,10000);setInterval(updateFreshness,1000);render();renderLive();supportStatus();void setScreenDim(document.querySelector(".view.active")?.id==="dashboard");updateFreshness();renderCompass(true);if(demoMode){
 Object.assign(values,{rpm:3000,speed:80,coolant:85,intake:24,fuelRate:5.44,voltage:14.2,load:32,fuel:100});
 averageSamples.push(6.2,6.2);lastDataAt=Date.now();
 renderCompass(true);$("bleLabel").textContent="BLE";$("bleState").textContent="demo";$("bleButton").classList.add("connected");
 const el=document.getElementById("dataFreshness");if(el){el.textContent="Demo režim";el.dataset.state="online"}
 render();renderLive();
}
void restoreTripBackup();
if("serviceWorker"in navigator)navigator.serviceWorker.register("./sw.js").catch(e=>log("Service worker: "+e.message));
