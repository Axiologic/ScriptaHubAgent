import { labels, languages } from './i18n/locales/dictation.js';
/* Shared browser dictation, available before catalogue loading. */
(() => {
  'use strict';
  function bind({input,button,status,language='en'}) {
    const Recognition=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition;
    let active=null;
    const words=()=>labels[language]||labels.en;
    function render(){const text=!Recognition?words().unavailable:active?words().stop:words().dictate;button.disabled=!Recognition;button.title=text;button.setAttribute('aria-label',text);button.setAttribute('aria-pressed',String(!!active));}
    function stop(){const previous=active;active=null;render();status.textContent='';if(previous)previous.abort();}
    function toggle(){
      if(active){stop();return;}
      if(!Recognition)return;
      const startingText=input.value.trim();
      let recognition;
      try {
        recognition=new Recognition();active=recognition;
        recognition.lang=languages[language]||'en-US';recognition.continuous=true;recognition.interimResults=true;
        render();
        recognition.onstart=()=>{if(active===recognition)status.textContent=words().listening;};
        recognition.onresult=event=>{
          if(active!==recognition)return;
          const transcript=Array.from(event.results,result=>result[0].transcript.trim()).join(' ');
          const text=[startingText,transcript].filter(Boolean).join(' ');
          input.value=input.maxLength>0?text.slice(0,input.maxLength):text;
          input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        recognition.onerror=()=>{if(active!==recognition)return;active=null;render();status.textContent=words().unavailable;};
        recognition.onend=()=>{if(active!==recognition)return;active=null;render();status.textContent='';};
        recognition.start();
      }catch(error){active=null;render();status.textContent=words().unavailable;}
    }
    const edit=event=>{if(event.isTrusted&&active)stop();};
    button.addEventListener('click',toggle);input.addEventListener('input',edit);
    addEventListener('pagehide',stop);render();
    return {stop,setLanguage(next){if(next!==language)stop();language=labels[next]?next:'en';render();},destroy(){stop();button.removeEventListener('click',toggle);input.removeEventListener('input',edit);removeEventListener('pagehide',stop);}};
  }
  globalThis.ScriptaDictation={bind};
})();
