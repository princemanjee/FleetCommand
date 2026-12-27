
(function(){
  var KEY="fleet-manuals-only";
  function setOnly(v){
    if(v==="all")document.body.removeAttribute("data-only");else document.body.setAttribute("data-only",v);
    document.querySelectorAll(".filter button").forEach(function(b){b.setAttribute("aria-pressed",String(b.dataset.only===v))});
    try{localStorage.setItem(KEY,v)}catch(e){}
    search();
  }
  var saved="all";try{saved=localStorage.getItem(KEY)||"all"}catch(e){}
  document.querySelectorAll(".filter button").forEach(function(b){b.addEventListener("click",function(){setOnly(b.dataset.only)})});
  var q=document.getElementById("q"),out=document.getElementById("results"),root=document.body.dataset.root||"";
  function esc(s){return s.replace(/[&<>"]/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
  function mark(s,words){var h=esc(s);words.forEach(function(w){var re=new RegExp("("+w.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+")","gi");h=h.replace(re,"<mark>$1</mark>")});return h}
  function search(){
    var v=(q.value||"").trim().toLowerCase();
    if(!v){document.body.classList.remove("searching");return}
    document.body.classList.add("searching");
    var words=v.split(/\s+/).filter(Boolean),only=document.body.getAttribute("data-only");
    var hits=[];
    (window.SEARCH_INDEX||[]).forEach(function(e){
      if(only&&e.platform&&e.platform!==only)return;
      var head=e.heading.toLowerCase(),body=e.text.toLowerCase(),score=0;
      for(var i=0;i<words.length;i++){var w=words[i],inH=head.indexOf(w)>=0,inB=body.indexOf(w)>=0;if(!inH&&!inB)return;score+=(inH?5:0)+(inB?1:0)}
      hits.push({e:e,score:score});
    });
    hits.sort(function(a,b){return b.score-a.score});
    var html="<h1>Search: "+esc(v)+"</h1><p>"+hits.length+" result"+(hits.length===1?"":"s")+(hits.length>60?", showing the first 60":"")+"</p>";
    hits.slice(0,60).forEach(function(h){
      var e=h.e,t=e.text,at=t.toLowerCase().indexOf(words[0]),from=Math.max(0,at-80),snip=(from>0?"…":"")+t.slice(from,from+220)+(t.length>from+220?"…":"");
      html+='<div class="r"><a href="'+root+e.manual+'/index.html#'+e.anchor+'">'+mark(e.heading,words)+'</a> <small>'+esc(e.manualTitle)+(e.platform?" · "+(e.platform==="mac"?"Mac":"PC"):"")+'</small><br>'+mark(snip,words)+'</div>';
    });
    out.innerHTML=html;
  }
  q.addEventListener("input",search);
  out.addEventListener("click",function(ev){if(ev.target.closest&&ev.target.closest("a")){q.value="";document.body.classList.remove("searching")}});
  document.addEventListener("keydown",function(ev){if(ev.key==="/"&&document.activeElement!==q){ev.preventDefault();q.focus()}if(ev.key==="Escape"){q.value="";search()}});
  setOnly(saved==="mac"||saved==="pc"?saved:"all");
  var toc=document.querySelector("details.contents");
  if(toc&&window.matchMedia){var narrow=matchMedia("(max-width:760px)");var fold=function(){toc.open=!narrow.matches};fold();narrow.addEventListener("change",fold);
    document.addEventListener("keydown",function(ev){if(ev.key==="Escape"&&narrow.matches&&toc.open){toc.open=false;toc.querySelector("summary").focus()}})}
  if(window.mermaid){mermaid.initialize({startOnLoad:true,theme:"dark",securityLevel:"strict"})}
})();

// A diagram or a picture with words in it is too small to read on a phone, so it opens large: in a dialog that
// scrolls, at its own size. A diagram has a button above it and takes a tap; a picture takes a tap. Escape and Close
// shut the dialog. Used by the site's layouts and by the manuals site (scripts/docs-site.ts).
(function () {
  var blocks = document.querySelectorAll("pre.mermaid");
  var pictures = document.querySelectorAll('main img[src*="chain-of-command"], main img[src*="typical-week"], main img[src*="savings-stack"]');
  if ((!blocks.length && !pictures.length) || !window.HTMLDialogElement) return;
  var dialog = document.createElement("dialog");
  dialog.className = "diagram-large";
  dialog.setAttribute("aria-label", "Diagram, large");
  dialog.style.cssText =
    "width:96vw;max-width:96vw;height:92vh;max-height:92vh;padding:0;border:2px solid #ff9900;border-radius:8px;background:#000;color:#f5e6d3;overflow:hidden";
  var close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  var box = document.createElement("div");
  box.tabIndex = 0;
  box.style.cssText = "overflow:auto;height:calc(100% - 48px);padding:12px";
  var button = "font:inherit;padding:6px 14px;border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer";
  close.style.cssText = button + ";margin:8px";
  dialog.appendChild(close);
  dialog.appendChild(box);
  document.body.appendChild(dialog);
  close.addEventListener("click", function () {
    dialog.close();
  });
  function large(copy, wide) {
    copy.style.maxWidth = "none";
    copy.style.width = Math.round(wide) + "px";
    copy.style.height = "auto";
    box.textContent = "";
    box.appendChild(copy);
    dialog.showModal();
  }
  function show(pre) {
    var svg = pre.querySelector("svg");
    if (!svg) return;
    var view = (svg.getAttribute("viewBox") || "").split(/\s+/);
    large(svg.cloneNode(true), Number(view[2]) || svg.getBoundingClientRect().width);
  }
  pictures.forEach(function (img) {
    img.style.cursor = "zoom-in";
    img.addEventListener("click", function (e) {
      e.preventDefault();
      var copy = document.createElement("img");
      copy.src = img.currentSrc || img.src;
      copy.alt = img.alt;
      // A drawing keeps its own size. A painted picture has bigger words, so it is sized to show more at once, and a
      // tall one opens at its middle.
      var own = img.naturalWidth || 1100;
      var drawn = /\.svg$/.test(copy.src);
      large(copy, drawn ? own : Math.min(own, Math.max(700, window.innerWidth - 80)));
      if (img.naturalHeight > own) box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    });
  });
  blocks.forEach(function (pre) {
    var open = document.createElement("button");
    open.type = "button";
    open.className = "diagram-open";
    open.textContent = "Open diagram large";
    open.style.cssText = button + ";display:block;margin:12px 0 4px";
    open.addEventListener("click", function () {
      show(pre);
    });
    pre.parentNode.insertBefore(open, pre);
    pre.style.cursor = "zoom-in";
    pre.addEventListener("click", function () {
      show(pre);
    });
  });
})();
