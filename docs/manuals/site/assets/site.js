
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
    var html="<h1>Search: "+esc(v)+"</h1><p>"+hits.length+" result"+(hits.length===1?"":"s")+"</p>";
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
  if(window.mermaid){var dark=window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches;mermaid.initialize({startOnLoad:true,theme:dark?"dark":"default",securityLevel:"strict"})}
})();
