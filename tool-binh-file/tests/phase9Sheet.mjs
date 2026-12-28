export function makeSheet(n, sides=4, jitter=0) {
  const outline = r => Array.from({ length: sides }, (_,i) => {
    if (sides === 4) return [[-r,-r],[r,-r],[r,r],[-r,r]][i];
    const t = 2*Math.PI*i/sides;
    return [r*Math.cos(t), r*Math.sin(t)];
  });
  const placements = Array.from({ length: n }, (_,i) => ({
    placementId: String(i), jobId: 'A',
    rigidMatrixMm: [1,0,0,1,10+i%25*12+jitter*Math.sin(i),10+Math.floor(i/25)*12],
  }));
  return {
    jobs: [{jobId:'A',productionGeometry:{cutTargetMm:outline(4),bleedTargetMm:outline(5)}}],
    checkpoint:{batchPlan:{impositionPlan:{sheets:[{widthMm:330,heightMm:390,placements}]}}},
    previewPlan:{sheets:[{quietZoneRectsMm:[{x:0,y:0,w:6,h:6,corner:'TL'}]}]},
  };
}
