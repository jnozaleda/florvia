// Compares places for a plant and says where it is. The place is kept on the plant, in the garden (placePlant in app.js): never add a
// plant or its details to the shared plan.
let fitGrid = null, fitRun = 0, fitPlants = [], fitKey = '';
const fitHome = {angle:.16,pitch:1.17,zoom:1.16,x:0,y:0};
let priorView=null;
const needText = {
  sun: tr`Pleno sol · 6 h o más`,
  partial: tr`Media sombra · de 3 a menos de 6 h`,
  shade: tr`Sombra · menos de 3 h`,
  sensitive: tr`Sensible al sol · hasta 1 h`
};
function plantNeed(p) {
  return p?.sunSensitive ? 'sensitive' : Object.hasOwn(needText,p?.sunNeed) ? p.sunNeed : '';
}
function setupPlantChoice() {
  const select = $('findPlant');
  const garden=readStore('mj_data',{});
  fitPlants = Array.isArray(garden?.plants) ? garden.plants.filter(p=>p?.name) : [];
  select.replaceChildren();
  select.add(new Option(fitPlants.length?tr`Elige una de tus plantas`:tr`Añade una planta a tu jardín`,''));
  select.disabled = !fitPlants.length;
  $('plantChoice').hidden = !fitPlants.length;
  fitPlants.forEach((p,i)=>{
    const label = [p.nick || p.name,p.nick && p.name,p.zone].filter(Boolean).join(' · ');
    select.add(new Option(label,String(i)));
  });
  const choose = () => {
    $('lightNeed').value = '';
    if (select.value === '') { clearPlantFit(); refresh(false); return; }
    placement = null;
    previewTree = null;
    compareBare = false;
    setView('3d');
  };
  select.onchange = choose;
  $('lightNeed').onchange = () => refresh(false);
  $('placeHere').onclick = savePlaceHere;
  $('unplace').onclick = takeOffMap;
  $('goBest').onclick = () => { if (fitGrid?.best) describeSpot(fitGrid.best); };
  $('clearPlant').onclick = () => { clearPlantFit(); refresh(false); };
  // On the example the answer would be about a made-up terrace: scan first.
  if (lightContext?.plant && !plan.example) {
    const i = fitPlants.findIndex(p=>p.id === lightContext.plant);
    if (i>=0) { select.value=String(i); choose(); }
  }
}
function clearPlantFit() {
  fitRun++;
  if(priorView) Object.assign(view3,priorView);
  priorView=null;
  fitGrid = null;
  fitKey = '';
  $('findPlant').value = '';
  $('plantResult').hidden = $('plantNotice').hidden = $('clearPlant').hidden = $('chooseNeed').hidden = true;
  $('board').classList.remove('fitting');
  if (model?.fitLayer) {
    rebuild3();
  }
}
// With a button, the notice explains why there is no answer yet: it must be seen, or choosing a plant seems to do nothing.
function spotNotice(text, label, action) {
  const box = $('plantNotice');
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle('stop', !!label);
  if (!label) return;
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = action;
  box.append(b);
  $('plantChoice').scrollIntoView({block:'nearest'});
}
function updatePlantFit() {
  if ($('findPlant').value === '') return;
  const plant = fitPlants[Number($('findPlant').value)];
  const need = plantNeed(plant) || $('lightNeed').value;
  $('clearPlant').hidden = false;
  $('chooseNeed').hidden = !!plantNeed(plant);
  const show = view==='3d';
  $('board').classList.toggle('fitting', show && !!need);
  $('plantResult').hidden = !show || !fitGrid;
  if (!show || !need) {
    fitRun++; fitKey=''; fitGrid=null;
    if(priorView)Object.assign(view3,priorView);
    priorView=null;
    spotNotice(!show ? tr`Pulsa «Ver en 3D» para ver dónde colocarla.` : '');
    return;
  }
  const pins = plan.points.filter(p => p.scan && !p.unplaced && (plan.example || !p.scan.demo) && p.scan.low.some(Number.isFinite));
  const key = JSON.stringify([need,plan.lat,plan.lon,plan.w,plan.h,plan.metres,plan.north,plan.provisional,
    geom,trees(),compareBare,pins.map(p=>[p.x,p.y,p.eye,p.scan.low,p.scan.high,p.cover,p.roof,p.treeId])]);
  if (fitKey===key) return;
  fitKey=key;
  const token=++fitRun;
  fitGrid=null;
  $('plantResult').hidden=true;
  if (!pins.length) return spotNotice(tr`Todavía no hay ningún escaneo con medidas, así que no se puede calcular el sol.`, tr`Escanear mi terraza`, scanFirst);
  spotNotice(tr`Calculando el sol de los 12 meses…`);
  calculateSpots(pins,need,token).catch(err=>{
    if(token!==fitRun)return;
    console.error(err);
    fitKey='';
    spotNotice(tr`No se pudo calcular la luz. Revisa las medidas del plano.`);
  });
}

// Without the trees, the leaves that the camera saw towards one of them stop counting as shade.
function leafSeen(pin,k,el) {
  const seen=pin.scan.vision?.seen, row=Math.floor((el-LOWEST)/BIN);
  if(seen?.length!==24*BINS || Number(seen[k*BINS+Math.max(0,Math.min(BINS-1,row))])!==LEAF)return false;
  return [15,30,45,60,75].some(up=>treeLight({x:pin.x,y:pin.y,eye:pin.eye},k*15,up,6)!==2);
}

// Score each month separately. A gap is never counted as shade or as guaranteed sun.
function scoreLight(months,need) {
  let matches=0, penalty=0;
  for (const [low,high] of months) {
    const range = need==='sun' ? [6,24] : need==='partial' ? [3,6] : need==='shade' ? [0,3] : [0,1];
    const inside = low>=range[0] && (need==='sensitive' ? high<=1 : high<range[1] || need==='sun');
    if(inside) matches++;
    penalty += Math.max(0,range[0]-low,high-range[1]) + (high-low)*.25;
  }
  return {matches,score:matches*1000-penalty};
}

async function calculateSpots(pins,need,token) {
  // Three representative days per month, half-hour intervals centred near the midpoint.
  const months = Array.from({length:12},(_,m)=>{
    const rays=[];
    for(const d of [5,15,25]) {
      const day=idx(new Date(Y,m,d));
      for(let t=2;t<288;t+=6) {
        const {az,el}=solar(day,plan,t);
        if(el>0) rays.push({az,el,k:Math.round(az/15)%24});
      }
    }
    return rays;
  });
  const width=plan.w,height=plan.h,step=Math.max(width,height)/34;
  const cols=Math.max(1,Math.round(width/step)),rows=Math.max(1,Math.round(height/step));
  const grid={width,height,cols,rows,need,cells:[],best:null};
  const partial=[]; // spots with sun directions still unmeasured: only used when no spot is fully known
  const knownScale=plan.metres && !plan.provisional;
  const radius=knownScale?1.5*factor():.12*Math.min(width,height);
  const bare=compareBare && trees().length>0, masks=new Map();
  function mask(pin) {
    if(masks.has(pin))return masks.get(pin);
    const origin={x:pin.x,y:pin.y,eye:pin.eye};
    const result=months.map((rays,m)=>rays.map(({az,el,k})=>{
      if(bare && leafSeen(pin,k,el))return 2;
      if(pin.scan.low[k]==null)return 3;
      // The walls and trees are evaluated again at the sample position. Only
      // carry over obstructions the model doesn't already explain at the pin.
      const observed=exposure(pin,az,el,m);
      const modeled=exposure(origin,az,el,m);
      return modeled===1 || modeled===4 ? 2 : observed;
    }));
    masks.set(pin,result);
    return result;
  }
  const side=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  let stamp=performance.now();
  for(let i=0;i<cols*rows;i++) {
    if(performance.now()-stamp>12) {
      await new Promise(resolve=>setTimeout(resolve,0));
      if(token!==fitRun)return;
      stamp=performance.now();
    }
    const p={x:(i%cols+.5)*width/cols,y:(Math.floor(i/cols)+.5)*height/rows};
    let nearest=null,distance=Infinity;
    for(const pin of pins) {
      const d=dist(p,pin);
      if(d>=distance || (!plan.example && d>radius))continue;
      if(geom.some(({a,b,h})=>h>0 && side(a,b,p)*side(a,b,pin)<0 && side(p,pin,a)*side(p,pin,b)<0))continue;
      nearest=pin; distance=d;
    }
    if(!nearest || !bare && trees().some(t=>dist(t,p)<trunkRadius(t)*factor()))continue;
    p.eye=nearest.eye;
    const local=mask(nearest);
    const values=months.map((rays,m)=>{
      let sun=0,unknown=0;
      for(let j=0;j<rays.length;j++) {
        const code=local[m][j];
        if(code===1||code===4)continue;
        const {az,el}=rays[j];
        const hit=exposure(p,az,el,m,bare);
        if(hit===1 || hit===4)continue;
        if(code===3)unknown++; else sun++;
      }
      return [sun/6,(sun+unknown)/6];
    });
    const cell={...p,i,values,near:pinName(nearest),distance,...scoreLight(values,need)};
    if(values.some(([lo,hi])=>hi-lo>1)){partial.push(cell);continue;}
    addSpot(grid,cell);
  }
  if(token!==fitRun)return;
  // Better an answer with its margin than none, as long as at least half of the sun's path has been measured.
  if(!grid.best) {
    const path=months.reduce((n,rays)=>n+rays.length,0)/6;
    for(const cell of partial) if(cell.values.reduce((n,[lo,hi])=>n+hi-lo,0)<=path/2) addSpot(grid,cell);
    grid.partial=!!grid.best;
  }
  if(!grid.best) {
    const pin=pins.includes(point())?point():pins[0], n=24-pin.scan.low.filter(v=>v==null).length;
    return spotNotice((tr`Al escaneo le faltan medidas: tiene`+' ')+n+(' '+tr`de 24 direcciones, y no alcanza para saber cuánto sol da.`),
      tr`Volver a escanear`,()=>{clearPlantFit();plan.active=plan.points.indexOf(pin);refresh(false);beginAtPin(true);});
  }
  if(!priorView)priorView={...view3};
  Object.assign(view3,fitHome);
  fitGrid=grid;
  spotNotice(bare?tr`Simulación sin árboles: así sería el sol si no estuvieran.`:plan.example?tr`Ejemplo · Escanea tu terraza para ver resultados reales.`:
    grid.partial?tr`Resultado aproximado: al escaneo le faltan direcciones por medir.`:
    tr`Solo se calcula alrededor de tu escaneo. Escanea desde otros puntos para ver más terraza.`);
  $('promptMap').textContent=inApp?.place?tr`En verde, los sitios con el sol que pide esta planta al menos 9 meses al año. Toca el suelo donde está o donde la pondrías.`:tr`Toca el suelo para comparar zonas.`;
  if(model && !model.fitLayer) rebuild3();
  // A plant that already has its place opens there.
  const own=placedPlants().find(s=>s.id===fitPlant()?.id);
  if(own && own.x>=0 && own.y>=0 && own.x<plan.w && own.y<plan.h) inspectSpot(own); else describeSpot(grid.best);
}

function addSpot(grid,cell) {
  grid.cells[cell.i]=cell;
  const best=grid.best;
  if(!best || cell.score>best.score || (cell.score===best.score && cell.distance<best.distance)) grid.best=cell;
}

function mountFitGrid() {
  const T=engine,g=fitGrid;
  const canvas=document.createElement('canvas');
  canvas.width=g.cols;canvas.height=g.rows;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#84909c';ctx.fillRect(0,0,g.cols,g.rows);
  for(const cell of g.cells) {
    if(!cell)continue;
    ctx.fillStyle=cell.matches>=9?'#24b468':'#eda64e';
    ctx.fillRect(cell.i%g.cols,Math.floor(cell.i/g.cols),1,1);
  }
  const texture=new T.CanvasTexture(canvas);
  texture.colorSpace=T.SRGBColorSpace;
  texture.magFilter=texture.minFilter=T.NearestFilter;
  const layer=new T.Group();
  group3.add(layer);model.fitLayer=layer;
  const deck=new T.Mesh(new T.PlaneGeometry(model.W,model.D),new T.MeshBasicMaterial({map:texture,transparent:true,opacity:.84,depthWrite:false}));
  deck.rotation.x=-Math.PI/2;
  deck.position.y=Math.max(model.W,model.D)*.001;
  layer.add(deck);
  const size=Math.max(model.W,model.D)/34;
  const ring=new T.Mesh(new T.RingGeometry(size*.66,size*.95,32),new T.MeshBasicMaterial({color:0xffffff,depthTest:false,transparent:true}));
  ring.rotation.x=-Math.PI/2;ring.renderOrder=10;
  layer.add(ring);model.fitRing=ring;
  markSpot(g.selected||g.best);
}
function markSpot(cell) {
  if(model?.fitRing)model.fitRing.position.set(model.W*(cell.x/plan.w-.5),model.W*.003,model.D*(cell.y/plan.h-.5));
}
function inspectSpot(p) {
  const g=fitGrid;
  const cell=g.cells[Math.min(g.rows-1,Math.floor(p.y/plan.h*g.rows))*g.cols+Math.min(g.cols-1,Math.floor(p.x/plan.w*g.cols))];
  if(!cell) {
    $('spotFit').className='';
    $('spotTitle').textContent=tr`Aquí no sé cuánto sol da`;
    $('spotInfo').textContent=tr`El escaneo no llega a este punto. Puedes colocarla igual, o escanear desde aquí para saberlo.`;
    $('plantResult').querySelector('details').hidden=true;
    model.fitRing.visible=true;
    markSpot(p);g.selected=null;
    draw3();
    offerPlace({x:p.x,y:p.y});
    return;
  }
  describeSpot(cell);
}
const wants={sun:tr`6 h o más de sol al día`,partial:tr`entre 3 y 6 h de sol al día`,shade:tr`menos de 3 h de sol al día`,sensitive:tr`1 h de sol al día como mucho`};
// Over the year: -1 too little sun for the plant, 1 too much, 0 some months each.
function lightSide(values,need) {
  const [lo,hi]=need==='sun'?[6,24]:need==='partial'?[3,6]:need==='shade'?[0,3]:[0,1];
  const less=values.filter(v=>v[0]<lo).length, more=values.filter(v=>v[1]>hi).length;
  return less>2*more?-1:more>2*less?1:0;
}
function describeSpot(cell) {
  const g=fitGrid;
  g.selected=cell;
  if(model?.fitRing)model.fitRing.visible=true;
  markSpot(cell);draw3();
  offerPlace(cell);
  $('plantResult').hidden=false;
  $('plantResult').querySelector('details').hidden=false;
  const best=cell===g.best, good=cell.matches>=9, name=fitPlantName();
  const h=v=>String(Math.round(v*10)/10).replace('.',DEC), avg=k=>cell.values.reduce((n,v)=>n+v[k],0)/12;
  const got=h(avg(0))===h(avg(1))?h(avg(0)):h(avg(0))+'–'+h(avg(1));
  const side=lightSide(cell.values,g.need);
  $('spotFit').className=good?'good':'bad';
  $('spotTitle').textContent=good?best?tr`El mejor sitio`:tr`Buen sitio`:side<0?tr`Aquí le falta sol`:side>0?tr`Aquí le da demasiado sol`:tr`Aquí el sol cambia mucho durante el año`;
  $('spotInfo').textContent=tr`${name} pide ${wants[g.need]}. Aquí recibe ${got} h de media y tiene lo que pide ${(g.partial?tr`al menos`+' ':'')+cell.matches} de los 12 meses.`+
    (g.best.matches<9&&best?' '+tr`Es lo mejor de lo que has escaneado.`:'');
  const hours=v=>v.toFixed(1).replace('.',DEC);
  $('monthlyLight').replaceChildren(...cell.values.map(([lo,hi],i)=>{
    const row=document.createElement('span');
    row.textContent=names[i]+' '+hours(lo)+(hi>lo?'–'+hours(hi):'')+' h';
    return row;
  }));
  $('spotBasis').textContent=(tr`Estimación a`+' ')+hours(cell.eye)+(' '+tr`m del suelo, a la altura del escaneo. Verde si cumple al menos 9 meses. Se simulan 3 días al mes cada 30 min, con cielo despejado. La luz filtrada no cuenta como sol directo. Los intervalos reflejan direcciones sin medir.`+' ')+(plan.example?tr`Modelo de ejemplo.`:plan.provisional||!plan.metres?tr`Solo se estima cerca de cada punto.`:tr`Se estima hasta 1,5 m de cada punto.`)+(' '+tr`Criterios orientativos. No se valoran temperatura, viento ni riego.`);
}

// ---------- The place of each plant ----------
// Measured from plan.home, where the first scan was when the first plant was placed, in metres when the scale is known.
// It is not the scan itself: that one can be moved, repeated or deleted, and the plants stay where they are.
function fitPlantName(){return fitPlant()?.nick||fitPlant()?.name||'';}
const fitPlantPlaced=()=>placedPlants().some(p=>p.id===fitPlant()?.id);
const fitPlant=()=>$('findPlant').value===''?null:fitPlants[Number($('findPlant').value)];
const plantHome=()=>plan.home||scans()[0];
const spotUnit=metres=>metres?factor():plan.w;
function placedPlants(){
  const base=plantHome();
  if(!scans().length || !inApp?.spots || !base || plan.example)return [];
  return inApp.spots().map((p,i)=>({id:p.id,name:p.name,n:i+1,x:base.x+p.spot.dx*spotUnit(p.spot.metres),y:base.y+p.spot.dy*spotUnit(p.spot.metres)}));
}
let offered=null;
function offerPlace(cell){
  const plant=fitPlant();
  offered=cell;
  // Without the trees, or on the example, the sun hours are not the ones of this place.
  $('placeRow').hidden=!inApp?.place || !plant || plan.example || !scans().length || compareBare&&trees().length>0;
  if($('placeRow').hidden)return;
  const own=placedPlants().find(s=>s.id===plant.id);
  const step=Math.max(plan.w,plan.h)/34, here=own && Math.abs(own.x-cell.x)<=step*.6 && Math.abs(own.y-cell.y)<=step*.6;
  // In a poor spot the first button takes to the best one; placing it here is still possible.
  const poor=cell.matches<9 && fitGrid?.best && cell!==fitGrid.best && fitGrid.best.score>cell.score;
  $('goBest').hidden=!poor;
  $('placeHere').classList.toggle('primary',!poor);
  $('placeHere').textContent=here?tr`Está aquí`+' ✓':poor?own?tr`Mover aquí de todos modos`:tr`Colocar aquí de todos modos`:own?tr`Mover ${fitPlantName()} aquí`:tr`Colocar ${fitPlantName()} aquí`;
  $('placeHere').disabled=!!here;
  $('unplace').hidden=!own;
}
// Hours of direct sun a day, for each month. Only when what is left to measure hardly changes them.
function spotHours(cell){
  if(!cell.values)return null;
  return cell.values.some(([lo,hi])=>hi-lo>2) ? null : cell.values.map(([lo,hi])=>Math.round((lo+hi)*5)/10);
}
function savePlaceHere(){
  const plant=fitPlant(), base=plantHome();
  if(!plant || !base || !offered)return;
  const metres=!!plan.metres && !plan.provisional, unit=spotUnit(metres), near=v=>Math.round(v*1000)/1000;
  if(!inApp.place(plant.id,{dx:near((offered.x-base.x)/unit),dy:near((offered.y-base.y)/unit),metres,hours:spotHours(offered)}))return;
  if(!plan.home){plan.home={x:base.x,y:base.y};persist();}
  offerPlace(offered);draw3();nameMap();showPlaced();
}
function takeOffMap(){
  const plant=fitPlant();
  if(plant)inApp.place(plant.id,null);
  offerPlace(offered);draw3();nameMap();showPlaced();
}
function plantDots(g){
  const box=$(g?'pins3':'pins2').parentNode;
  let layer=box.querySelector('.plant-dots');
  if(!layer){layer=document.createElement('div');layer.className='plant-dots';box.append(layer);}
  const list=placedPlants(), r=layer.getBoundingClientRect();
  while(layer.children.length>list.length)layer.lastChild.remove();
  if(!r.width || g&&!model)return;
  const f=$('floor').getBoundingClientRect(), chosen=fitPlant()?.id;
  list.forEach((p,i)=>{
    const el=layer.children[i]||layer.appendChild(document.createElement('i'));
    const a=p.x/plan.w,b=p.y/plan.h;
    let x=f.left-r.left+a*f.width,y=f.top-r.top+b*f.height;
    if(g){const t=new engine.Vector3((a-.5)*model.W,0,(b-.5)*model.D).project(camera3);x=(1+t.x)*r.width/2;y=(1-t.y)*r.height/2;}
    el.textContent=p.n;el.className=p.id===chosen?'on':'';
    el.style.left=x+'px';el.style.top=y+'px';
  });
}
// Under the map: which number is each plant. A tap opens its place.
function showPlaced(){
  const list=placedPlants(), box=$('placedList');
  box.hidden=!list.length || !!placement || $('board').classList.contains('fitting') || view==='heat';
  box.replaceChildren(...list.map(p=>{
    const b=document.createElement('button'),n=document.createElement('i');
    n.textContent=p.n;b.append(n,p.name);
    b.onclick=()=>{const i=fitPlants.findIndex(q=>q.id===p.id);if(i>=0){$('findPlant').value=String(i);$('findPlant').onchange();}};
    return b;
  }));
}
// The sun measured by the scans, for the zone they belong to: hours a day, month by month (the 15th), averaged over the points.
let sunKey='';
function saveSun(){
  const pins=scans().filter(p=>!p.unplaced);
  const key=JSON.stringify([plan.lat,plan.lon,plan.north,geom,trees(),pins.map(p=>[p.x,p.y,p.eye,p.scan.low,p.scan.high,p.cover,p.roof])]);
  if(key===sunKey)return;
  sunKey=key;
  const months=Array.from({length:12},(_,m)=>{
    const days=pins.map(p=>solar(idx(new Date(Y,m,15)),pointProfile(p)));
    const mean=v=>days.reduce((n,d)=>n+count(d,v),0)/12/(days.length||1);
    const lo=mean(2);
    return [lo,lo+mean(3)].map(v=>Math.round(v*10)/10);
  });
  try{localStorage.setItem('mj_map_sun',JSON.stringify(pins.length?months:null));}catch{}
}
