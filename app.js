const $ = id => document.getElementById(id);
const screen = $("screen");
const album = $("album");
const video = $("video");
const camera = $("camera");
const overlay = $("overlay");

const ctx = camera.getContext("2d", { alpha: false });
const fx = overlay.getContext("2d");

// 表示は600×720、マーカー解析は同じ画角の300×360。
const W = 600, H = 720;
const AW = 300, AH = 360;
const analysis = document.createElement("canvas");
analysis.width = AW;
analysis.height = AH;
const ac = analysis.getContext("2d", { willReadFrequently: true });

const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MODEL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/" +
  "pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

const colors = {
  red:    ["赤", "あか",   "#e1393d"],
  blue:   ["青", "あお",   "#2d6fdc"],
  green:  ["緑", "みどり", "#2b9b4b"],
  yellow: ["黄", "きいろ", "#bc8d0a"]
};
const keys = Object.keys(colors);
const TOTAL = 6;
const COVER = 0.50;
const MIRROR = true;

let state = "HOME";
let stream = null, pose = null, audio = null;
let raf = 0, lastVideo = -1, lastPose = -Infinity, lastScan = -Infinity;
let lastFrameAt = -Infinity;
let boxes = {}, refs = {}, anchor = null, players = [];
let holdSince = null, progress = 0;
let number = 0, targets = [], previous = null, resumeNumber = 0;
let correctAt = 0, bits = [], shots = [], zoomIndex = 0;
let statusText = "", count = 0, errorText = "";
let runId = 0;

const btn = (action, label, cls = "") =>
  `<button type="button" class="${cls}" data-action="${action}">${label}</button>`;
const meter = '<div class="meter"><div id="bar"></div></div>';
const status = '<p id="status" class="small"></p>';
const card = () => `<div class="card colors">${
  targets.map(k => `<div class="color" style="color:${colors[k][2]}">
    <small>${colors[k][1]}</small>${colors[k][0]}</div>`).join("<b>と</b>")
}</div>`;

function render() {
  const inAlbum = state === "FINISH" || state === "ZOOM";
  album.hidden = !inAlbum;
  $("info").hidden = inAlbum;
  $("cameraPanel").hidden = inAlbum;

  if (state === "FINISH") {
    album.innerHTML = `<h1 class="green">全問正解！</h1>
      <div class="photos">${shots.map((s, i) =>
        `<figure><figcaption>${s.n}もんめ</figcaption>
         <button data-action="zoom-${i}" aria-label="${s.n}問目の写真を拡大">
         <img src="${s.url}" alt="${s.n}問目の記念写真"></button></figure>`
      ).join("")}</div>
      <p>しゃしんを タップすると 大きくなるよ</p>
      ${btn("again", "せんせいに ほうこくする")}`;
    return;
  }
  if (state === "ZOOM") {
    const s = shots[zoomIndex];
    album.innerHTML = `<img class="zoomPhoto" src="${s.url}" alt="記念写真">
      <div class="actions">
      ${btn("back", "もどる")}
      <a class="download" href="${s.url}" download="color-touch-${s.n}.jpg">
      写真を保存</a></div>`;
    return;
  }

  let html = "";
  switch (state) {
    case "HOME":
      html = `<h1>色をタッチしよう！</h1>
        <div class="card"><p>ふたりで あそぶ 色のゲーム</p>
        <p class="small">iPadを横向きにして、台に固定してね</p></div>
        ${btn("boot", "カメラをつかう")}`;
      break;
    case "LOADING":
      html = `<h2>じゅんびしているよ</h2>
        <p>カメラの使用を許可してね</p>
        <p class="small">はじめてのときは、姿勢モデルを読み込みます</p>`;
      break;
    case "ERROR":
      html = `<h2>準備ができませんでした</h2>
        <p id="error" class="small"></p>${btn("boot", "もういちど試す")}`;
      break;
    case "START":
      html = `<h1>色をタッチしよう！</h1>
        <div class="card"><p>かたより 上で 手をあわせて</p>
        <h2 class="green">1びょう キープ！</h2></div>
        <p>ふたりとも カメラに うつってね</p>
        ${btn("cal", "うまくできないときは ここをタップ")}${meter}`;
      break;
    case "CAL":
      html = `<h2>マーカーの じどうとうろく</h2>
        <strong class="green big" id="count"></strong>
        <p>4色のマーカーから 手をはなしてね</p>${status}${meter}
        <p>そろったら ゲームが はじまるよ</p>`;
      break;
    case "PLAY":
      html = `<p class="small">${number} / ${TOTAL} もん</p>${card()}
        <p>${targets.length === 1 ? "プレイヤー①に つたえよう"
                                    : "ふたりで ひとり1まいずつ"}</p>
        <div class="instruction"><ruby>記号<rt>きごう</rt></ruby>を
        <ruby>両手<rt>りょうて</rt></ruby>で<br>かくしてね！</div>
        ${status}${meter}${btn("recal", "マーカーを とうろくしなおす", "minor")}`;
      break;
    case "CORRECT":
    case "NEXT":
      html = `<p class="small">${number} / ${TOTAL} もん</p>${card()}
        <h1 class="green big">せいかい！</h1><h2>できたね！</h2>
        ${state === "NEXT" ? btn("swap", "タップして 次のゲームへ！") : ""}`;
      break;
    case "SWAP":
      html = `<h1>こうたい！</h1><p>プレイヤー①と②を こうたいしてね</p>
        ${btn("next", "つぎのゲームを はじめる")}`;
      break;
  }
  screen.innerHTML = html;
  if ($("error")) $("error").textContent = errorText;
  updateUI();
}

function updateUI() {
  if ($("bar")) $("bar").style.width = `${progress * 100}%`;
  if ($("status")) $("status").textContent = statusText;
  if ($("count")) $("count").textContent = `${count} / 4`;
}

function enter(s) {
  state = s;
  holdSince = null;
  progress = 0;
  statusText = "";
  fx.clearRect(0, 0, W, H);
  render();
}

function held(valid, now, ms) {
  if (!valid) {
    holdSince = null;
    progress = 0;
    return false;
  }
  if (holdSince === null) holdSince = now;
  progress = Math.min(1, (now - holdSince) / ms);
  return progress >= 1;
}

function release() {
  cancelAnimationFrame(raf);
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  video.srcObject = null;
  if (pose) pose.close();
  pose = null;
}

function fail(e) {
  release();
  const messages = {
    NotAllowedError: "カメラが許可されていません。Safariのサイト設定で許可してください。",
    NotFoundError: "使用できるカメラが見つかりません。",
    NotReadableError: "カメラを開けません。他のカメラアプリを閉じてください。"
  };
  errorText = messages[e.name] || (e.message || String(e));
  enter("ERROR");
}

async function boot() {
  const id = ++runId;
  enter("LOADING");
  try {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw Error("カメラを使うには、HTTPSのURLをSafariで開いてください。");

    // 効果音は最初のボタン操作の中で有効化。
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (Audio) {
      try {
        audio ??= new Audio();
        await audio.resume();
      } catch { /* 音が使えない場合もゲームは継続 */ }
    }

    const s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24, max: 30 }
      }
    });
    if (id !== runId) { s.getTracks().forEach(t => t.stop()); return; }
    stream = s;
    video.srcObject = stream;
    await video.play();

    const { FilesetResolver, PoseLandmarker } =
      await import(`${MP}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const options = {
      baseOptions: { modelAssetPath: MODEL, delegate: "GPU" },
      runningMode: "VIDEO",
      numPoses: 2,
      minPoseDetectionConfidence: 0.35,
      minPosePresenceConfidence: 0.35,
      minTrackingConfidence: 0.4
    };
    let model;
    try {
      model = await PoseLandmarker.createFromOptions(files, options);
    } catch {
      options.baseOptions.delegate = "CPU";
      model = await PoseLandmarker.createFromOptions(files, options);
    }
    if (id !== runId) { model.close(); return; }
    pose = model;
    shots = [];
    previous = null;
    resumeNumber = 0;
    lastVideo = -1;
    lastPose = lastFrameAt = -Infinity;
    enter("START");
    raf = requestAnimationFrame(loop);
  } catch (e) {
    if (id === runId) fail(e);
  }
}

function drawCamera() {
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(W / vw, H / vh);
  const sw = W / scale, sh = H / scale;
  ctx.save();
  if (MIRROR) { ctx.translate(W, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, (vw-sw)/2, (vh-sh)/2, sw, sh, 0, 0, W, H);
  ctx.restore();
}

function pixels() {
  ac.drawImage(camera, 0, 0, AW, AH);
  return ac.getImageData(0, 0, AW, AH).data;
}

// ---------- マーカー検出 ----------
// 明度・彩度・色相を一度求める。色相は0～360度。
function channels(data) {
  const n = AW * AH;
  const gray = new Uint8Array(n);
  const sat = new Uint8Array(n);
  const color = new Uint8Array(n);
  for (let i=0, j=0; i<n; i++, j+=4) {
    const r=data[j], g=data[j+1], b=data[j+2];
    gray[i] = (77*r + 150*g + 29*b) >> 8;
    const hi=Math.max(r,g,b), lo=Math.min(r,g,b), diff=hi-lo;
    sat[i] = hi ? 255*diff/hi : 0;
    if (sat[i]<45 || hi<42 || !diff) continue;
    let h = hi===r ? (g-b)/diff : hi===g ? 2+(b-r)/diff : 4+(r-g)/diff;
    h = (h*60+360)%360;
    color[i] = h<=28 || h>=320 ? 1 : h<=78 ? 4 :
               h<=178 ? 3 : h<=290 ? 2 : 0;
  }
  return {gray, sat, color};
}
function overlap(a,b) {
  const w=Math.max(0, Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x));
  const h=Math.max(0, Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  return w*h/Math.min(a.w*a.h,b.w*b.h);
}

function markers(ch) {
  const {gray,sat,color} = ch;
  const n=gray.length, queue=new Int32Array(n);
  const options=Object.fromEntries(keys.map(k=>[k,[]]));
  for (const th of [65,90,115]) {
    const dark=Uint8Array.from(gray,(v,i)=>v<=th && sat[i]<=135 ? 1 : 0);
    for (let seed=0; seed<n; seed++) {
      if (!dark[seed]) continue;
      let head=0, tail=1, x0=AW, x1=0, y0=AH, y1=0;
      queue[0]=seed; dark[seed]=0;
      while (head<tail) {
        const p=queue[head++], x=p%AW, y=(p/AW)|0;
        x0=Math.min(x0,x); x1=Math.max(x1,x);
        y0=Math.min(y0,y); y1=Math.max(y1,y);
        if (x && dark[p-1]) { dark[p-1]=0; queue[tail++]=p-1; }
        if (x+1<AW && dark[p+1]) { dark[p+1]=0; queue[tail++]=p+1; }
        if (y && dark[p-AW]) { dark[p-AW]=0; queue[tail++]=p-AW; }
        if (y+1<AH && dark[p+AW]) { dark[p+AW]=0; queue[tail++]=p+AW; }
      }
      const w=x1-x0+1, h=y1-y0+1, area=w*h;
      if (Math.min(w,h)<8 || w/h<.65 || w/h>1.55 ||
          area>n*.10 || tail<area*.16) continue;
      const dx=Math.max(2,Math.round(w*.32));
      const dy=Math.max(2,Math.round(h*.32));
      if (x0<dx || x1+dx>=AW || y0<dy || y1+dy>=AH) continue;

      let white=0;
      const edges=[0,0,0,0];
      for (let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) {
        const p=y*AW+x;
        if(gray[p]>=th+30 && sat[p]<120) white++;
        if(gray[p]<=th+12) {
          if(y===y0) edges[0]++;
          if(y===y1) edges[1]++;
          if(x===x0) edges[2]++;
          if(x===x1) edges[3]++;
        }
      }
      if(white/area<.10 || white/area>.72 ||
         Math.min(edges[0]/w,edges[1]/w,edges[2]/h,edges[3]/h)<.40) continue;

      const mx=Math.floor(w*.20), my=Math.floor(h*.20);
      const strips=[
        [x0+mx,y0-dy,x1-mx,y0-1], [x0+mx,y1+1,x1-mx,y1+dy],
        [x0-dx,y0+my,x0-1,y1-my], [x1+1,y0+my,x1+dx,y1-my]
      ];
      const shares=strips.map(([a,b,c,d])=>{
        const votes=[0,0,0,0,0];
        for(let y=b;y<=d;y++) for(let x=a;x<=c;x++) votes[color[y*AW+x]]++;
        return votes.map(v=>v/((c-a+1)*(d-b+1)));
      });
      keys.forEach((k,i)=>{
        const v=shares.map(s=>s[i+1]);
        const score=v.reduce((a,b)=>a+b,0)/4;
        if(Math.min(...v)>=.40 && score>=.60)
          options[k].push({x:x0,y:y0,w,h,score});
      });
    }
  }
  const out={};
  for(const k of keys) {
    const unique=[];
    for(const b of options[k].sort((a,b)=>b.score-a.score))
      if(!unique.some(u=>overlap(b,u)>=.65)) unique.push(b);
    if(unique.length===1) out[k]=unique[0];
  }
  return out;
}

function patch(data,b) {
  const size=32, a=new Uint8Array(size*size);
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const px=b.x+Math.floor((x+.5)*b.w/size);
    const py=b.y+Math.floor((y+.5)*b.h/size);
    const i=4*(py*AW+px);
    a[y*size+x]=(77*data[i]+150*data[i+1]+29*data[i+2])>>8;
  }
  return a;
}

function calibrate(now) {
  const data=pixels();
  boxes=markers(channels(data));
  count=Object.keys(boxes).length;
  if(count!==4) {
    anchor=null; held(false,now,1000);
    statusText="さがしている色：" +
      keys.filter(k=>!boxes[k]).map(k=>colors[k][0]).join("・");
    return;
  }
  const fresh={};
  for(const k of keys) {
    const a=patch(data,boxes[k]), sorted=a.slice().sort();
    const lo=sorted[153], hi=sorted[870];
    if(hi-lo<30) {
      anchor=null; held(false,now,1000);
      statusText="白黒のもようを はっきり うつしてね";
      return;
    }
    fresh[k]={a,mid:(lo+hi)/2};
  }
  const moved=!anchor || keys.some(k=>{
    const a=anchor[k], b=boxes[k];
    const tol=Math.max(2,.15*Math.min(a.w,a.h));
    return Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y),
      Math.abs(a.x+a.w-b.x-b.w),Math.abs(a.y+a.h-b.y-b.h))>tol;
  });
  if(moved) { anchor=boxes; holdSince=null; }
  statusText="4まい みつけたよ！ そのまま まってね";
  if(held(true,now,1000)) {
    refs=fresh;
    if(resumeNumber) {
      resumeNumber=0; enter("PLAY"); // 同じ問題で再開
    } else question(1);
  }
}

function covered(data,k) {
  const {a,mid}=refs[k], current=patch(data,boxes[k]);
  let black=0, changed=0;
  for(let i=0;i<a.length;i++) if(a[i]<=mid-10) {
    black++;
    if(current[i]-a[i]>=30) changed++;
  }
  return black ? changed/black : 0;
}

// ---------- 2人の姿勢と手 ----------
// 座標を解析用キャンバスとそろえる。左右反転は二重に行わない。
function detect(now) {
  const result=pose.detectForVideo(camera,now);
  return result.landmarks.flatMap(lm=>{
    function pt(i,t=.25) {
      const p=lm[i];
      return p && p.x>=0 && p.x<1 && p.y>=0 && p.y<1 &&
        (p.visibility??1)>=t && (p.presence??1)>=t
        ? [p.x*AW,p.y*AH] : null;
    }
    const a=pt(11,.30), b=pt(12,.30);
    if(!a || !b) return [];
    const hands=[];
    for(const [wi,ei,fi] of [[15,13,[17,19,21]],[16,14,[18,20,22]]]) {
      const wrist=pt(wi), fingers=fi.map(i=>pt(i)).filter(Boolean);
      if(wrist) hands.push([...fingers,wrist]);
      else if(fingers.length>=2 && pt(ei)) hands.push(fingers);
    }
    return [{x:(a[0]+b[0])/2,y:(a[1]+b[1])/2,hands}];
  }).sort((a,b)=>a.x-b.x);
}

function distinct() {
  return players.length===2 &&
    Math.hypot(players[0].x-players[1].x,players[0].y-players[1].y)>=27.5;
}
function highFive() {
  if(!distinct()) return false;
  const [l,r]=players, gap=r.x-l.x, rise=Math.max(9,gap*.08);
  const raised=p=>p.hands.flat().filter(([x,y])=>
    x>=l.x+gap*.15 && x<=r.x-gap*.15 && y<=p.y-rise);
  return raised(l).some(a=>raised(r).some(b=>Math.hypot(a[0]-b[0],a[1]-b[1])<=15));
}
function handDist(hand,b) {
  const dist=([x,y])=>Math.hypot(
    Math.max(b.x-x,0,x-b.x-b.w), Math.max(b.y-y,0,y-b.y-b.h));
  let best=Math.min(...hand.map(dist));
  const wrist=hand[hand.length-1];
  for(const p of hand.slice(0,-1)) for(const t of [.25,.5,.75])
    best=Math.min(best,dist([p[0]+t*(wrist[0]-p[0]),p[1]+t*(wrist[1]-p[1])]));
  return best;
}
function candidates(k) {
  const b=boxes[k], margin=Math.max(9,Math.min(16,.3*Math.min(b.w,b.h)));
  return players.flatMap((p,i)=>p.hands.some(hand=>{
    const d=handDist(hand,b);
    return d<=margin && keys.every(j=>j===k || handDist(hand,boxes[j])>d);
  }) ? [i] : []);
}

// ---------- 出題・正解音・記念写真 ----------
function startCal(retry=false) {
  resumeNumber=retry ? number : 0;
  boxes={}; refs={}; anchor=null; count=0;
  lastScan=-Infinity;
  enter("CAL");
}
const pick=a=>a[Math.floor(Math.random()*a.length)];
function question(n) {
  number=n;
  if(n===3 || n===6) {
    const first=pick(keys);
    targets=[first,pick(keys.filter(k=>k!==first))];
  } else {
    previous=pick(keys.filter(k=>k!==previous));
    targets=[previous];
  }
  enter("PLAY");
}
function chime() {
  if(!audio || audio.state!=="running") return;
  for(const [dt,hz] of [[0,1046.5],[.17,784],[.48,1046.5],[.65,784]]) {
    const t=audio.currentTime+dt;
    const o=audio.createOscillator(), g=audio.createGain();
    o.frequency.value=hz;
    g.gain.setValueAtTime(.0001,t);
    g.gain.exponentialRampToValueAtTime(.16,t+.01);
    g.gain.exponentialRampToValueAtTime(.0001,t+.27);
    o.connect(g); g.connect(audio.destination);
    o.start(t); o.stop(t+.28);
  }
}
function confetti(t) {
  fx.clearRect(0,0,W,H);
  for(const p of bits) {
    const x=p.x+15*Math.sin(t*2+p.y), y=(p.y+p.v*t)%(H+24)-12;
    fx.fillStyle=p.c;
    fx.save(); fx.translate(x,y); fx.rotate(.25+t*.6);
    fx.fillRect(0,0,p.s,p.s*.7); fx.restore();
  }
}
function win(now) {
  correctAt=now;
  bits=Array.from({length:85},()=>({
    x:Math.random()*W,y:Math.random()*H,v:100+Math.random()*130,
    s:7+Math.random()*8,c:pick(["#ff6487","#ffc400","#46bfe9","#6bcd69","#b17ce5"])
  }));
  enter("CORRECT");
  chime();
  confetti(0);
  if(number===3 || number===6) {
    const photo=document.createElement("canvas");
    photo.width=W; photo.height=H;
    const p=photo.getContext("2d");
    p.drawImage(camera,0,0); p.drawImage(overlay,0,0);
    shots.push({n:number,url:photo.toDataURL("image/jpeg",.92)});
  }
}
function playFrame(now) {
  const data=pixels();
  const ids=targets.map(candidates);
  const okCover=targets.every(k=>covered(data,k)>=COVER);
  const solo=targets.length===1;
  const okHands=solo ? ids[0].length>0 :
    distinct() && ids[0].some(a=>ids[1].some(b=>a!==b));
  statusText=!solo && !distinct() ? "ふたりが うつるように ならんでね" :
    !solo && !okHands ? "ひとり 1まいずつ おおってね" :
    !okCover || !okHands ? "白黒のもようを おおってね" : "そのまま キープ！";
  if(held(okCover && okHands,now,700)) win(now);
}

function loop(now) {
  try {
    if(video.readyState>=2 && video.videoWidth && video.currentTime!==lastVideo) {
      lastVideo=video.currentTime;
      if(now-lastFrameAt>750) { holdSince=null; progress=0; anchor=null; }
      lastFrameAt=now;
      drawCamera();
      if(state==="CAL") {
        if(now-lastScan>=200) { lastScan=now; calibrate(now); }
        if(state==="CAL") {
          fx.clearRect(0,0,W,H);
          for(const [k,b] of Object.entries(boxes)) {
            fx.strokeStyle=colors[k][2]; fx.lineWidth=4;
            fx.strokeRect(2*b.x,2*b.y,2*b.w,2*b.h);
          }
        }
      } else if((state==="START" || state==="PLAY") && now-lastPose>=100) {
        lastPose=now;
        players=detect(now);
        if(state==="START") {
          if(held(highFive(),now,1000)) startCal();
        } else playFrame(now);
      }
    }
    if(state==="CORRECT" || state==="NEXT") {
      confetti((now-correctAt)/1000);
      if(state==="CORRECT" && now-correctAt>=2500) {
        if(number===TOTAL) {
          release(); // アルバム画面ではカメラを止める
          enter("FINISH");
          return;
        }
        if(number===3) enter("NEXT");
        else question(number+1);
      }
    }
    updateUI();
    raf=requestAnimationFrame(loop);
  } catch(e) { fail(e); }
}

document.addEventListener("click",e=>{
  const action=e.target.closest("[data-action]")?.dataset.action;
  if(!action) return;
  if(action==="boot" && ["HOME","ERROR"].includes(state)) boot();
  else if(action==="cal" && state==="START") startCal();
  else if(action==="recal" && state==="PLAY") startCal(true);
  else if(action==="swap" && state==="NEXT") enter("SWAP");
  else if(action==="next" && state==="SWAP") question(4);
  else if(action.startsWith("zoom-") && state==="FINISH") {
    zoomIndex=Number(action.split("-")[1]); enter("ZOOM");
  } else if(action==="back" && state==="ZOOM") enter("FINISH");
  else if(action==="again" && state==="FINISH") {
    shots=[]; enter("HOME");
  }
});
document.addEventListener("visibilitychange",()=>{
  holdSince=null; progress=0; anchor=null;
});
window.addEventListener("pagehide",()=>{
  runId++; release();
  if(state!=="FINISH" && state!=="ZOOM") enter("HOME");
});
render();
