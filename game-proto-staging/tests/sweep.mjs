import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import * as skins from '../js/cosmetics.js';
import { RULES_TEXT } from '../js/difficulty.js';

test('legacy cosmetics survive independent line badges and favorites', () => {
  let raw = JSON.stringify({ selected:'classic-candy', favorites:['classic-candy'], owned:['supporter'] });
  globalThis.localStorage = {getItem:()=>raw, setItem:(_,v)=>{raw=v}};
  const rank = () => skins.masteryFor(skins.loadCosmetics(),'classic-candy').rank;
  assert.equal(rank(),0);
  for (const [lines,expected] of [[4,0],[2,1],[19,2],[75,3],[1,3]]) {
    skins.recordSkinLines(lines);
    assert.equal(rank(),expected);
  }
  skins.setSelectedPack('gold-star');
  skins.recordSkinLines(2);
  skins.toggleFavorite('classic-candy',{});
  assert.deepEqual(skins.loadCosmetics().owned,['supporter']);
  assert.equal(rank(),3);
  assert.equal(skins.masteryFor(skins.loadCosmetics(),'gold-star').lines,2);
  raw = '{bad';
  skins.recordSkinLines(1);
  assert.equal(raw,'{bad');
});
test('rules describe helper limits and cosmetic milestones',()=>{
  const rules = RULES_TEXT.join(' ');
  for(const word of ['300','45%','when possible','100 lines','never expire']) assert.ok(rules.includes(word),word);
});
test('worker bypasses private URLs and keeps unrelated caches', async ()=>{
  const events={}, deleted=[], saved=[];
  const origin='https://game.invalid';
  vm.runInNewContext(fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'), {
    URL, self:{registration:{scope:origin+'/game/'},addEventListener:(k,f)=>events[k]=f,clients:{claim(){}}},
    caches:{keys:async()=>['other','clearbloom-v18'],delete:k=>deleted.push(k),open:async()=>({put:r=>saved.push(r.url)})},
    fetch:async r=>({ok:!r.fail,clone(){return {}}})
  });
  let pending;
  events.activate({waitUntil:p=>pending=p});
  await pending;
  assert.deepEqual(deleted,['clearbloom-v18']);
  for(const path of ['https://photo.invalid/avatar','/__/auth/handler','/game/?friend=test','/game/private','/game/js/main.js?x=1']){
    events.fetch({request:{method:'GET',url:new URL(path,origin).href},respondWith(){assert.fail(path)}});
  }
  for(const fail of [true,false]){
    pending=null;
    events.fetch({request:{method:'GET',url:origin+'/game/js/main.js',fail},respondWith:p=>pending=p});
    assert.ok(pending);
    await pending;
  }
  assert.deepEqual(saved,[origin+'/game/js/main.js']);
});

import {N, dealTray, fitsAnywhere, helperEligible, POWERUPS} from '../js/difficulty.js';
import {SHAPES} from '../js/pieces.js';
test('forced misses and marked helpers keep a fitting piece across all ramp levels',()=>{
  assert.equal(N,8);
  assert.equal(helperEligible([0,0],299),false);
  assert.equal(helperEligible([149,149],300),true);
  assert.equal(helperEligible([150,149],300),false);
  for (let gap=0;gap<64;gap++){
    const board=Array.from({length:N},(_,r)=>Array.from({length:N},(_,c)=>r*N+c===gap?null:1));
    assert.ok(SHAPES.some(s=>fitsAnywhere(board,s)));
    for(const variant of ['relaxed','spicy']) for(const helperAvailable of [false,true]){
      const {tray,helperUsed}=dealTray({board,variant,placed:(gap%11)*15,helperAvailable},()=>0.99999);
      assert.equal(tray.length,3);
      assert.ok(tray.some(p=>fitsAnywhere(board,p.shape)));
      assert.equal(helperUsed,helperAvailable);
      assert.equal(tray.filter(p=>p.helper).length,Number(helperAvailable));
    }
  }
});
test('simulator uses only a star on timeout, never offers revives and reports independent medians',async()=>{
  const sim=await import('./sim1.mjs');
  const charges={star:1,sweep:1,bomb:1,reshuffle:0};
  assert.equal(sim.saveTimeout(charges),POWERUPS.timeStarSeconds);
  assert.equal(sim.saveTimeout(charges),0);
  assert.deepEqual(charges,{star:0,sweep:1,bomb:1,reshuffle:0});
  assert.equal(sim.median([{n:2},{n:1},{n:3},{n:4}],'n'),2.5);
  assert.ok(!('reviveOffered' in sim.playGame(12345,'spicy')));
});

import {safeSharedPhotoURL, ACCOUNT_DATA_KEYS} from '../js/accounts.js';
import {Ads, INTERSTITIAL_EVERY, INTERSTITIAL_MIN_GAP_MS} from '../js/ads.js';
test('cosmetic progress is covered by deletion and shared photos filter private URLs',()=>{
  assert.ok(ACCOUNT_DATA_KEYS.includes('gb_cosmetics'));
  const photo='https://lh3.googleusercontent.com/a/avatar';
  assert.equal(safeSharedPhotoURL(photo),photo);
  for(const url of [photo+'?private=1',photo+'#fragment','https://graph.facebook.com/avatar','https://example.invalid/avatar']){
    assert.equal(safeSharedPhotoURL(url),'');
  }
});
test('ad pacing stays independent, first game protected, exact cooldown and roll boundary',async t=>{
  assert.equal(INTERSTITIAL_EVERY,3);
  assert.equal(INTERSTITIAL_MIN_GAP_MS,120000);
  assert.doesNotMatch(fs.readFileSync(new URL('../js/difficulty.js',import.meta.url),'utf8'),/from\s+['"].*ads\.js/);
  const shown=[];
  t.mock.method(Ads,'showInterstitial',async where=>shown.push(where));
  t.mock.method(Date,'now',()=>200000);
  const roll=t.mock.method(Math,'random',()=>0);
  assert.equal(await Ads.maybeInterstitialAtGameEnd(1),false);
  Ads._lastInterstitial=80001;
  assert.equal(await Ads.maybeInterstitialAtGameEnd(2),false);
  Ads._lastInterstitial=80000;
  assert.equal(await Ads.maybeInterstitialAtGameEnd(3),true);
  roll.mock.mockImplementation(()=>1/3);
  assert.equal(await Ads.maybeInterstitialAtGameEnd(4),false);
  assert.deepEqual(shown,['game_end']);
  Ads._lastInterstitial=0;
});
test('picker renders both lists from one snapshot, reuses previews and labels each action',()=>{
  const source=fs.readFileSync(new URL('../js/main.js',import.meta.url),'utf8');
  const cards=source.slice(source.indexOf('const skinPreviews'),source.indexOf('function openSkins'));
  const elements={'skins-list':{},'skins-fav':{contains:()=>false}};
  let renders=0, reads=0;
  const render=vm.runInNewContext(cards+'\nrenderSkins',{
    ...skins, document:{activeElement:null}, store:{xp:100}, $:id=>elements[id], escapeHtml:String,
    unlockContext:()=>({playerLevel:2,owned:[]}),
    loadCosmetics:()=>{reads++;return {selected:'classic-candy',favorites:['classic-candy'],linesBySkin:{'classic-candy':25}}},
    Sprites:{packPreview:()=>String(++renders)}
  });
  render(); render();
  assert.equal(renders,10);
  assert.equal(reads,2);
  const all=elements['skins-list'].innerHTML;
  assert.match(all,/aria-label="Use Gold Star Stickers"/);
  assert.match(all,/aria-pressed="true" aria-label="Remove from favorites · Classic Candy"/);
  assert.equal((all.match(/class="mastery /g)||[]).length,2);
  assert.match(elements['skins-fav'].innerHTML,/Bud.*25 \/ 100 lines/);
});

import * as scoring from '../js/scoring.js';
import * as difficulty from '../js/difficulty.js';
test('real placement path credits only valid non-tutorial clears and preserves score and time',()=>{
  // Run the game functions with rendering, audio and save callbacks stubbed.
  const source=fs.readFileSync(new URL('../js/main.js',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('function place(slot'),source.indexOf('// ---------- Power-ups (earned'));
  const noop=()=>{};
  for(const active of [true,false]){
    let raw=JSON.stringify({linesBySkin:{'classic-candy':4}});
    globalThis.localStorage={getItem:()=>raw,setItem:(_,s)=>{raw=s}};
    const board=Array.from({length:8},()=>Array(8).fill(null));
    board[0].fill(1,0,7);
    board[1][0]=1;
    const S={board,tray:[0,0,0].map(()=>({shape:SHAPES[0],color:1})),placed:0,level:1,score:0,combo:0,maxCombo:0,lines:0,timeLeft:120};
    const place=vm.runInNewContext(body+'\nplace',{
      ...scoring,...difficulty,recordSkinLines:skins.recordSkinLines,S,
      reactBloom:noop,Tutorial:{active,onPlaced:noop},fx:{placedFlash:[],squash:[],clearing:[]},
      L:{},window:{innerWidth:390},Sfx:{clear:noop,place:noop},Analytics:{log:noop},
      Haptics:{medium:noop,light:noop},$:()=>({classList:{add:noop}}),setTimeout:noop,
      renderCombo:noop,modeBest:()=>1000,renderLevel:noop,renderPowerups:noop,
      checkGameOver:noop,saveGame:noop,popup:noop,burst:noop,renderTimerBar:noop,setBoardGlow:noop
    });
    assert.equal(place(0,0,0),false);
    assert.equal(place(0,0,7),true);
    assert.deepEqual([S.lines,S.score,S.timeLeft],[1,81,126]);
    assert.equal(place(1,3,4),true);
    assert.equal(skins.masteryFor(skins.loadCosmetics(),'classic-candy').lines,active?4:5);
  }
});
test('privacy distinguishes local mastery, account fields and random ad eligibility',()=>{
  const text=fs.readFileSync(new URL('../privacy.html',import.meta.url),'utf8');
  assert.doesNotMatch(text,/never more than one in three/);
  for(const phrase of ['one-in-three chance','120 seconds','skin mastery','Google, Facebook or email','signed-in players']) assert.ok(text.includes(phrase),phrase);
});
