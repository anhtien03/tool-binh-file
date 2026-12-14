import { useEffect, useState, useRef } from 'react';
import { digitFace, fitSerial, measurePair } from '../engine/vdpAlignment';
import { loadFontBytes } from '../engine/pdfFontRegistry';

function applyStyle(layout, style) {
  return {...layout, fields:layout.fields.map(f=>f.id==='serial' ? {...f,...style} : f)};
}

export function useVdpLayouts(bytes, page, seed, setError) {
  const [layouts,setLayouts] = useState({});
  const [measuring,setMeasuring] = useState(false);
  const [compare,setCompare] = useState(false);
  const generation = useRef(0);
  const fallback = {fields:[{...seed,id:'serial',col:'STT',template:'',color:'#000000'}],fontKey:'roboto-regular'};
  const current = layouts[page] || fallback;
  useEffect(()=>{
    generation.current++;
    setLayouts({});
    setCompare(false);
    setMeasuring(false);
    return ()=>{generation.current++;};
  },[bytes]);

  function change(fn) {
    setLayouts(prev=>({...prev,[page]:fn(prev[page] || fallback)}));
  }

  async function measure(pdf,pages,pairs) {
    if (!pairs.length) return;
    const token = ++generation.current;
    setMeasuring(true);
    try {
      const face = digitFace(await loadFontBytes(fallback.fontKey));
      for (const [blank,sample] of pairs) {
        if (token!==generation.current) return;
        const box = await measurePair(pdf,pages,blank,sample);
        if (token!==generation.current) return;
        const style = box && fitSerial(box,face);
        const layout = {...fallback,face,sample,box:style ? box : null};
        setLayouts(prev=>({...prev,[blank]:style ? applyStyle(layout,style) : layout}));
      }
    } catch {
      if (token===generation.current) setError('Không đo được vùng số. Kiểm tra và căn tay từng phôi.');
    } finally {
      if (token===generation.current) setMeasuring(false);
    }
  }

  async function selectFont(fontKey) {
    const token = generation.current;
    try {
      const face = digitFace(await loadFontBytes(fontKey));
      if (token!==generation.current) return;
      change(layout=>{
        const next = {...layout,fontKey,face,reference:null};
        const style = layout.box && fitSerial(layout.box,face);
        return style ? applyStyle(next,style) : next;
      });
    } catch (e) {setError(e.message);}
  }
  return {layouts,current,measuring,measure,compare,setCompare,selectFont,
    setFields:fn=>change(layout=>({...layout,fields:fn(layout.fields)})),
    setReference:(reference,style)=>change(layout=>applyStyle({...layout,reference,face:reference.face},style)),
    reset:()=>selectFont(current.fontKey)};
}
