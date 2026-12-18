// Keep attribution without sending authentication callback data, arbitrary query
// parameters, or external referral paths to the analytics service.
(function(root){
  function safeUrl(value,ownPage){
    if(!value)return '';
    try{
      const url=new URL(value);
      if(!['http:','https:'].includes(url.protocol))return '';
      if(!ownPage&&url.origin!==root.location.origin)return url.origin+'/';
      const clean=new URL(url.origin+url.pathname);
      ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','utm'].forEach(key=>{
        if(url.searchParams.has(key))clean.searchParams.set(key,url.searchParams.get(key).slice(0,200));
      });
      if(/^#page-(demo|teacher-login|student-login|teacher-dashboard|teacher-preview|student-dashboard|student-lecture|teacher-profile-coming-soon)$/.test(url.hash))clean.hash=url.hash;
      return clean.toString();
    }catch(_){return ''}
  }
  root.SOLIT_PUBLIC_ANALYTICS={safeUrl};
})(window);
