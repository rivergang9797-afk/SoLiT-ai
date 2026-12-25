// Use the same 600 x 326 viewport as answerGraph. Keep the validated SVG as the base layer.
(()=>{
  const url=new URL('jsxgraph/jsxgraphcore.js',document.currentScript.src);
  let loading,serial=0;
  function library(){
    if(window.JXG?.JSXGraph)return Promise.resolve(window.JXG.JSXGraph);
    if(!loading)loading=new Promise((resolve,reject)=>{
      const s=document.createElement('script');
      s.src=url.href;
      s.onload=()=>window.JXG?.JSXGraph?resolve(window.JXG.JSXGraph):reject(Error());
      s.onerror=reject;
      document.head.append(s);
    }).catch(e=>{loading=null;throw e});
    return loading;
  }
  const active=new Map();
  function close(btn){
    const item=active.get(btn);
    if(!item)return;
    active.delete(btn);
    item.dispose?.();
    item.layer.remove();
    item.panel.remove();
    btn.textContent='그래프 탐색';
    btn.setAttribute('aria-expanded','false');
  }
  const observer=new MutationObserver(()=>{
    for(const btn of active.keys())if(!btn.isConnected)close(btn);
    if(!active.size)observer.disconnect();
  });
  const format=n=>String(Number(n.toPrecision(6)));
  document.addEventListener('click',async event=>{
    const btn=event.target.closest?.('button[data-explore]');
    if(!btn)return;
    if(active.has(btn)){close(btn);return}
    const frame=btn.closest('figure').querySelector('.graph-frame');
    const panel=document.createElement('div'),layer=document.createElement('div');
    const item={panel,layer};
    active.set(btn,item);
    observer.observe(document.body,{childList:true,subtree:true});
    btn.after(panel);
    panel.className='graph-panel';
    panel.textContent='불러오는 중…';
    btn.setAttribute('aria-expanded','true');
    btn.textContent='탐색 닫기';
    try{
      let model;
      answerGraph(decodeURIComponent(btn.dataset.explore),m=>model=m);
      const {left,right,bottom,top,curves,X,Y}=model;
      const api=await library();
      if(active.get(btn)!==item||!btn.isConnected)return;
      layer.id='solit-explorer-'+(++serial);
      layer.style.cssText='position:absolute;inset:0;overflow:hidden;pointer-events:none';
      layer.setAttribute('aria-hidden','true');
      frame.append(layer);
      const board=api.initBoard(layer.id,{boundingbox:[0,326,600,0],axis:false,grid:false,
        renderer:'svg',showNavigation:false,showCopyright:false,showInfobox:false,
        registerEvents:false,pan:{enabled:false},zoom:{enabled:false}});
      item.dispose=()=>api.freeBoard(board);
      const input=document.createElement('input'),output=document.createElement('output');
      input.type='range';input.min='0';input.max='1000';input.value='500';
      input.setAttribute('aria-label','탐색할 x좌표');
      panel.replaceChildren(input,output);
      const opts={fixed:true,highlight:false,withLabel:false};
      let x=(left+right)/2;
      const px=()=>X(x);
      board.create('segment',[[px,41],[px,291]],{...opts,dash:2,strokeColor:'#45586b',strokeWidth:1.5});
      const values=curves.map(({f,color,index})=>{
        const span=document.createElement('span');
        span.style.color=color;
        const point=board.create('point',[px,()=>326-Y(f(x))],{...opts,name:'',strokeColor:'#fff',fillColor:color,size:4});
        return ()=>{
          const y=f(x),valid=Number.isFinite(y),visible=valid&&y>=bottom&&y<=top;
          point.setAttribute({visible});
          span.textContent='● '+(index+1)+'번째 식　'+(!valid?'정의되지 않음':!visible?'표시 범위 밖':'y ≈ '+format(y));
          return span;
        };
      });
      input.oninput=()=>{
        const t=Number(input.value)/1000;
        x=t===1?right:left+(right-left)*t;
        input.setAttribute('aria-valuetext','x ≈ '+format(x));
        board.suspendUpdate();
        output.replaceChildren('x ≈ '+format(x),...values.map(update=>update()));
        board.unsuspendUpdate();
      };
      input.oninput();
    }catch(error){
      console.warn('Graph exploration unavailable',error);
      item.dispose?.();item.dispose=null;layer.remove();
      panel.textContent='탐색을 불러오지 못했습니다. 기본 그래프는 그대로 볼 수 있습니다.';
    }
  });
})();
