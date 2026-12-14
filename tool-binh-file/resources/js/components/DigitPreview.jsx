import React from 'react';

// PDF subsets may not load as web fonts. Use the same glyph paths and advances as the PDF.
export default function DigitPreview({face,value,size,max}) {
  const {glyphs} = face.layout(value);
  const width = glyphs.reduce((sum,g) => sum+g.advanceWidth,0);
  const scale = Math.min(size/face.unitsPerEm, max > 0 ? max/width : Infinity);
  let offset = 0;
  return <svg aria-label={value} width={width*scale} height={face.ascent*scale}
    viewBox={'0 0 '+width+' '+face.ascent} style={{overflow:'visible'}} fill="currentColor">
    {glyphs.map((g,i) => {
      const x = offset;
      offset += g.advanceWidth;
      return <path key={i} transform={'translate('+x+' '+face.ascent+') scale(1 -1)'} d={g.path.toSVG()}/>;
    })}
  </svg>;
}
