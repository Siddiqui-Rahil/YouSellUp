const products=[
 {n:'Radiance Vitamin C Serum',c:'skincare',p:34,o:44,e:'🧴',bg:'#e8defa',t:'Sale',r:5},
 {n:'Cloud Hydrating Cream',c:'skincare',p:28,e:'🫙',bg:'#f1ebfb',r:5},
 {n:'Lilac Velvet Lip Tint',c:'makeup',p:18,e:'💄',bg:'#fbdbe8',t:'New',r:5},
 {n:'Petal Glow Highlighter',c:'makeup',p:24,e:'✨',bg:'#fde9f1',r:4},
 {n:'Midnight Bloom Eau de Parfum',c:'fragrance',p:62,o:78,e:'🌸',bg:'#dfe8fb',t:'Sale',r:5},
 {n:'Soft Musk Body Mist',c:'fragrance',p:26,e:'🌺',bg:'#e9e4fb',r:4},
 {n:'Silk Repair Hair Oil',c:'hair',p:22,e:'💧',bg:'#fbeedb',r:5},
 {n:'Gentle Rose Cleanser',c:'skincare',p:19,e:'🌹',bg:'#f9d9e6',t:'New',r:4}
];
const grid=document.getElementById('grid');
let cart=0;
function render(f='all'){
 grid.innerHTML=products.filter(p=>f==='all'||p.c===f).map(p=>`
 <div class="card"><div class="pic" style="background:${p.bg}">${p.t?`<span class="tag">${p.t}</span>`:''}${p.e}</div>
 <div class="info"><small>${p.c}</small><h3>${p.n}</h3><div class="stars">${'★'.repeat(p.r)+'☆'.repeat(5-p.r)}</div>
 <div class="row"><span class="price">$${p.p}${p.o?`<s>$${p.o}</s>`:''}</span><button class="add" aria-label="Add ${p.n} to cart">+</button></div></div></div>`).join('');
}
function setFilter(f){
 document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('active',c.dataset.filter===f));
 render(f);
}
document.querySelectorAll('.chip').forEach(c=>c.onclick=()=>setFilter(c.dataset.filter));
document.querySelectorAll('.cat').forEach(c=>c.addEventListener('click',()=>setFilter(c.dataset.filter)));
grid.addEventListener('click',e=>{
 if(e.target.classList.contains('add')){document.getElementById('cartCount').textContent=++cart;}
});
document.getElementById('burger').onclick=()=>document.getElementById('menu').classList.toggle('open');
document.querySelectorAll('.menu a').forEach(a=>a.onclick=()=>document.getElementById('menu').classList.remove('open'));
document.getElementById('newsForm').onsubmit=e=>{e.preventDefault();document.getElementById('newsMsg').textContent='Thanks for joining the Fusion Club! 💜';e.target.reset();};
document.getElementById('yr').textContent=new Date().getFullYear();
const end=Date.now()+5*864e5;
function tick(){
 let d=Math.max(0,end-Date.now());
 const u=[['Days',864e5],['Hrs',36e5],['Min',6e4],['Sec',1e3]];
 document.getElementById('timer').innerHTML=u.map(([l,m])=>{const v=Math.floor(d/m);d-=v*m;return `<div><b>${String(v).padStart(2,'0')}</b><span>${l}</span></div>`}).join('');
}
tick();setInterval(tick,1000);
render();
