// Only describe the work. Native code derives the billable operations.
export const contourFeature = (options={}) => ({
 kind:'contour', original:false,fill:false,individual:false,split:false,vector:false,thru:false,...options,
});
export const numberingFeature=(count,stack=false)=>({kind:'numbering',count,stack});
export const pngFeature=size=>({kind:'artwork',size:Number(size)});
