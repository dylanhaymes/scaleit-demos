import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {dealTray, fitsAnywhere, N} from '../js/difficulty.js';
const read = path => fs.readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=read('index.html'), css=read('style.css'), js=read('js/main.js');
const slice=(a,b)=>js.slice(js.indexOf(a),js.indexOf(b,js.indexOf(a)));
const ids=['boards','store','skins','missions','stats','account','settings','rules','menu','over','invite','pu-first'];
test('every dismissible sheet has one labelled header X before its scroll body',()=>{
  const tags=[...html.matchAll(/<div id="([^"]+)" class="overlay[^"]*">/g)];
  assert.deepEqual(tags.map(t=>t[1]).sort(),[...ids,'title','ad'].sort());
  for(const [i,t] of tags.entries()){
    const part=html.slice(t.index,tags[i+1]?.index);
    const count=(part.match(/class="panel-x"/g)||[]).length;
    assert.equal(count,ids.includes(t[1])?1:0,t[1]);
    if(count) assert.match(part,/sheet-head">[\s\S]*?class="panel-x"[^>]+aria-label="[^"]+">×<\/button>[\s\S]*?sheet-body">/);
  }
  assert.doesNotMatch(html,/>\s*Done\s*</i);
  assert.match(html,/id="tut-skip".*× Skip/);
  assert.match(css,/#ad-close:enabled::after\{content:" ×"/);
});
test('new close controls delegate once to the original action',()=>{
  const calls=[], controls={};
  const $=id=>controls[id]??={click:()=>calls.push(id)};
  vm.runInNewContext(slice('for (const [id, action] of Object.entries({ menu:',"document.addEventListener('keydown'"),{$});
  for(const id of ['menu','over','invite','pu-first']) $('x-'+id).onclick();
  assert.deepEqual(calls,['btn-resume','btn-home','btn-invite-decline','btn-pu-first']);
});
test('bounded flower work, independent from the glow, no animation scheduler',()=>{
  const tpl=html.match(/<template id="bloom">([\s\S]*?)<\/template>/)[1];
  assert.ok((tpl.match(/<(?:i|b|span)\b/g)||[]).length<=16);
  assert.doesNotMatch(slice('const buddy =','function syncVisibility'),/requestAnimationFrame|setInterval/);
  assert.match(css,/span\.bloom\{transform-origin/);
  assert.match(css,/body\.reduced-motion \*/);
  assert.match(css,/body\.away \*/);
  assert.match(css,/body:has\(\.overlay.show\) #app \*/);
  assert.match(css,/@media\(prefers-reduced-motion:reduce\)/);
});
test('real draw loop sends the helper glyph to the game context inside its slot',()=>{
  const board=['#######.','########','########','########','########','........','........','........'].map(r=>[...r].map(c=>c==='#'?1:null));
  const noop=()=>{}, marks=[];
  const g={save:noop,restore:noop,clearRect:noop,beginPath:noop,arc:noop,stroke:noop,fill:noop,drawImage:noop,fillText:(...args)=>marks.push(args)};
  const L={},S={board},Sprites={star:()=>({})};
  const draw=vm.runInNewContext(slice('function trayCellFor','// ---------- Placement')+slice('function draw(t)','const easeOut =')+'\ndraw',{
    g,N,L,S,Sprites,drag:null,fx:{squash:[],placedFlash:[],clearing:[],trayIn:1,popups:[],particles:[],rings:[],beams:[]},
    Tutorial:{active:false},fitsAnywhere,reducedMotion:()=>false,easeOut:x=>x,setShakeOffset:noop,pieceAt:noop,block:noop
  });
  for(const size of [242,360,520]) for(const ready of [true,false]) for(const random of [.01,.5,.99]){
    Object.assign(L,{cell:size/8,slotW:size/3,trayX:15,trayY:size+26,trayH:size*.31});
    Sprites.ready=ready;
    S.tray=dealTray({board,placed:0,helperAvailable:true},()=>random).tray;
    const slot=S.tray.findIndex(p=>p.helper);
    marks.length=0;
    draw(.7);
    assert.equal(marks.length,1);
    const [[glyph,x,y]]=marks;
    assert.equal(glyph,'✦');
    assert.ok(x>L.trayX+slot*L.slotW && x<L.trayX+(slot+1)*L.slotW);
    assert.ok(y>L.trayY && y<L.trayY+L.trayH);
  }
});

test('burst budget is enforced even with overlapping clears, motion off emits nothing',()=>{
  const fx={particles:[]};
  let reduce=false;
  const {burst,jackpotBurst}=vm.runInNewContext(slice('function burst(','function popup(')+'\n({burst,jackpotBurst})',{
    fx,L:{bx:0,by:0,size:360},reducedMotion:()=>reduce
  });
  for(let i=0;i<64;i++)burst(0,0,'#fff');
  assert.equal(fx.particles.length,144);
  jackpotBurst();jackpotBurst();
  assert.equal(fx.particles.length,192);
  reduce=true;
  fx.particles.length=0;
  burst(0,0,'#fff');jackpotBurst();
  assert.equal(fx.particles.length,0);
});

test('existing mock ad action remains disabled until the provider enables Skip',async()=>{
  const ads=read('js/ads.js');
  const elements={'ad-close':{},'ad-count':{},ad:{classList:new Set()}};
  elements.ad.classList.remove=elements.ad.classList.delete;
  let tick;
  const provider=vm.runInNewContext(ads.slice(ads.indexOf('const MockProvider'),ads.indexOf('interstitialSeconds: 3,')+'interstitialSeconds: 3,'.length)+'};MockProvider',{
    $:id=>elements[id],setInterval(fn){tick=fn},clearInterval(){}
  });
  const promise=provider.showInterstitial(), button=elements['ad-close'];
  assert.equal(button.disabled,true);
  assert.equal(button.textContent,'Skip');
  tick();assert.equal(button.disabled,true);
  tick();assert.equal(button.disabled,false);
  assert.equal(button.textContent,'Skip');
  tick();assert.equal(button.textContent,'Close');
  button.onclick();
  assert.ok((await promise).shown);
  assert.equal(elements.ad.classList.has('show'),false);
});
test('wordmark and banner gradients are continuous, digit gloss reaches transparent',()=>{
  for(const id of ['logoGrad','bannerGrad']){
    const stops=[...html.split('id="'+id+'"')[1].split('</linearGradient>')[0].matchAll(/offset="(\d+)%"/g)].map(m=>Number(m[1]));
    assert.ok(stops.length>=8 && stops.every((v,i)=>i===0||v>stops[i-1]));
  }
  assert.match(html,/id="banner-text"[^>]*paint-order="stroke"/);
  const sprites=read('js/sprites.js');
  assert.match(sprites,/c\.fillStyle = sg;\s*(?:\/\/[^\n]*\s*)?c\.fillRect\(0, 0, cv.width, cv.height\)/);
});

test('one frame loop, cancelled on pause, provider overlay or background and resumed once',()=>{
  const layers=new Set(['title']), queue=new Map(), document={hidden:false};
  let nextId=0;
  const sync=vm.runInNewContext(slice('const covers =','function update(dt)')+'\nsyncFrames',{
    $:id=>({classList:{contains:()=>layers.has(id)}}),document,performance,
    requestAnimationFrame:fn=>{queue.set(++nextId,fn);return nextId},
    cancelAnimationFrame:id=>queue.delete(id),draw(){},update(){}
  });
  sync();assert.equal(queue.size,0);
  layers.clear();sync();sync();assert.equal(queue.size,1);
  for(const id of ['menu','settings','ad','over']){
    layers.add(id);sync();assert.equal(queue.size,0);
    layers.clear();sync();assert.equal(queue.size,1);
  }
  document.hidden=true;sync();assert.equal(queue.size,0);
  document.hidden=false;sync();sync();assert.equal(queue.size,1);
});
